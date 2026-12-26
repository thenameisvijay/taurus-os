//! Runs actions that need more permission than the core service has.
//!
//! `taurusd helper` is a second, separate process. It accepts requests only from the core
//! service, over a private socket, and only by capability name: it reads the same
//! administrator-owned manifests and checks the arguments again itself. So even a fully
//! compromised core service could not use it to run a command of its own.
use crate::config::Config;
use crate::extensions::{Capability, Extension, Registry, RunsAs};
use crate::runner::{self, Failure};
use serde_json::{json, Value};
use std::ffi::CString;
use std::io::{BufRead, BufReader, Read, Write};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

const DESKTOP_USER: &str = "/etc/taurus/desktop-user";

/// Called by the core service.
pub fn request(socket: &Path, name: &str, args: &Value, timeout: Duration) -> Result<String, Failure> {
    let ask = || -> std::io::Result<String> {
        let mut s = UnixStream::connect(socket)?;
        s.set_read_timeout(Some(timeout + Duration::from_secs(5)))?;
        writeln!(s, "{}", json!({"capability": name, "args": args}))?;
        let mut reply = String::new();
        s.read_to_string(&mut reply)?;
        Ok(reply)
    };
    let reply = ask().map_err(|e| Failure::Internal(format!("the action helper is not available ({e})")))?;
    let v: Value = serde_json::from_str(&reply).unwrap_or_default();
    match (v["ok"].as_str(), v["explained"].as_str(), v["failed"].as_str()) {
        (Some(out), _, _) => Ok(out.into()),
        (_, Some(why), _) => Err(Failure::Explained(why.into())),
        (_, _, Some(why)) => Err(Failure::Internal(why.into())),
        _ => Err(Failure::Internal("the action helper stopped".into())),
    }
}

pub fn serve(cfg: Config) -> Result<(), String> {
    let core = account("taurusd").ok_or("no 'taurusd' account")?.uid;
    let registry = Arc::new(Registry::load(&cfg.extension_dirs, &cfg.disabled_extensions));
    let _ = std::fs::remove_file(&cfg.helper_socket);
    // SAFETY: umask cannot fail and no other thread is running yet. The socket is for the core
    // service's group only; actions then get the usual mask, or their new folders are unusable.
    unsafe { libc::umask(0o117) };
    let listener = UnixListener::bind(&cfg.helper_socket)
        .map_err(|e| format!("{}: {e}", cfg.helper_socket.display()))?;
    unsafe { libc::umask(0o022) };
    eprintln!("taurus-helper ready");
    for stream in listener.incoming().flatten() {
        if peer(&stream) != Some(core) {
            eprintln!("refused a request that did not come from the core service");
            continue;
        }
        let registry = registry.clone();
        std::thread::spawn(move || answer(stream, &registry));
    }
    Ok(())
}

fn answer(stream: UnixStream, registry: &Registry) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    let mut line = String::new();
    if BufReader::new((&stream).take(64 * 1024)).read_line(&mut line).is_err() {
        return;
    }
    let reply = match perform(&line, registry) {
        Ok(out) => json!({"ok": out}),
        Err(Failure::Explained(s)) => json!({"explained": s}),
        Err(Failure::Internal(s)) => json!({"failed": s}),
    };
    let _ = (&stream).write_all(reply.to_string().as_bytes());
}

fn perform(line: &str, registry: &Registry) -> Result<String, Failure> {
    let internal = |s: &str| Failure::Internal(s.into());
    let v: Value = serde_json::from_str(line).map_err(|_| internal("malformed request"))?;
    let (ext, cap) = v["capability"]
        .as_str()
        .and_then(|n| registry.capability(n))
        .ok_or_else(|| internal("unknown capability"))?;
    let argv = cap.command(&v["args"]).map_err(Failure::Internal)?;
    let user = match cap.runs_as {
        RunsAs::Service => return Err(internal("this action does not use the helper")),
        RunsAs::System => None,
        RunsAs::User => {
            let name = std::fs::read_to_string(DESKTOP_USER).map_err(|_| internal("no desktop user is set"))?;
            let a = account(name.trim()).filter(|a| a.uid >= 1000).ok_or_else(|| internal("unknown desktop user"))?;
            Some(a)
        }
    };
    eprintln!("running {} as {:?}", cap.name, cap.runs_as);
    run(ext, cap, argv, &cap.secrets(&v["args"]), user)
}

fn run(ext: &Extension, cap: &Capability, argv: Vec<String>, input: &str, user: Option<Account>) -> Result<String, Failure> {
    let timeout = Duration::from_millis(cap.timeout_ms);
    let Some(user) = user else {
        return runner::run(&ext.dir, &[("TAURUS_SYSROOT", "/")], &argv, input, timeout);
    };
    let mut full: Vec<String> = vec![
        "/usr/bin/setpriv".into(),
        format!("--reuid={}", user.uid),
        format!("--regid={}", user.gid),
        "--init-groups".into(),
        "--inh-caps=-all".into(),
        "--bounding-set=-all".into(),
        "--no-new-privs".into(),
        "--".into(),
        ext.dir.join(&argv[0]).display().to_string(),
    ];
    full.extend_from_slice(&argv[1..]);
    // Where the person's own services listen, such as sound.
    let session = format!("/run/user/{}", user.uid);
    let env = [("TAURUS_SYSROOT", "/"), ("HOME", user.home.as_str()), ("XDG_RUNTIME_DIR", session.as_str())];
    runner::run(&ext.dir, &env, &full, input, timeout)
}

struct Account {
    uid: u32,
    gid: u32,
    home: String,
}

fn account(name: &str) -> Option<Account> {
    let name = CString::new(name).ok()?;
    let mut buf = vec![0; 16 * 1024];
    // SAFETY: every pointer is valid for the call, `buf` outlives `pw`, and `home` is
    // copied out before either is dropped.
    unsafe {
        let mut pw: libc::passwd = std::mem::zeroed();
        let mut found = std::ptr::null_mut();
        let r = libc::getpwnam_r(name.as_ptr(), &mut pw, buf.as_mut_ptr(), buf.len(), &mut found);
        if r != 0 || found.is_null() {
            return None;
        }
        let home = std::ffi::CStr::from_ptr(pw.pw_dir).to_string_lossy().into_owned();
        Some(Account { uid: pw.pw_uid, gid: pw.pw_gid, home })
    }
}

#[cfg(target_os = "linux")]
fn peer(s: &UnixStream) -> Option<u32> {
    use std::os::fd::AsRawFd;
    // SAFETY: `c` and `len` describe a buffer of exactly the size the option writes.
    unsafe {
        let mut c: libc::ucred = std::mem::zeroed();
        let mut len = std::mem::size_of::<libc::ucred>() as libc::socklen_t;
        let r = libc::getsockopt(
            s.as_raw_fd(), libc::SOL_SOCKET, libc::SO_PEERCRED,
            (&mut c as *mut libc::ucred).cast(), &mut len,
        );
        (r == 0).then_some(c.uid)
    }
}

#[cfg(not(target_os = "linux"))]
fn peer(_: &UnixStream) -> Option<u32> {
    None
}
