mod config;
mod extensions;
mod http;
mod metrics;
mod relay;
mod runner;

use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

fn main() {
    if let Err(e) = run() {
        eprintln!("aiosd: {e}");
        std::process::exit(1);
    }
}

fn run() -> Result<(), String> {
    let config_path = std::env::args_os().nth(1).map_or("/etc/aios/aios.json".into(), PathBuf::from);
    let cfg = config::Config::load(&config_path)?;
    let simulated = std::env::var_os("AIOS_SYSROOT").is_some();
    let sysroot = std::env::var_os("AIOS_SYSROOT").map_or("/".into(), PathBuf::from);

    let registry = extensions::Registry::load(&cfg.extension_dirs, &cfg.disabled_extensions);
    for p in &registry.problems {
        eprintln!("extension skipped: {}: {}", p.path, p.error);
    }
    let mut sampler = metrics::Sampler::new(&sysroot);
    let server = tiny_http::Server::http(&cfg.listen).map_err(|e| format!("{}: {e}", cfg.listen))?;
    eprintln!("aiosd {} on http://{} with {} extension(s)", env!("CARGO_PKG_VERSION"), cfg.listen, registry.extensions.len());

    let interval = Duration::from_millis(cfg.sample_interval_ms);
    let app = Arc::new(http::App {
        history: Mutex::new(metrics::History::new(cfg.history_samples)),
        device: sampler.model(),
        kernel: sampler.kernel(),
        cfg, sysroot, registry, simulated,
    });
    let sampled = app.clone();
    std::thread::spawn(move || loop {
        let s = sampler.sample();
        sampled.history.lock().unwrap_or_else(|e| e.into_inner()).push(s);
        std::thread::sleep(interval);
    });

    let server = Arc::new(server);
    let workers: Vec<_> = (0..8)
        .map(|_| {
            let (server, app) = (server.clone(), app.clone());
            std::thread::spawn(move || {
                while let Ok(req) = server.recv() {
                    let r = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| http::serve(&app, req)));
                    if r.is_err() {
                        eprintln!("request handler panicked; continuing");
                    }
                }
            })
        })
        .collect();
    for w in workers {
        let _ = w.join();
    }
    Err("HTTP server stopped".into())
}
