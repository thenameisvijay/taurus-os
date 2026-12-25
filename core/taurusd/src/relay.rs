//! Passes checked requests to the AI service's private socket and streams the answer
//! back as it is written, so replies appear word by word.
use std::io::{self, BufRead, BufReader, Read, Write};
use std::os::unix::net::UnixStream;
use std::path::Path;
use std::time::Duration;

/// Opens the request. The caller can still send an ordinary error if this fails.
pub fn open(socket: &Path, method: &str, path: &str, body: &str) -> io::Result<UnixStream> {
    let mut up = UnixStream::connect(socket)?;
    // The AI service sends an empty line every 2 seconds while the model is still reading.
    up.set_read_timeout(Some(Duration::from_secs(60)))?;
    up.set_write_timeout(Some(Duration::from_secs(10)))?;
    write!(up, "{method} {path} HTTP/1.0\r\nContent-Length: {}\r\n\r\n{body}", body.len())?;
    Ok(up)
}

fn read_head(up: &mut impl BufRead) -> Option<(u16, String)> {
    let mut line = String::new();
    up.read_line(&mut line).ok()?;
    let status = line.split(' ').nth(1)?.parse().ok()?;
    let mut kind = String::from("application/json");
    loop {
        line.clear();
        if up.read_line(&mut line).ok()? == 0 {
            return None;
        }
        let header = line.trim_end();
        if header.is_empty() {
            return Some((status, kind));
        }
        if let Some((k, v)) = header.split_once(':') {
            if k.eq_ignore_ascii_case("content-type") {
                kind = v.trim().into();
            }
        }
    }
}

/// Copies one reply, always completing the response so the reader is never left waiting.
/// Dropping `up` on a write error tells the AI service to stop.
pub fn copy(up: impl Read, out: &mut dyn Write) -> io::Result<()> {
    let mut up = BufReader::new(up);
    let Some((status, kind)) = read_head(&mut up) else {
        let body = r#"{"error":{"code":"ai_failed","message":"The AI service stopped before answering"}}"#;
        write!(
            out,
            "HTTP/1.1 502 Taurus OS\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
            body.len()
        )?;
        return out.flush();
    };
    write!(
        out,
        "HTTP/1.1 {status} Taurus OS\r\nContent-Type: {kind}\r\nCache-Control: no-store\r\n\
         X-Content-Type-Options: nosniff\r\nTransfer-Encoding: chunked\r\n\r\n"
    )?;
    loop {
        // A failure part way ends the body; the desktop notices the missing final line.
        let data = match up.fill_buf() {
            Ok(d) if !d.is_empty() => d,
            _ => break,
        };
        let n = data.len();
        write!(out, "{n:x}\r\n")?;
        out.write_all(data)?;
        out.write_all(b"\r\n")?;
        out.flush()?;
        up.consume(n);
    }
    out.write_all(b"0\r\n\r\n")?;
    out.flush()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_status_and_type_and_frames_the_body() {
        let up = b"HTTP/1.0 409 Conflict\r\ncontent-type: application/x-ndjson\r\nServer: x\r\n\r\n{\"a\":1}\n";
        let mut out = Vec::new();
        copy(&up[..], &mut out).unwrap();
        let text = String::from_utf8(out).unwrap();
        assert!(text.starts_with("HTTP/1.1 409 "));
        assert!(text.contains("Content-Type: application/x-ndjson\r\n"));
        assert!(!text.contains("Server: x"));
        assert!(text.ends_with("\r\n\r\n8\r\n{\"a\":1}\n\r\n0\r\n\r\n"));
    }

    #[test]
    fn answers_even_if_the_service_dies() {
        for broken in [&b""[..], b"nonsense", b"HTTP/1.0 200 OK\r\nA: b\r\n"] {
            let mut out = Vec::new();
            copy(broken, &mut out).unwrap();
            assert!(out.starts_with(b"HTTP/1.1 502 "));
        }
    }
}
