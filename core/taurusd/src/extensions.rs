//! Extensions are how Taurus OS grows. One is a directory with an `extension.json`; it can
//! add capabilities (typed operations) and panels (UI). A broken extension is reported
//! and skipped: it can never stop the system from starting.
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;
use std::path::{Component, Path, PathBuf};

pub const API: &str = "taurus.extension/v1";

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Manifest {
    pub api: String,
    pub id: String,
    pub name: String,
    pub version: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub capabilities: Vec<Capability>,
    #[serde(default)]
    pub panels: Vec<Panel>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Panel {
    pub id: String,
    pub title: String,
    /// HTML file, relative to the extension's `ui/` directory.
    pub entry: String,
    /// One of the desktop's own symbols, by name. Unknown names get the usual one.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub icon: String,
    /// Capabilities this panel may call. The desktop enforces the list.
    #[serde(default)]
    pub uses: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Risk {
    /// Observes only.
    Read,
    /// Changes something that can be undone.
    Change,
    /// Cannot be undone, or leaves the device.
    Irreversible,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Capability {
    pub name: String,
    pub description: String,
    pub risk: Risk,
    #[serde(default)]
    pub args: BTreeMap<String, ArgSpec>,
    /// Shown to the person who approves it. Written by the extension, never by the AI.
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub runs_as: RunsAs,
    /// The capability that reverses this one. Required for `change`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub undo: Option<String>,
    /// Set to false to keep the AI from proposing it.
    #[serde(default = "yes")]
    pub ai: bool,
    /// Program and arguments. Never passed to a shell. `{name}` inserts one argument.
    #[serde(skip_serializing)]
    pub exec: Vec<String>,
    #[serde(default = "default_timeout")]
    pub timeout_ms: u64,
}

/// Whose permissions the program gets. Anything but `Service` goes through the helper.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum RunsAs {
    /// The core service: can look, cannot change anything.
    #[default]
    Service,
    /// The person using the desktop.
    User,
    /// The system itself.
    System,
}

fn yes() -> bool {
    true
}

fn default_timeout() -> u64 {
    5_000
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(tag = "type", rename_all = "lowercase", deny_unknown_fields)]
pub enum ArgSpec {
    String {
        #[serde(default, skip_serializing_if = "String::is_empty")]
        description: String,
        #[serde(default = "default_len")]
        max_length: usize,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        one_of: Option<Vec<String>>,
        /// For passwords. Sent to the program on its input, never in its arguments, where
        /// other programs could see it, and never logged or shown.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        secret: bool,
    },
    Integer {
        #[serde(default, skip_serializing_if = "String::is_empty")]
        description: String,
        min: i64,
        max: i64,
    },
    Boolean {
        #[serde(default, skip_serializing_if = "String::is_empty")]
        description: String,
    },
}

fn default_len() -> usize {
    256
}

impl ArgSpec {
    pub fn is_secret(&self) -> bool {
        matches!(self, ArgSpec::String { secret: true, .. })
    }

    fn render(&self, key: &str, v: &Value) -> Result<String, String> {
        match self {
            ArgSpec::String { max_length, one_of, .. } => {
                let s = v.as_str().ok_or(format!("'{key}' must be a string"))?;
                if s.chars().count() > *max_length || s.contains('\0') {
                    return Err(format!("'{key}' is too long or contains NUL"));
                }
                // A leading dash could be read as an option by the target program.
                if s.starts_with('-') && !self.is_secret() {
                    return Err(format!("'{key}' must not start with '-'"));
                }
                if one_of.as_ref().is_some_and(|o| !o.iter().any(|x| x == s)) {
                    return Err(format!("'{key}' is not an allowed value"));
                }
                Ok(s.into())
            }
            ArgSpec::Integer { min, max, .. } => match v.as_i64() {
                Some(n) if (*min..=*max).contains(&n) => Ok(n.to_string()),
                _ => Err(format!("'{key}' must be an integer from {min} to {max}")),
            },
            ArgSpec::Boolean { .. } => {
                v.as_bool().map(|b| b.to_string()).ok_or(format!("'{key}' must be true or false"))
            }
        }
    }
}

fn placeholder(s: &str) -> Option<&str> {
    let k = s.strip_prefix('{')?.strip_suffix('}')?;
    let word = |c: char| c.is_ascii_alphanumeric() || c == '_' || c == '-';
    (!k.is_empty() && k.chars().all(word)).then_some(k)
}

impl Capability {
    /// The secret arguments as JSON for the program's input, or nothing if it takes none.
    pub fn secrets(&self, args: &Value) -> String {
        let secret = |(k, _): &(&String, &ArgSpec)| Some((k.to_string(), args.get(k.as_str())?.clone()));
        let found: serde_json::Map<_, _> = self.args.iter().filter(|(_, s)| s.is_secret()).filter_map(|a| secret(&a)).collect();
        if found.is_empty() { String::new() } else { Value::Object(found).to_string() }
    }

    /// The arguments as they may be shown and logged.
    pub fn public(&self, args: &Value) -> Value {
        let mut shown = args.clone();
        for (k, _) in self.args.iter().filter(|(_, s)| s.is_secret()) {
            if let Some(v) = shown.get_mut(k) {
                *v = Value::String(if v == "" { "" } else { "(hidden)" }.into());
            }
        }
        shown
    }

    /// Validates `args` strictly and returns the argument vector to run.
    pub fn command(&self, args: &Value) -> Result<Vec<String>, String> {
        let empty = serde_json::Map::new();
        let given = match args {
            Value::Null => &empty,
            Value::Object(m) => m,
            _ => return Err("args must be an object".into()),
        };
        if let Some(k) = given.keys().find(|k| !self.args.contains_key(*k)) {
            return Err(format!("unknown argument '{k}'"));
        }
        let mut rendered = BTreeMap::new();
        for (k, spec) in &self.args {
            let v = given.get(k).ok_or(format!("missing argument '{k}'"))?;
            rendered.insert(k.as_str(), spec.render(k, v)?);
        }
        Ok(self
            .exec
            .iter()
            .map(|a| placeholder(a).map_or_else(|| a.clone(), |k| rendered[k].clone()))
            .collect())
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct Extension {
    #[serde(flatten)]
    pub manifest: Manifest,
    #[serde(skip)]
    pub dir: PathBuf,
}

#[derive(Debug, Clone, Serialize)]
pub struct Problem {
    pub path: String,
    pub error: String,
}

#[derive(Default)]
pub struct Registry {
    pub extensions: BTreeMap<String, Extension>,
    pub problems: Vec<Problem>,
}

impl Registry {
    pub fn load(dirs: &[PathBuf], disabled: &[String]) -> Self {
        let mut reg = Registry::default();
        for root in dirs {
            let Ok(entries) = std::fs::read_dir(root) else { continue };
            let mut paths: Vec<_> = entries.flatten().map(|e| e.path()).filter(|p| p.is_dir()).collect();
            paths.sort();
            for dir in paths {
                match load_one(&dir) {
                    Ok(e) if disabled.contains(&e.manifest.id) => {}
                    Ok(e) => {
                        reg.extensions.insert(e.manifest.id.clone(), e);
                    }
                    Err(error) => {
                        reg.problems.push(Problem { path: dir.display().to_string(), error })
                    }
                }
            }
        }
        reg.drop_duplicate_capabilities();
        reg
    }

    /// Capability names are global. If two extensions claim one, neither silently wins:
    /// the later extension is dropped and reported.
    fn drop_duplicate_capabilities(&mut self) {
        let mut owners: BTreeMap<String, String> = BTreeMap::new();
        let mut rejected = vec![];
        for (id, e) in &self.extensions {
            let clash = e.manifest.capabilities.iter().find_map(|c| owners.get(&c.name).map(|o| (c, o)));
            if let Some((c, o)) = clash {
                rejected.push((id.clone(), format!("capability '{}' already provided by {o}", c.name)));
                continue;
            }
            for c in &e.manifest.capabilities {
                owners.insert(c.name.clone(), id.clone());
            }
        }
        for (id, error) in rejected {
            if let Some(e) = self.extensions.remove(&id) {
                self.problems.push(Problem { path: e.dir.display().to_string(), error });
            }
        }
    }

    pub fn capability(&self, name: &str) -> Option<(&Extension, &Capability)> {
        self.extensions
            .values()
            .find_map(|e| e.manifest.capabilities.iter().find(|c| c.name == name).map(|c| (e, c)))
    }
}

fn load_one(dir: &Path) -> Result<Extension, String> {
    let text = std::fs::read_to_string(dir.join("extension.json"))
        .map_err(|e| format!("extension.json: {e}"))?;
    let m: Manifest = serde_json::from_str(&text).map_err(|e| format!("extension.json: {e}"))?;
    if m.api != API {
        return Err(format!("unsupported api '{}', expected '{API}'", m.api));
    }
    let valid = |s: &str| {
        !s.is_empty()
            && s.split('.').all(|p| {
                !p.is_empty()
                    && p.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
            })
    };
    if !valid(&m.id) || dir.file_name().and_then(|n| n.to_str()) != Some(m.id.as_str()) {
        return Err(format!("id '{}' must be lowercase dotted and match its directory name", m.id));
    }
    let mut names = std::collections::BTreeSet::new();
    for c in &m.capabilities {
        if !valid(&c.name) || !names.insert(&c.name) {
            return Err(format!("capability name '{}' is invalid or repeated", c.name));
        }
        let program = c.exec.first().ok_or(format!("{}: exec is empty", c.name))?;
        let p = Path::new(program);
        if placeholder(program).is_some() || !(p.is_absolute() || is_inside(p)) {
            return Err(format!("{}: program must be absolute or inside the extension", c.name));
        }
        let secret = |k: &str| c.args.get(k).is_some_and(ArgSpec::is_secret);
        if c.exec.iter().any(|a| placeholder(a).is_some_and(secret)) {
            return Err(format!("{}: a secret argument is sent on the program's input, not in exec", c.name));
        }
        if c.ai && c.args.values().any(ArgSpec::is_secret) {
            return Err(format!("{}: needs \"ai\": false, because it takes a secret", c.name));
        }
        for a in &c.exec {
            if placeholder(a).is_some_and(|k| !c.args.contains_key(k)) {
                return Err(format!("{}: {a} has no matching argument", c.name));
            }
        }
        if c.title.is_empty() && c.risk != Risk::Read {
            return Err(format!("{}: needs a title to show when asking for approval", c.name));
        }
        match (&c.undo, c.risk) {
            (None, Risk::Change) => {
                return Err(format!("{}: a change must name its undo, or be declared irreversible", c.name))
            }
            (Some(_), Risk::Read | Risk::Irreversible) => {
                return Err(format!("{}: only a change can have an undo", c.name))
            }
            (Some(u), _) if !m.capabilities.iter().any(|o| &o.name == u && o.risk == Risk::Change) => {
                return Err(format!("{}: undo '{u}' is not a change in this extension", c.name))
            }
            _ => {}
        }
        if !(100..=60_000).contains(&c.timeout_ms) {
            return Err(format!("{}: timeout_ms must be 100 to 60000", c.name));
        }
    }
    for p in &m.panels {
        if !valid(&p.id) || !is_inside(Path::new(&p.entry)) {
            return Err(format!("panel '{}' has an invalid id or entry", p.id));
        }
    }
    Ok(Extension { manifest: m, dir: dir.into() })
}

/// True for a relative path with no `..`, root or prefix components.
pub fn is_inside(p: &Path) -> bool {
    p.components().next().is_some() && p.components().all(|c| matches!(c, Component::Normal(_)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("taurusd-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn put(root: &Path, id: &str, body: Value) {
        std::fs::create_dir_all(root.join(id)).unwrap();
        std::fs::write(root.join(id).join("extension.json"), body.to_string()).unwrap();
    }

    fn manifest(id: &str, cap: &str, exec: Value) -> Value {
        json!({"api": API, "id": id, "name": id, "version": "1", "capabilities": [
            {"name": cap, "description": "d", "risk": "read", "exec": exec}]})
    }

    #[test]
    fn broken_extension_does_not_block_good_one() {
        let d = tmp("broken");
        put(&d, "a.good", manifest("a.good", "x.y", json!(["/bin/true"])));
        std::fs::create_dir_all(d.join("b.bad")).unwrap();
        std::fs::write(d.join("b.bad/extension.json"), "{nope").unwrap();
        let r = Registry::load(&[d], &[]);
        assert!(r.capability("x.y").is_some());
        assert_eq!(r.problems.len(), 1);
    }

    #[test]
    fn later_dir_overrides_and_disabled_is_skipped() {
        let (a, b) = (tmp("sys"), tmp("local"));
        put(&a, "a.one", manifest("a.one", "old.cap", json!(["/bin/true"])));
        put(&b, "a.one", manifest("a.one", "new.cap", json!(["/bin/true"])));
        let dirs = [a, b];
        let r = Registry::load(&dirs, &[]);
        assert!(r.capability("new.cap").is_some() && r.capability("old.cap").is_none());
        assert!(Registry::load(&dirs, &["a.one".into()]).extensions.is_empty());
    }

    #[test]
    fn secrets_stay_out_of_arguments_logs_and_the_ai() {
        let d = tmp("secret");
        let ext = |exec: Value, ai: bool| json!({"api": API, "id": "a.one", "name": "a", "version": "1", "capabilities": [{
            "name": "x.join", "title": "Join", "description": "", "risk": "irreversible", "exec": exec, "ai": ai,
            "args": {"name": {"type": "string"}, "password": {"type": "string", "secret": true}}}]});
        for bad in [ext(json!(["/bin/true", "{password}"]), false), ext(json!(["/bin/true"]), true)] {
            put(&d, "a.one", bad);
            assert_eq!(Registry::load(std::slice::from_ref(&d), &[]).problems.len(), 1);
        }
        put(&d, "a.one", ext(json!(["/bin/true", "{name}"]), false));
        let reg = Registry::load(&[d], &[]);
        let (_, c) = reg.capability("x.join").unwrap();
        let args = json!({"name": "Home", "password": "-hunter2"});
        assert_eq!(c.command(&args).unwrap(), ["/bin/true", "Home"]);
        assert_eq!(c.secrets(&args), r#"{"password":"-hunter2"}"#);
        assert_eq!(c.public(&args), json!({"name": "Home", "password": "(hidden)"}));
    }

    #[test]
    fn changes_must_be_explained_and_reversible() {
        let d = tmp("undo");
        let cap = |extra: Value| {
            let mut c = json!({"name": "x.set", "description": "", "risk": "change", "exec": ["/bin/true"]});
            c.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
            json!({"api": API, "id": "a.one", "name": "a", "version": "1", "capabilities": [c]})
        };
        for bad in [
            json!({"undo": "x.set"}),
            json!({"title": "Set"}),
            json!({"title": "Set", "undo": "x.other"}),
            json!({"title": "Set", "undo": "x.set", "risk": "irreversible"}),
        ] {
            put(&d, "a.one", cap(bad.clone()));
            assert_eq!(Registry::load(std::slice::from_ref(&d), &[]).problems.len(), 1, "{bad}");
        }
        put(&d, "a.one", cap(json!({"title": "Set", "undo": "x.set"})));
        assert!(Registry::load(&[d], &[]).capability("x.set").is_some());
    }

    #[test]
    fn capability_name_clash_is_reported() {
        let d = tmp("clash");
        put(&d, "a.one", manifest("a.one", "x.y", json!(["/bin/true"])));
        put(&d, "a.two", manifest("a.two", "x.y", json!(["/bin/false"])));
        let r = Registry::load(&[d], &[]);
        assert_eq!(r.capability("x.y").unwrap().0.manifest.id, "a.one");
        assert!(r.problems[0].error.contains("already provided"));
    }

    #[test]
    fn program_cannot_escape_or_be_chosen_by_caller() {
        let d = tmp("escape");
        put(&d, "a.one", manifest("a.one", "x.a", json!(["../../bin/sh"])));
        put(&d, "a.two", manifest("a.two", "x.b", json!(["{prog}"])));
        assert_eq!(Registry::load(&[d], &[]).problems.len(), 2);
    }

    fn cap() -> Capability {
        serde_json::from_value(json!({"name": "n", "description": "", "risk": "read",
            "exec": ["/bin/echo", "{who}", "{n}"],
            "args": {"who": {"type": "string", "max_length": 20}, "n": {"type": "integer", "min": 1, "max": 3}}}))
        .unwrap()
    }

    #[test]
    fn arguments_stay_single_and_uninterpreted() {
        let argv = cap().command(&json!({"who": "a; rm -rf / $(x)", "n": 2})).unwrap();
        assert_eq!(argv, ["/bin/echo", "a; rm -rf / $(x)", "2"]);
    }

    #[test]
    fn bad_arguments_are_refused() {
        for bad in [
            json!({"who": "--flag", "n": 2}),
            json!({"who": "x", "n": 4}),
            json!({"who": "x"}),
            json!({"who": "x", "n": 1, "extra": 1}),
            json!({"who": "x".repeat(21), "n": 1}),
            json!([1]),
        ] {
            assert!(cap().command(&bad).is_err(), "{bad}");
        }
    }
}
