mod actions;
mod config;
mod extensions;
mod helper;
mod http;
mod metrics;
mod peer;
mod relay;
mod runner;
mod watchdog;

use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

fn main() {
    if let Err(e) = run() {
        eprintln!("taurusd: {e}");
        std::process::exit(1);
    }
}

fn run() -> Result<(), String> {
    let mut args = std::env::args_os().skip(1).peekable();
    let as_helper = args.next_if(|a| a == "helper").is_some();
    let config_path = args.next().map_or("/etc/taurus/taurus.json".into(), PathBuf::from);
    let cfg = config::Config::load(&config_path)?;
    if as_helper {
        return helper::serve(cfg);
    }
    let simulated = std::env::var_os("TAURUS_SYSROOT").is_some();
    let sysroot = std::env::var_os("TAURUS_SYSROOT").map_or("/".into(), PathBuf::from);

    let registry = extensions::Registry::load(&cfg.extension_dirs, &cfg.disabled_extensions);
    for p in &registry.problems {
        eprintln!("extension skipped: {}: {}", p.path, p.error);
    }
    let mut sampler = metrics::Sampler::new(&sysroot);
    let server = tiny_http::Server::http(&cfg.listen).map_err(|e| format!("{}: {e}", cfg.listen))?;
    eprintln!("taurusd {} on http://{} with {} extension(s)", env!("CARGO_PKG_VERSION"), cfg.listen, registry.extensions.len());

    let interval = Duration::from_millis(cfg.sample_interval_ms);
    let app = Arc::new(http::App {
        history: Mutex::new(metrics::History::new(cfg.history_samples)),
        actions: actions::Actions::load(&cfg.state_dir),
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
    watchdog::start(app.cfg.listen.clone());
    for w in workers {
        let _ = w.join();
    }
    Err("HTTP server stopped".into())
}
