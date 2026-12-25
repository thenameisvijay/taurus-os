//! Reads live state from Linux /proc and /sys. History stays in RAM: nothing here
//! writes to the SD card. `sysroot` lets tests and the simulator supply their own files.
use serde::Serialize;
use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Sample {
    pub time_ms: u64,
    /// `None` until two readings exist, or if the source is unavailable.
    pub cpu_percent: Option<f64>,
    pub mem_total_kb: Option<u64>,
    pub mem_used_kb: Option<u64>,
    pub swap_used_kb: Option<u64>,
    pub temp_c: Option<f64>,
    /// Share of the last 10 s in which some task stalled waiting for memory.
    pub mem_pressure: Option<f64>,
    pub uptime_s: Option<f64>,
}

pub struct Sampler {
    sysroot: PathBuf,
    last_cpu: Option<(u64, u64)>,
}

impl Sampler {
    pub fn new(sysroot: &Path) -> Self {
        Sampler { sysroot: sysroot.into(), last_cpu: None }
    }

    fn read(&self, rel: &str) -> Option<String> {
        std::fs::read_to_string(self.sysroot.join(rel)).ok()
    }

    pub fn sample(&mut self) -> Sample {
        let cpu = self.read("proc/stat").and_then(|t| parse_cpu(&t));
        let cpu_percent = match (self.last_cpu, cpu) {
            (Some((b0, t0)), Some((b1, t1))) if t1 > t0 => {
                Some((100.0 * b1.saturating_sub(b0) as f64 / (t1 - t0) as f64).min(100.0))
            }
            _ => None,
        };
        if cpu.is_some() {
            self.last_cpu = cpu;
        }

        let mem = self.read("proc/meminfo").unwrap_or_default();
        let field = |k: &str| meminfo(&mem, k);
        let used = |total: &str, free: &str| Some(field(total)?.saturating_sub(field(free)?));

        Sample {
            time_ms: now_ms(),
            cpu_percent,
            mem_total_kb: field("MemTotal"),
            mem_used_kb: used("MemTotal", "MemAvailable"),
            swap_used_kb: used("SwapTotal", "SwapFree"),
            temp_c: self
                .read("sys/class/thermal/thermal_zone0/temp")
                .and_then(|t| t.trim().parse::<f64>().ok())
                .map(|m| m / 1000.0),
            mem_pressure: self.read("proc/pressure/memory").and_then(|t| parse_psi(&t)),
            uptime_s: self
                .read("proc/uptime")
                .and_then(|t| t.split_whitespace().next()?.parse().ok()),
        }
    }

    pub fn model(&self) -> Option<String> {
        self.read("proc/device-tree/model")
            .map(|m| m.trim_matches(|c: char| c == '\0' || c.is_whitespace()).to_string())
    }

    pub fn kernel(&self) -> Option<String> {
        self.read("proc/sys/kernel/osrelease").map(|s| s.trim().to_string())
    }
}

/// The time zone's name, such as `Asia/Kolkata`, from where `/etc/localtime` points.
pub fn timezone(sysroot: &Path) -> Option<String> {
    let target = std::fs::read_link(sysroot.join("etc/localtime")).ok()?;
    Some(target.to_str()?.split_once("zoneinfo/")?.1.to_string())
}

/// Whether the clock has been set from the internet since the device started.
pub fn clock_synced(sysroot: &Path) -> bool {
    sysroot.join("run/systemd/timesync/synchronized").exists()
}

pub fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// Returns (busy, total) jiffies. Guest time is already part of user time, so only
/// the first eight columns count.
fn parse_cpu(stat: &str) -> Option<(u64, u64)> {
    let line = stat.lines().find(|l| l.starts_with("cpu "))?;
    let v: Vec<u64> = line.split_whitespace().skip(1).take(8).map_while(|x| x.parse().ok()).collect();
    if v.len() < 5 {
        return None;
    }
    let total: u64 = v.iter().sum();
    Some((total - v[3] - v[4], total))
}

fn meminfo(text: &str, key: &str) -> Option<u64> {
    text.lines()
        .find_map(|l| l.strip_prefix(key)?.strip_prefix(':'))?
        .split_whitespace()
        .next()?
        .parse()
        .ok()
}

fn parse_psi(text: &str) -> Option<f64> {
    text.lines()
        .find(|l| l.starts_with("some "))?
        .split_whitespace()
        .find_map(|f| f.strip_prefix("avg10="))?
        .parse()
        .ok()
}

pub struct History {
    cap: usize,
    items: VecDeque<Sample>,
}

impl History {
    pub fn new(cap: usize) -> Self {
        History { cap, items: VecDeque::with_capacity(cap) }
    }
    pub fn push(&mut self, s: Sample) {
        if self.items.len() == self.cap {
            self.items.pop_front();
        }
        self.items.push_back(s);
    }
    pub fn latest(&self) -> Option<&Sample> {
        self.items.back()
    }
    pub fn all(&self) -> Vec<Sample> {
        self.items.iter().cloned().collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cpu_excludes_idle_iowait_and_guest() {
        assert_eq!(parse_cpu("cpu  10 0 10 70 10 0 0 0 99 99\ncpu0 1 1 1 1"), Some((20, 100)));
        assert_eq!(parse_cpu("garbage"), None);
    }

    #[test]
    fn meminfo_matches_whole_keys() {
        let t = "MemTotal: 4000 kB\nSwapCached: 7 kB\nSwapTotal: 9 kB\n";
        assert_eq!(meminfo(t, "MemTotal"), Some(4000));
        assert_eq!(meminfo(t, "Swap"), None);
    }

    #[test]
    fn psi_reads_some_line() {
        let t = "some avg10=1.25 avg60=0.00 avg300=0.00 total=5\nfull avg10=9.00 total=1";
        assert_eq!(parse_psi(t), Some(1.25));
    }

    #[test]
    fn missing_sources_are_none_not_zero() {
        let s = Sampler::new(Path::new("/nonexistent")).sample();
        assert_eq!((s.cpu_percent, s.mem_total_kb, s.temp_c), (None, None, None));
    }

    #[test]
    fn history_is_bounded() {
        let mut h = History::new(2);
        let mut s = Sampler::new(Path::new("/nonexistent"));
        for t in 0..5 {
            h.push(Sample { time_ms: t, ..s.sample() });
        }
        assert_eq!(h.all().iter().map(|x| x.time_ms).collect::<Vec<_>>(), [3, 4]);
    }
}
