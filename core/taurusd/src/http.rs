//! The versioned local API, and static files for the desktop and extension panels.
use crate::actions::{self, Actions, Refusal};
use crate::extensions::{is_inside, Capability, Extension, Registry, Risk, RunsAs};
use crate::metrics::{self, now_ms, History};
use crate::runner::Failure;
use crate::{config::Config, peer, relay};
use serde_json::{json, Value};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tiny_http::{Header, Method, Request, Response};

const MAX_BODY: u64 = 64 * 1024;

pub struct App {
    pub cfg: Config,
    pub sysroot: PathBuf,
    pub registry: Registry,
    pub history: Mutex<History>,
    pub actions: Actions,
    pub device: Option<String>,
    pub kernel: Option<String>,
    pub simulated: bool,
}

pub struct Reply {
    pub status: u16,
    pub kind: &'static str,
    pub body: Vec<u8>,
}

fn reply(status: u16, v: Value) -> Reply {
    Reply { status, kind: "application/json", body: v.to_string().into_bytes() }
}

fn error(status: u16, code: &str, message: impl Into<String>) -> Reply {
    reply(status, json!({"error": {"code": code, "message": message.into()}}))
}

pub struct Incoming<'a> {
    pub method: &'a str,
    pub path: &'a str,
    pub host: Option<&'a str>,
    pub origin: Option<&'a str>,
    /// Value of `X-Taurus-Client`, which web pages cannot send across origins.
    pub client: Option<&'a str>,
    pub body: &'a str,
    /// Port the caller connected from, used to look up whose connection it is.
    pub port: Option<u16>,
}

impl App {
    /// Refuses requests that did not come from the desktop or a local program.
    fn guard(&self, r: &Incoming) -> Option<Reply> {
        // Checking Host stops DNS-rebinding; checking Origin stops other web pages
        // and sandboxed panels from reaching the API through the browser.
        let port = self.cfg.listen.rsplit(':').next().unwrap_or("");
        let hosts = [self.cfg.listen.clone(), format!("localhost:{port}")];
        if !r.host.is_some_and(|h| hosts.iter().any(|x| x == h)) {
            return Some(error(403, "bad_host", "unexpected Host header"));
        }
        if r.origin.is_some_and(|o| !hosts.iter().any(|h| o == format!("http://{h}"))) {
            return Some(error(403, "bad_origin", "requests from other origins are not allowed"));
        }
        // Web pages cannot add this header across origins, so nothing can be changed by a link.
        if r.method != "GET" && r.client.is_none() {
            return Some(error(403, "missing_client", "X-Taurus-Client header is required"));
        }
        None
    }

    pub fn handle(&self, r: &Incoming) -> Reply {
        if let Some(refusal) = self.guard(r) {
            return refusal;
        }
        let path = r.path.split('?').next().unwrap_or("/");
        match (r.method, path) {
            ("GET", "/v1/info") => reply(200, json!({
                "os": "Taurus OS", "version": env!("CARGO_PKG_VERSION"), "api": "v1",
                "device": self.device, "kernel": self.kernel, "simulated": self.simulated,
            })),
            ("GET", "/v1/stats") => {
                let h = self.history.lock().unwrap_or_else(|e| e.into_inner());
                reply(200, json!({
                    "latest": h.latest(), "history": h.all(),
                    "timezone": metrics::timezone(&self.sysroot), "clock_synced": metrics::clock_synced(&self.sysroot),
                }))
            }
            ("GET", "/v1/extensions") => reply(200, json!({
                "extensions": self.registry.extensions.values().collect::<Vec<_>>(),
                "problems": self.registry.problems,
            })),
            (_, p) if p == "/v1/actions" || p.starts_with("/v1/actions/") => self.act(p, r),
            ("POST", p) if p.starts_with("/v1/capabilities/") => self.invoke(p, r),
            (_, p) if p.starts_with("/v1/") => error(404, "not_found", "no such API route"),
            ("GET", p) => self.file(p),
            _ => error(405, "method_not_allowed", "method not allowed"),
        }
    }

    fn invoke(&self, path: &str, r: &Incoming) -> Reply {
        let name = path["/v1/capabilities/".len()..].trim_end_matches("/invoke");
        let Some((ext, cap)) = self.registry.capability(name) else {
            return error(404, "unknown_capability", format!("no capability '{name}'"));
        };
        // This route only reads. Everything else goes through /v1/actions and is approved there.
        if cap.risk != Risk::Read {
            return error(403, "approval_required", format!("'{name}' needs approval: propose it with /v1/actions"));
        }
        // These see more than the core service can, such as the person's own files.
        if cap.runs_as != RunsAs::Service && !self.is_person(r) {
            return error(403, "not_a_person", "only the person using this device can do this");
        }
        let args = if r.body.trim().is_empty() {
            Value::Null
        } else {
            match serde_json::from_str(r.body) {
                Ok(v) => v,
                Err(e) => return error(400, "bad_json", e.to_string()),
            }
        };
        if let Err(e) = cap.command(&args) {
            return error(400, "bad_arguments", e);
        }
        let started = now_ms();
        let result = self.execute(ext, cap, &args);
        eprintln!(
            "capability={name} client={:?} ok={} ms={}",
            r.client.unwrap_or(""), result.is_ok(), now_ms().saturating_sub(started)
        );
        match result {
            Ok(text) => {
                let value = serde_json::from_str(&text).unwrap_or(Value::String(text));
                reply(200, json!({"result": value}))
            }
            Err(e) => error(502, "capability_failed", e.for_people()),
        }
    }

    fn execute(&self, ext: &Extension, cap: &Capability, args: &Value) -> Result<String, Failure> {
        actions::execute(&self.cfg, &self.sysroot, self.simulated, ext, cap, args)
    }

    fn is_person(&self, r: &Incoming) -> bool {
        if self.simulated {
            return true;
        }
        let listen = self.cfg.listen.rsplit(':').next().and_then(|p| p.parse().ok());
        match (listen, r.port) {
            (Some(l), Some(c)) => peer::uid(&self.sysroot, l, c).is_some_and(peer::is_person),
            _ => false,
        }
    }

    /// Proposing, approving, cancelling, undoing and listing actions.
    fn act(&self, path: &str, r: &Incoming) -> Reply {
        if !self.is_person(r) {
            eprintln!("refused {path}: not the person at the desktop");
            return error(403, "not_a_person", "only the person using this device can do this");
        }
        let run = |e: &Extension, c: &Capability, a: &Value| self.execute(e, c, a);
        let steps: Vec<&str> = path["/v1/actions".len()..].split('/').skip(1).collect();
        let result = match (r.method, steps.as_slice()) {
            ("GET", []) => return reply(200, json!({"actions": self.actions.list()})),
            ("POST", []) => {
                let Ok(b) = serde_json::from_str::<Value>(r.body) else {
                    return error(400, "bad_json", "the request is not valid JSON");
                };
                let source = b["source"].as_str().unwrap_or("desktop");
                let plain = |c: char| c.is_ascii_alphanumeric() || ".:-".contains(c);
                if source.len() > 80 || !source.chars().all(plain) {
                    return error(400, "bad_source", "source is not valid");
                }
                let name = b["capability"].as_str().unwrap_or("");
                self.actions.propose(&self.registry, name, b["args"].clone(), source, run)
            }
            ("POST", [id, verb]) => match (id.parse::<u64>(), *verb) {
                (Ok(id), "approve") => self.actions.approve(&self.registry, id, run),
                (Ok(id), "cancel") => self.actions.cancel(id),
                (Ok(id), "undo") => self.actions.undo(&self.registry, id, run),
                _ => return error(404, "not_found", "no such API route"),
            },
            _ => return error(404, "not_found", "no such API route"),
        };
        match result {
            Ok(v) => reply(200, v),
            Err(Refusal { status, code, message }) => error(status, code, message),
        }
    }

    fn file(&self, path: &str) -> Reply {
        let missing = || error(404, "not_found", "no such file");
        let (root, rel) = match path.strip_prefix("/ext/") {
            Some(rest) => {
                let Some((id, rel)) = rest.split_once('/') else { return missing() };
                let Some(e) = self.registry.extensions.get(id) else { return missing() };
                (e.dir.join("ui"), rel)
            }
            None if path == "/" => (self.cfg.ui_dir.clone(), "index.html"),
            None => (self.cfg.ui_dir.clone(), path.trim_start_matches('/')),
        };
        if !is_inside(Path::new(rel)) {
            return missing();
        }
        // Resolve symlinks before checking the file is still below its root.
        let (Ok(root), Ok(full)) = (root.canonicalize(), root.join(rel).canonicalize()) else {
            return missing();
        };
        if !full.starts_with(&root) {
            return missing();
        }
        let kind = match full.extension().and_then(|e| e.to_str()) {
            Some("html") => "text/html; charset=utf-8",
            Some("css") => "text/css; charset=utf-8",
            Some("js") => "text/javascript; charset=utf-8",
            Some("json") => "application/json",
            Some("svg") => "image/svg+xml",
            Some("png") => "image/png",
            Some("otf") => "font/otf",
            _ => return missing(),
        };
        match std::fs::read(&full) {
            Ok(body) => Reply { status: 200, kind, body },
            Err(_) => missing(),
        }
    }
}

/// Only plain characters, so a path can never alter the request sent to the AI service.
fn is_ai(path: &str) -> bool {
    path.strip_prefix("/v1/ai/").is_some_and(|p| {
        p.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b"./-".contains(&b))
    })
}

/// Panels are single files with no network access, sandboxed even if opened directly.
/// Their only way out is a message to the desktop, which checks the manifest.
fn content_policy(path: &str) -> &'static str {
    if path.starts_with("/ext/") {
        "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; sandbox allow-scripts"
    } else {
        "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'"
    }
}

pub fn serve(app: &App, mut req: Request) {
    let find = |req: &Request, n: &'static str| {
        req.headers().iter().find(|h| h.field.equiv(n)).map(|h| h.value.as_str().to_string())
    };
    let (host, origin, client) = (find(&req, "Host"), find(&req, "Origin"), find(&req, "X-Taurus-Client"));
    let method = match req.method() {
        Method::Get => "GET",
        Method::Post => "POST",
        _ => "OTHER",
    };
    let path = req.url().to_string();
    let port = req.remote_addr().map(|a| a.port());
    let mut body = String::new();
    let read = req.as_reader().take(MAX_BODY + 1).read_to_string(&mut body);
    let out = if read.is_err() || body.len() as u64 > MAX_BODY {
        error(400, "bad_body", "body must be UTF-8 and under 64 KiB")
    } else {
        let r = Incoming {
            method, path: &path, host: host.as_deref(), origin: origin.as_deref(),
            client: client.as_deref(), body: &body, port,
        };
        if is_ai(&path) && app.guard(&r).is_none() {
            match relay::open(&app.cfg.ai_socket, method, &path, &body) {
                Ok(up) => {
                    // An error here means the reader left or the AI service failed part way.
                    if let Err(e) = relay::copy(up, &mut *req.into_writer()) {
                        eprintln!("AI reply {path} ended early: {e}");
                    }
                    return;
                }
                Err(e) => {
                    eprintln!("AI service: {e}");
                    error(503, "ai_unavailable", "The AI service is not running")
                }
            }
        } else {
            app.handle(&r)
        }
    };
    if out.status == 403 {
        eprintln!("refused {method} {path:?} host={host:?} origin={origin:?} client={client:?}");
    }
    let policy = content_policy(&path);
    let mut resp = Response::from_data(out.body).with_status_code(out.status);
    for (k, v) in [
        ("Content-Type", out.kind),
        ("Cache-Control", "no-store"),
        ("X-Content-Type-Options", "nosniff"),
        ("Content-Security-Policy", policy),
    ] {
        if let Ok(h) = Header::from_bytes(k, v) {
            resp.add_header(h);
        }
    }
    let _ = req.respond(resp);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::extensions::API;

    fn app(tag: &str) -> App {
        let d = std::env::temp_dir().join(format!("taurusd-http-{}-{tag}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let ext = d.join("ext/t.one");
        std::fs::create_dir_all(ext.join("ui")).unwrap();
        std::fs::create_dir_all(d.join("ui")).unwrap();
        std::fs::write(d.join("ui/index.html"), "home").unwrap();
        std::fs::write(d.join("secret.html"), "secret").unwrap();
        std::os::unix::fs::symlink(d.join("secret.html"), ext.join("ui/link.html")).unwrap();
        std::fs::write(ext.join("ui/p.html"), "panel").unwrap();
        std::fs::write(ext.join("extension.json"), json!({"api": API, "id": "t.one", "name": "t", "version": "1",
            "capabilities": [
                {"name": "t.read", "description": "", "risk": "read", "exec": ["/bin/echo", "{\"a\":1}"]},
                {"name": "t.wipe", "description": "", "risk": "irreversible", "title": "Wipe", "exec": ["/bin/echo", "ran"]}
            ]}).to_string()).unwrap();
        let cfg = Config { ui_dir: d.join("ui"), ..Config::default() };
        App {
            registry: Registry::load(&[d.join("ext")], &[]), cfg, sysroot: "/".into(),
            actions: Actions::load(&d), history: Mutex::new(History::new(2)), device: None, kernel: None, simulated: true,
        }
    }

    fn req<'a>(method: &'a str, path: &'a str) -> Incoming<'a> {
        Incoming { method, path, host: Some("127.0.0.1:7070"), origin: None, client: Some("test"), body: "", port: None }
    }

    #[test]
    fn read_runs_but_irreversible_is_refused() {
        let a = app("risk");
        assert!(a.registry.problems.is_empty(), "{:?}", a.registry.problems);
        let ok = a.handle(&req("POST", "/v1/capabilities/t.read/invoke"));
        assert_eq!((ok.status, String::from_utf8(ok.body).unwrap()), (200, r#"{"result":{"a":1}}"#.into()));
        let no = a.handle(&req("POST", "/v1/capabilities/t.wipe/invoke"));
        assert_eq!(no.status, 403);
        assert!(String::from_utf8(no.body).unwrap().contains("approval_required"));
    }

    #[test]
    fn other_sites_and_panels_cannot_call_the_api() {
        let a = app("origin");
        let p = "/v1/capabilities/t.read/invoke";
        assert_eq!(a.handle(&Incoming { origin: Some("https://evil.test"), ..req("POST", p) }).status, 403);
        assert_eq!(a.handle(&Incoming { origin: Some("null"), ..req("POST", p) }).status, 403);
        assert_eq!(a.handle(&Incoming { host: Some("evil.test:7070"), ..req("GET", "/v1/info") }).status, 403);
        assert_eq!(a.handle(&Incoming { client: None, ..req("POST", p) }).status, 403);
    }

    #[test]
    fn actions_need_a_person_and_an_approval() {
        let mut a = app("act");
        let body = r#"{"capability":"t.wipe","source":"ai"}"#;
        let ask = |a: &App, path: &str, body: &str| {
            let out = a.handle(&Incoming { body, ..req("POST", path) });
            (out.status, serde_json::from_slice::<Value>(&out.body).unwrap())
        };
        let (status, v) = ask(&a, "/v1/actions", body);
        assert_eq!((status, v["state"].as_str()), (200, Some("needs_approval")));
        let approve = format!("/v1/actions/{}/approve", v["id"]);
        // A caller whose account cannot be confirmed is refused.
        a.simulated = false;
        assert_eq!(ask(&a, &approve, "").0, 403);
        assert_eq!(ask(&a, "/v1/actions", body).0, 403);
        a.simulated = true;
        assert_eq!(ask(&a, &approve, "").1["state"], "done");
        assert_eq!(ask(&a, &approve, "").0, 409);
        for bad in ["/v1/actionsx", "/v1/actions/x/approve", "/v1/actions/1/run", "/v1/actions/1"] {
            assert_eq!(ask(&a, bad, "").0, 404, "{bad}");
        }
    }

    #[test]
    fn ai_requests_are_guarded_and_plain() {
        let a = app("ai");
        assert!(a.guard(&req("POST", "/v1/ai/chat")).is_none());
        assert!(a.guard(&Incoming { client: None, ..req("POST", "/v1/ai/chat") }).is_some());
        assert!(a.guard(&Incoming { origin: Some("null"), ..req("GET", "/v1/ai/status") }).is_some());
        assert!(is_ai("/v1/ai/models/qwen2.5-0.5b/start"));
        assert!(!is_ai("/v1/ai/x HTTP/1.0\r\nA: b") && !is_ai("/v1/info"));
    }

    #[test]
    fn files_cannot_escape_their_root() {
        let a = app("files");
        assert_eq!(a.handle(&req("GET", "/")).body, b"home");
        assert_eq!(a.handle(&req("GET", "/ext/t.one/p.html")).body, b"panel");
        for p in ["/../secret.html", "/ext/t.one/../extension.json", "/ext/t.one/link.html", "//etc/passwd", "/ext/none/p.html"] {
            assert_eq!(a.handle(&req("GET", p)).status, 404, "{p}");
        }
    }
}
