//! Tells systemd that the service is ready and, as long as it really answers requests, alive.
//! If the reports stop, systemd restarts the service. Does nothing when systemd did not start it.
use std::io::{Read, Write};
use std::net::TcpStream;
use std::time::Duration;

#[cfg(target_os = "linux")]
fn tell(state: &str) -> std::io::Result<()> {
    use std::os::linux::net::SocketAddrExt;
    use std::os::unix::{ffi::OsStrExt, net::{SocketAddr, UnixDatagram}};
    let Some(path) = std::env::var_os("NOTIFY_SOCKET") else { return Ok(()) };
    let to = match path.as_bytes().strip_prefix(b"@") {
        Some(name) => SocketAddr::from_abstract_name(name)?,
        None => SocketAddr::from_pathname(&path)?,
    };
    UnixDatagram::unbound()?.send_to_addr(state.as_bytes(), &to).map(|_| ())
}

#[cfg(not(target_os = "linux"))]
fn tell(_: &str) -> std::io::Result<()> {
    Ok(())
}

/// Asks the service a question the way any program would.
fn answers(listen: &str) -> bool {
    let ask = || -> std::io::Result<bool> {
        let mut s = TcpStream::connect(listen)?;
        s.set_read_timeout(Some(Duration::from_secs(20)))?;
        write!(s, "GET /v1/stats HTTP/1.0\r\nHost: {listen}\r\n\r\n")?;
        let mut start = [0; 12];
        s.read_exact(&mut start)?;
        Ok(start.ends_with(b" 200"))
    };
    ask().unwrap_or(false)
}

pub fn start(listen: String) {
    if let Err(e) = tell("READY=1") {
        eprintln!("systemd could not be told that the service is ready: {e}");
    }
    let limit = std::env::var("WATCHDOG_USEC").ok().and_then(|v| v.parse().ok()).map(Duration::from_micros);
    let Some(limit) = limit else { return };
    std::thread::spawn(move || loop {
        if answers(&listen) {
            let _ = tell("WATCHDOG=1");
        } else {
            eprintln!("the service did not answer its own request");
        }
        std::thread::sleep(limit / 4);
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn server(reply: &'static str) -> String {
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let at = l.local_addr().unwrap().to_string();
        std::thread::spawn(move || {
            let (mut s, _) = l.accept().unwrap();
            let _ = s.read(&mut [0; 200]);
            let _ = s.write_all(reply.as_bytes());
        });
        at
    }

    #[test]
    fn only_a_good_answer_counts() {
        assert!(answers(&server("HTTP/1.0 200 OK\r\n\r\n")));
        assert!(!answers(&server("HTTP/1.0 403 Forbidden\r\n\r\n")));
        assert!(!answers(&server("")));
        assert!(!answers("127.0.0.1:1"));
    }
}
