//! Configuration. Every field has a default, so a missing or partial file is fine.
use serde::Deserialize;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Config {
    /// Must be a loopback address; anything else is refused at startup.
    pub listen: String,
    pub ui_dir: PathBuf,
    /// Later directories override earlier ones when extension ids collide.
    pub extension_dirs: Vec<PathBuf>,
    pub disabled_extensions: Vec<String>,
    /// Private socket of the AI service.
    pub ai_socket: PathBuf,
    /// Private socket of the helper that runs approved actions.
    pub helper_socket: PathBuf,
    /// Where the activity log is kept.
    pub state_dir: PathBuf,
    pub sample_interval_ms: u64,
    pub history_samples: usize,
}

impl Default for Config {
    fn default() -> Self {
        Config {
            listen: "127.0.0.1:7070".into(),
            ui_dir: "/usr/share/taurus/ui".into(),
            extension_dirs: vec![
                "/usr/lib/taurus/extensions".into(),
                "/etc/taurus/extensions".into(),
            ],
            disabled_extensions: vec![],
            ai_socket: "/run/taurus-ai/ai.sock".into(),
            helper_socket: "/run/taurus-helper/helper.sock".into(),
            state_dir: "/var/lib/taurus".into(),
            sample_interval_ms: 1000,
            history_samples: 120,
        }
    }
}

impl Config {
    pub fn load(path: &Path) -> Result<Self, String> {
        let cfg = match std::fs::read_to_string(path) {
            Ok(text) => {
                serde_json::from_str(&text).map_err(|e| format!("{}: {e}", path.display()))?
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Config::default(),
            Err(e) => return Err(format!("{}: {e}", path.display())),
        };
        cfg.validate()
    }

    fn validate(self) -> Result<Self, String> {
        let addr: std::net::SocketAddr = self
            .listen
            .parse()
            .map_err(|e| format!("listen '{}': {e}", self.listen))?;
        if !addr.ip().is_loopback() {
            return Err(format!("listen '{addr}' is not a loopback address"));
        }
        if self.sample_interval_ms < 200 || self.history_samples == 0 {
            return Err("sample_interval_ms must be >= 200 and history_samples >= 1".into());
        }
        Ok(self)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refuses_to_listen_on_the_network() {
        let c = Config { listen: "0.0.0.0:7070".into(), ..Config::default() };
        assert!(c.validate().unwrap_err().contains("loopback"));
    }

    #[test]
    fn partial_config_keeps_defaults() {
        let c: Config = serde_json::from_str(r#"{"history_samples": 5}"#).unwrap();
        assert_eq!(c.history_samples, 5);
        assert_eq!(c.listen, "127.0.0.1:7070");
    }
}
