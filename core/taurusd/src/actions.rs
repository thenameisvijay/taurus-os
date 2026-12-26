//! Approval, undo and the activity log.
//!
//! Anyone may propose an action, the AI included. Only reading happens at once. Every
//! change waits here until a person approves that exact action with those exact arguments,
//! and is written to the log before it starts.
use crate::extensions::{Capability, Extension, Registry, Risk, RunsAs};
use crate::metrics::now_ms;
use crate::runner::{self, Failure};
use crate::{config::Config, helper};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::time::Duration;

const EXPIRES_MS: u64 = 5 * 60 * 1000;
const MAX_WAITING: usize = 8;
const KEEP: usize = 300;
const MAX_LOG_BYTES: u64 = 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum State {
    Waiting,
    Running,
    Done,
    Failed,
    Cancelled,
    /// The device stopped while it was running, so the outcome is unknown.
    Interrupted,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Entry {
    pub id: u64,
    pub time_ms: u64,
    pub source: String,
    pub capability: String,
    pub title: String,
    pub risk: Risk,
    pub args: Value,
    pub state: State,
    #[serde(default)]
    pub message: Option<String>,
    /// Arguments for the capability that reverses this.
    #[serde(default)]
    pub undo: Option<Value>,
    #[serde(default)]
    pub undone_by: Option<u64>,
    #[serde(default)]
    pub undoes: Option<u64>,
}

impl Entry {
    fn can_undo(&self) -> bool {
        self.state == State::Done && self.undo.is_some() && self.undone_by.is_none()
    }

    /// What the desktop sees. The undo arguments stay internal.
    pub fn view(&self) -> Value {
        json!({
            "id": self.id, "time_ms": self.time_ms, "source": self.source, "capability": self.capability,
            "title": self.title, "risk": self.risk, "args": self.args, "state": self.state,
            "message": self.message, "can_undo": self.can_undo(), "undone": self.undone_by.is_some(),
            "undoes": self.undoes,
        })
    }
}

#[derive(Debug, PartialEq)]
pub struct Refusal {
    pub status: u16,
    pub code: &'static str,
    pub message: String,
}

fn refuse<T>(status: u16, code: &'static str, message: impl Into<String>) -> Result<T, Refusal> {
    Err(Refusal { status, code, message: message.into() })
}

struct Inner {
    entries: BTreeMap<u64, Entry>,
    /// Full arguments of waiting actions that include a secret. Kept in memory only.
    secrets: BTreeMap<u64, Value>,
    next: u64,
}

pub struct Actions {
    file: PathBuf,
    inner: Mutex<Inner>,
    /// Held while something changes, so two actions never overlap.
    changing: Mutex<()>,
}

/// Runs a capability with the permissions its manifest asks for.
pub fn execute(
    cfg: &Config, sysroot: &Path, simulated: bool, ext: &Extension, cap: &Capability, args: &Value,
) -> Result<String, Failure> {
    let argv = cap.command(args).map_err(Failure::Internal)?;
    let timeout = Duration::from_millis(cap.timeout_ms);
    if cap.runs_as == RunsAs::Service {
        let root = sysroot.display().to_string();
        return runner::run(&ext.dir, &[("TAURUS_SYSROOT", &root)], &argv, &cap.secrets(args), timeout);
    }
    if simulated {
        return Err(Failure::Explained("The simulator cannot do this. It works on the device.".into()));
    }
    helper::request(&cfg.helper_socket, &cap.name, args, timeout)
}

impl Actions {
    pub fn load(state_dir: &Path) -> Self {
        let file = state_dir.join("actions.jsonl");
        let mut entries: BTreeMap<u64, Entry> = BTreeMap::new();
        // One snapshot per line; the last for an id wins. A line cut short by a power
        // failure is skipped.
        for line in std::fs::read_to_string(&file).unwrap_or_default().lines() {
            if let Ok(mut e) = serde_json::from_str::<Entry>(line) {
                if matches!(e.state, State::Running | State::Waiting) {
                    e.state = State::Interrupted;
                    e.message = Some("The device stopped before this finished.".into());
                }
                entries.insert(e.id, e);
            }
        }
        let next = entries.keys().next_back().map_or(1, |n| n + 1);
        Actions { file, inner: Mutex::new(Inner { entries, secrets: BTreeMap::new(), next }), changing: Mutex::new(()) }
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn save(&self, inner: &mut Inner, id: u64) -> std::io::Result<()> {
        while inner.entries.len() > KEEP {
            inner.entries.pop_first();
        }
        let line = |e: &Entry| serde_json::to_string(e).map(|s| s + "\n").map_err(std::io::Error::other);
        if std::fs::metadata(&self.file).is_ok_and(|m| m.len() > MAX_LOG_BYTES) {
            let tmp = self.file.with_extension("new");
            let mut f = std::fs::File::create(&tmp)?;
            for e in inner.entries.values().filter(|e| e.state != State::Waiting) {
                f.write_all(line(e)?.as_bytes())?;
            }
            f.sync_all()?;
            return std::fs::rename(tmp, &self.file);
        }
        let Some(e) = inner.entries.get(&id) else { return Ok(()) };
        let mut f = std::fs::OpenOptions::new().create(true).append(true).open(&self.file)?;
        // The leading newline separates this from a line that was cut short.
        f.write_all(format!("\n{}", line(e)?).as_bytes())?;
        f.sync_data()
    }

    pub fn list(&self) -> Vec<Value> {
        self.lock().entries.values().rev().filter(|e| e.state != State::Waiting).take(100).map(Entry::view).collect()
    }

    /// Returns the finished result of a read, or a proposal that waits for approval.
    pub fn propose(
        &self, reg: &Registry, name: &str, args: Value, source: &str,
        exec: impl Fn(&Extension, &Capability, &Value) -> Result<String, Failure>,
    ) -> Result<Value, Refusal> {
        let args = if args.is_null() { json!({}) } else { args };
        let Some((ext, cap)) = reg.capability(name) else {
            return refuse(404, "unknown_capability", format!("There is no action called '{name}'."));
        };
        // Agents are the same AI under other names, and get the same limits.
        let by_ai = source == "ai" || source.starts_with("agent:");
        if by_ai && !cap.ai {
            return refuse(403, "not_for_ai", format!("The AI may not use '{name}'."));
        }
        if let Err(e) = cap.command(&args) {
            return refuse(400, "bad_arguments", e);
        }
        let mut entry = Entry {
            id: 0, time_ms: now_ms(), source: source.into(), capability: name.into(),
            title: if cap.title.is_empty() { ext.manifest.name.clone() } else { cap.title.clone() },
            risk: cap.risk, args: cap.public(&args), state: State::Waiting,
            message: None, undo: None, undone_by: None, undoes: None,
        };
        if cap.risk == Risk::Read {
            let result = exec(ext, cap, &args);
            let title = entry.title.clone();
            entry.state = if result.is_ok() { State::Done } else { State::Failed };
            // Worth a record when the AI looked at something; not each time a screen refreshes.
            if by_ai {
                entry.message = result.as_ref().err().map(Failure::for_people);
                let mut inner = self.lock();
                let id = insert(&mut inner, entry);
                if let Err(e) = self.save(&mut inner, id) {
                    eprintln!("activity log: {e}");
                }
            }
            return match result {
                Ok(out) => Ok(json!({"state": "done", "title": title, "result": as_json(out)})),
                Err(f) => {
                    eprintln!("{name}: {f:?}");
                    refuse(502, "action_failed", f.for_people())
                }
            };
        }
        let mut inner = self.lock();
        let now = now_ms();
        inner.entries.retain(|_, e| e.state != State::Waiting || now.saturating_sub(e.time_ms) < EXPIRES_MS);
        if inner.entries.values().filter(|e| e.state == State::Waiting).count() >= MAX_WAITING {
            return refuse(429, "too_many", "Too many actions are waiting for approval.");
        }
        let hidden = entry.args != args;
        let id = insert(&mut inner, entry);
        let Inner { entries, secrets, .. } = &mut *inner;
        secrets.retain(|id, _| entries.get(id).is_some_and(|e| e.state == State::Waiting));
        if hidden {
            secrets.insert(id, args);
        }
        let mut view = inner.entries[&id].view();
        view["state"] = json!("needs_approval");
        view["undoable"] = json!(cap.undo.is_some());
        Ok(view)
    }

    pub fn cancel(&self, id: u64) -> Result<Value, Refusal> {
        let mut inner = self.lock();
        let e = waiting(&mut inner, id)?;
        e.state = State::Cancelled;
        let view = e.view();
        inner.secrets.remove(&id);
        if let Err(e) = self.save(&mut inner, id) {
            eprintln!("activity log: {e}");
        }
        Ok(view)
    }

    pub fn approve(
        &self, reg: &Registry, id: u64,
        exec: impl Fn(&Extension, &Capability, &Value) -> Result<String, Failure>,
    ) -> Result<Value, Refusal> {
        let _one = self.changing.lock().unwrap_or_else(|e| e.into_inner());
        let mut inner = self.lock();
        waiting(&mut inner, id)?.state = State::Running;
        self.start(inner, id)?;
        Ok(self.finish(reg, id, exec))
    }

    pub fn undo(
        &self, reg: &Registry, id: u64,
        exec: impl Fn(&Extension, &Capability, &Value) -> Result<String, Failure>,
    ) -> Result<Value, Refusal> {
        let _one = self.changing.lock().unwrap_or_else(|e| e.into_inner());
        let mut inner = self.lock();
        let Some(old) = inner.entries.get(&id).filter(|e| e.can_undo()).cloned() else {
            return refuse(409, "cannot_undo", "This can no longer be undone.");
        };
        let reverse = reg.capability(&old.capability).and_then(|(_, c)| reg.capability(c.undo.as_deref()?));
        let Some((_, cap)) = reverse else {
            return refuse(409, "cannot_undo", "The extension that did this is not available.");
        };
        let new = insert(&mut inner, Entry {
            id: 0, time_ms: now_ms(), source: "desktop".into(), capability: cap.name.clone(),
            title: format!("Undo: {}", old.title), risk: cap.risk, args: old.undo.unwrap_or_default(),
            state: State::Running, message: None, undo: None, undone_by: None, undoes: Some(id),
        });
        self.start(inner, new)?;
        let view = self.finish(reg, new, exec);
        if view["state"] == "done" {
            let mut inner = self.lock();
            if let Some(e) = inner.entries.get_mut(&id) {
                e.undone_by = Some(new);
            }
            if let Err(e) = self.save(&mut inner, id) {
                eprintln!("activity log: {e}");
            }
        }
        Ok(view)
    }

    /// Records that something is about to happen. If that is impossible, it must not happen.
    fn start(&self, mut inner: MutexGuard<Inner>, id: u64) -> Result<(), Refusal> {
        if let Err(e) = self.save(&mut inner, id) {
            eprintln!("activity log: {e}");
            inner.entries.remove(&id);
            return refuse(507, "cannot_record", "Nothing was done, because the activity log cannot be written.");
        }
        Ok(())
    }

    fn finish(
        &self, reg: &Registry, id: u64,
        exec: impl Fn(&Extension, &Capability, &Value) -> Result<String, Failure>,
    ) -> Value {
        let (name, args) = {
            let mut inner = self.lock();
            let full = inner.secrets.remove(&id);
            let e = &inner.entries[&id];
            (e.capability.clone(), full.unwrap_or_else(|| e.args.clone()))
        };
        let (result, undoable) = match reg.capability(&name) {
            Some((ext, cap)) => (exec(ext, cap, &args), cap.undo.is_some()),
            None => (Err(Failure::Internal("the action no longer exists".into())), false),
        };
        let mut inner = self.lock();
        let Some(e) = inner.entries.get_mut(&id) else { return Value::Null };
        match result {
            Ok(out) => {
                let out = as_json(out);
                e.state = State::Done;
                e.message = Some(out["message"].as_str().unwrap_or("Done.").into());
                e.undo = out.get("undo").filter(|u| undoable && u.is_object()).cloned();
            }
            Err(f) => {
                eprintln!("{name}: {f:?}");
                e.state = State::Failed;
                e.message = Some(f.for_people());
            }
        }
        let view = e.view();
        if let Err(e) = self.save(&mut inner, id) {
            eprintln!("activity log: {e}");
        }
        view
    }
}

fn insert(inner: &mut Inner, mut e: Entry) -> u64 {
    e.id = inner.next;
    inner.next += 1;
    let id = e.id;
    inner.entries.insert(id, e);
    id
}

fn waiting(inner: &mut Inner, id: u64) -> Result<&mut Entry, Refusal> {
    match inner.entries.get_mut(&id) {
        Some(e) if e.state == State::Waiting && now_ms().saturating_sub(e.time_ms) < EXPIRES_MS => Ok(e),
        _ => refuse(409, "not_waiting", "This request has expired or was already answered."),
    }
}

fn as_json(text: String) -> Value {
    serde_json::from_str(&text).unwrap_or(Value::String(text))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::extensions::API;
    use std::cell::RefCell;

    fn setup(tag: &str) -> (Actions, Registry, PathBuf) {
        let d = std::env::temp_dir().join(format!("taurusd-act-{}-{tag}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(d.join("e/t.one")).unwrap();
        let cap = |n: &str, more: Value| {
            let mut c = json!({"name": n, "description": "", "title": n, "exec": ["/bin/true", "{v}"],
                "args": {"v": {"type": "integer", "min": 0, "max": 9}}});
            c.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
            c
        };
        std::fs::write(d.join("e/t.one/extension.json"), json!({"api": API, "id": "t.one", "name": "t", "version": "1",
            "capabilities": [cap("t.get", json!({"risk": "read"})), cap("t.set", json!({"risk": "change", "undo": "t.set"})),
                cap("t.wipe", json!({"risk": "irreversible"})),
                cap("t.join", json!({"risk": "irreversible", "ai": false, "exec": ["/bin/cat"],
                    "args": {"password": {"type": "string", "secret": true}}})),
                cap("t.private", json!({"risk": "read", "ai": false}))]}).to_string()).unwrap();
        let reg = Registry::load(&[d.join("e")], &[]);
        assert!(reg.problems.is_empty(), "{:?}", reg.problems);
        (Actions::load(&d), reg, d)
    }

    /// Stands in for a device with one setting.
    struct Device(RefCell<i64>, RefCell<u32>);
    impl Device {
        fn run(&self, _: &Extension, c: &Capability, a: &Value) -> Result<String, Failure> {
            *self.1.borrow_mut() += 1;
            let old = *self.0.borrow();
            if c.risk != Risk::Read {
                *self.0.borrow_mut() = a["v"].as_i64().unwrap();
            }
            Ok(json!({"message": format!("was {old}"), "undo": {"v": old}}).to_string())
        }
    }

    #[test]
    fn a_change_waits_for_approval_runs_once_and_can_be_undone() {
        let (a, reg, d) = setup("flow");
        let dev = Device(RefCell::new(1), RefCell::new(0));
        let ex = |e: &Extension, c: &Capability, v: &Value| dev.run(e, c, v);
        let p = a.propose(&reg, "t.set", json!({"v": 5}), "ai", ex).unwrap();
        assert_eq!((p["state"].as_str(), *dev.1.borrow()), (Some("needs_approval"), 0));
        let id = p["id"].as_u64().unwrap();
        assert_eq!(a.approve(&reg, id, ex).unwrap()["can_undo"], true);
        assert_eq!(*dev.0.borrow(), 5);
        assert_eq!(a.approve(&reg, id, ex).unwrap_err().code, "not_waiting");
        // Undo still works after a restart.
        let a = Actions::load(&d);
        assert_eq!(a.undo(&reg, id, ex).unwrap()["state"], "done");
        assert_eq!(*dev.0.borrow(), 1);
        assert_eq!(a.undo(&reg, id, ex).unwrap_err().code, "cannot_undo");
        assert_eq!(*dev.1.borrow(), 2);
    }

    #[test]
    fn cancelled_unknown_and_invalid_actions_never_run() {
        let (a, reg, _) = setup("refuse");
        let ex = |_: &Extension, _: &Capability, _: &Value| -> Result<String, Failure> { panic!("ran") };
        let id = a.propose(&reg, "t.wipe", json!({"v": 1}), "ai", ex).unwrap()["id"].as_u64().unwrap();
        a.cancel(id).unwrap();
        assert_eq!(a.approve(&reg, id, ex).unwrap_err().code, "not_waiting");
        assert_eq!(a.approve(&reg, 999, ex).unwrap_err().code, "not_waiting");
        assert_eq!(a.propose(&reg, "sh", json!({}), "ai", ex).unwrap_err().code, "unknown_capability");
        assert_eq!(a.propose(&reg, "t.set", json!({"v": 10}), "ai", ex).unwrap_err().code, "bad_arguments");
        assert_eq!(a.propose(&reg, "t.private", json!({"v": 1}), "ai", ex).unwrap_err().code, "not_for_ai");
        assert_eq!(a.propose(&reg, "t.private", json!({"v": 1}), "agent:files", ex).unwrap_err().code, "not_for_ai");
    }

    #[test]
    fn a_password_reaches_the_program_but_not_the_log() {
        let (a, reg, d) = setup("secret");
        let seen = RefCell::new(Value::Null);
        let ex = |_: &Extension, _: &Capability, v: &Value| {
            *seen.borrow_mut() = v.clone();
            Ok(String::from("{}"))
        };
        let p = a.propose(&reg, "t.join", json!({"password": "hunter2"}), "desktop", ex).unwrap();
        assert_eq!(p["args"]["password"], "(hidden)");
        a.approve(&reg, p["id"].as_u64().unwrap(), ex).unwrap();
        assert_eq!(seen.borrow()["password"], "hunter2");
        assert!(!std::fs::read_to_string(d.join("actions.jsonl")).unwrap().contains("hunter2"));
        assert!(a.lock().secrets.is_empty());
    }

    #[test]
    fn approval_expires_and_the_queue_is_limited() {
        let (a, reg, _) = setup("expire");
        let ex = |_: &Extension, _: &Capability, _: &Value| -> Result<String, Failure> { panic!("ran") };
        let id = a.propose(&reg, "t.set", json!({"v": 1}), "ai", ex).unwrap()["id"].as_u64().unwrap();
        a.lock().entries.get_mut(&id).unwrap().time_ms -= EXPIRES_MS;
        assert_eq!(a.approve(&reg, id, ex).unwrap_err().code, "not_waiting");
        for _ in 0..MAX_WAITING {
            a.propose(&reg, "t.set", json!({"v": 1}), "ai", ex).unwrap();
        }
        assert_eq!(a.propose(&reg, "t.set", json!({"v": 1}), "ai", ex).unwrap_err().code, "too_many");
    }

    #[test]
    fn nothing_happens_if_it_cannot_be_recorded() {
        let (a, reg, d) = setup("norecord");
        let ex = |_: &Extension, _: &Capability, _: &Value| -> Result<String, Failure> { panic!("ran") };
        let id = a.propose(&reg, "t.set", json!({"v": 1}), "ai", ex).unwrap()["id"].as_u64().unwrap();
        std::fs::remove_dir_all(d).unwrap();
        assert_eq!(a.approve(&reg, id, ex).unwrap_err().code, "cannot_record");
    }

    #[test]
    fn log_survives_a_power_cut() {
        let (a, reg, d) = setup("cut");
        let ex = |_: &Extension, _: &Capability, _: &Value| Ok(String::from("{}"));
        let id = a.propose(&reg, "t.wipe", json!({"v": 1}), "ai", ex).unwrap()["id"].as_u64().unwrap();
        a.approve(&reg, id, ex).unwrap();
        let mut e = a.lock().entries[&id].clone();
        (e.id, e.state) = (id + 1, State::Running);
        let mut f = std::fs::OpenOptions::new().append(true).open(d.join("actions.jsonl")).unwrap();
        write!(f, "{}\n{{\"id\": 9, \"ti", serde_json::to_string(&e).unwrap()).unwrap();
        let b = Actions::load(&d);
        let id = b.propose(&reg, "t.wipe", json!({"v": 1}), "ai", ex).unwrap()["id"].as_u64().unwrap();
        b.cancel(id).unwrap();
        let states: Vec<_> = Actions::load(&d).list().iter().map(|e| e["state"].as_str().unwrap().to_string()).collect();
        assert_eq!(states, ["cancelled", "interrupted", "done"]);
    }
}
