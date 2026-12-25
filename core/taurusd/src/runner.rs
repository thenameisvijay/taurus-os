//! Runs a capability's program: no shell, clean environment, time and output limits.
use std::io::Read;
use std::os::unix::process::CommandExt;
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

const MAX_OUTPUT: u64 = 256 * 1024;

/// Why a program did not succeed.
#[derive(Debug, PartialEq)]
pub enum Failure {
    /// The program said why, in words meant for people: `{"error": "..."}` on its output.
    Explained(String),
    /// Anything else, described for the system log.
    Internal(String),
}

impl Failure {
    pub fn for_people(&self) -> String {
        match self {
            Failure::Explained(s) => s.clone(),
            Failure::Internal(s) => format!("It did not work: {s}."),
        }
    }
}

pub fn run(
    dir: &Path,
    env: &[(&str, &str)],
    argv: &[String],
    input: &str,
    timeout: Duration,
) -> Result<String, Failure> {
    let internal = |s: String| Err(Failure::Internal(s));
    let program = Path::new(&argv[0]);
    let program = if program.is_absolute() { program.into() } else { dir.join(program) };
    let mut child = Command::new(&program)
        .args(&argv[1..])
        .current_dir(dir)
        .env_clear()
        .env("PATH", "/usr/bin:/bin:/usr/sbin:/sbin")
        .env("LANG", "C.UTF-8")
        .envs(env.iter().copied())
        .process_group(0)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| Failure::Internal(format!("cannot start {}: {e}", program.display())))?;

    if let Some(mut stdin) = child.stdin.take() {
        // Small enough for the pipe's buffer, so this cannot block. Closed when it goes out of scope.
        let _ = std::io::Write::write_all(&mut stdin, input.as_bytes());
    }
    let stdout = child.stdout.take().expect("stdout is piped");
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut buf = Vec::new();
        let r = stdout.take(MAX_OUTPUT + 1).read_to_end(&mut buf).map(|_| buf);
        let _ = tx.send(r);
    });

    let start = Instant::now();
    let kill = |child: &mut std::process::Child| {
        // SAFETY: plain syscall. The child leads its own group and is not yet reaped,
        // so its pid cannot have been reused.
        unsafe { libc::kill(-(child.id() as i32), libc::SIGKILL) };
        let _ = child.wait();
    };
    let out = match rx.recv_timeout(timeout) {
        Ok(Ok(b)) if b.len() as u64 > MAX_OUTPUT => {
            kill(&mut child);
            return internal("produced too much output".into());
        }
        Ok(Ok(b)) => b,
        Ok(Err(e)) => {
            kill(&mut child);
            return internal(format!("reading output: {e}"));
        }
        Err(_) => {
            kill(&mut child);
            return internal("timed out".into());
        }
    };
    // Output closed, but the program may still be running.
    loop {
        match child.try_wait() {
            Ok(Some(s)) if s.success() => break,
            Ok(Some(s)) => {
                let said = serde_json::from_slice::<serde_json::Value>(&out).ok();
                return match said.as_ref().and_then(|v| v["error"].as_str()) {
                    Some(why) => Err(Failure::Explained(why.into())),
                    None => internal(format!("failed ({s})")),
                };
            }
            Ok(None) if start.elapsed() < timeout => std::thread::sleep(Duration::from_millis(5)),
            _ => {
                kill(&mut child);
                return internal("timed out".into());
            }
        }
    }
    Ok(String::from_utf8_lossy(&out).into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sh(script: &str, ms: u64) -> Result<String, String> {
        let argv = ["/bin/sh", "-c", script].map(String::from);
        run(Path::new("/"), &[("SHOWN", "1")], &argv, "typed", Duration::from_millis(ms)).map_err(|f| match f {
            Failure::Internal(s) => s,
            Failure::Explained(s) => format!("explained: {s}"),
        })
    }

    #[test]
    fn captures_output_and_failure() {
        assert_eq!(sh("printf hi", 3000).unwrap(), "hi");
        assert_eq!(sh("cat", 3000).unwrap(), "typed");
        assert!(sh("exit 3", 3000).unwrap_err().contains("failed"));
        assert_eq!(sh(r#"echo '{"error":"No card"}'; exit 1"#, 3000).unwrap_err(), "explained: No card");
    }

    #[test]
    fn stops_slow_and_noisy_programs() {
        let t = Instant::now();
        assert_eq!(sh("sleep 20 | cat", 200).unwrap_err(), "timed out");
        assert_eq!(sh("exec sleep 20", 200).unwrap_err(), "timed out");
        assert_eq!(sh("exec >&-; sleep 20", 200).unwrap_err(), "timed out");
        assert!(sh("yes", 10000).unwrap_err().contains("too much"));
        assert!(t.elapsed() < Duration::from_secs(10));
    }

    #[test]
    fn environment_is_not_inherited() {
        assert_eq!(sh("printf \"$HOME$USER$SHOWN\"", 3000).unwrap(), "1");
    }
}
