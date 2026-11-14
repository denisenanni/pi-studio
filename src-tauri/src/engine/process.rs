//! Locating and spawning the scsynth child process.
//!
//! In development we use the scsynth, plugins, synthdefs and samples shipped
//! inside the installed Sonic Pi.app. Override the location with the
//! `SONICX_SONIC_PI_APP` environment variable.

use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::thread;

/// UDP port scsynth listens on. Deliberately not 57110 so we don't clash with
/// a running Sonic Pi / SuperCollider instance.
pub const SCSYNTH_PORT: u16 = 57130;

const DEFAULT_SONIC_PI_APP: &str = "/Applications/Sonic Pi.app";

/// Filesystem locations of everything the engine needs.
#[derive(Debug, Clone, serde::Serialize)]
pub struct EnginePaths {
    pub scsynth: PathBuf,
    pub plugins: PathBuf,
    pub synthdefs: PathBuf,
    pub samples: PathBuf,
}

impl EnginePaths {
    pub fn resolve() -> Result<Self, String> {
        let app = std::env::var("SONICX_SONIC_PI_APP")
            .map(PathBuf::from)
            .unwrap_or_else(|_| PathBuf::from(DEFAULT_SONIC_PI_APP));
        let res = app.join("Contents/Resources");
        let native = res.join("app/server/native");
        let paths = Self {
            scsynth: native.join("scsynth"),
            plugins: native.join("supercollider/Resources/plugins"),
            synthdefs: res.join("etc/synthdefs/compiled"),
            samples: res.join("etc/samples"),
        };
        for (label, p) in [
            ("scsynth", &paths.scsynth),
            ("plugins", &paths.plugins),
            ("synthdefs", &paths.synthdefs),
            ("samples", &paths.samples),
        ] {
            if !p.exists() {
                return Err(format!("{label} not found at {}", p.display()));
            }
        }
        Ok(paths)
    }
}

/// Spawn scsynth. Readiness is confirmed separately via OSC `/status`
/// (stdout can be block-buffered when not attached to a terminal).
/// Every stdout/stderr line is passed to `on_log`.
pub fn spawn_scsynth<F>(paths: &EnginePaths, on_log: F) -> Result<Child, String>
where
    F: Fn(String) + Send + Sync + Clone + 'static,
{
    let mut child = Command::new(&paths.scsynth)
        .args(scsynth_args(&paths.plugins))
        .env("SC_PLUGIN_PATH", &paths.plugins)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("failed to spawn scsynth: {e}"))?;

    if let Some(stdout) = child.stdout.take() {
        let log = on_log.clone();
        thread::spawn(move || {
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                log(line);
            }
        });
    }
    if let Some(stderr) = child.stderr.take() {
        let log = on_log.clone();
        thread::spawn(move || {
            for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                log(format!("[stderr] {line}"));
            }
        });
    }
    Ok(child)
}

fn scsynth_args(plugins: &Path) -> Vec<String> {
    vec![
        "-u".into(), SCSYNTH_PORT.to_string(),
        "-B".into(), "127.0.0.1".into(),
        "-a".into(), "1024".into(),   // audio bus channels
        "-b".into(), "4096".into(),   // buffers
        "-m".into(), "131072".into(), // realtime memory (KB)
        "-D".into(), "0".into(),      // don't auto-load synthdefs dir
        "-R".into(), "0".into(),      // no zeroconf
        "-l".into(), "1".into(),      // max logins
        "-i".into(), "0".into(),      // no inputs (avoids mic permission)
        "-o".into(), "2".into(),      // stereo out
        "-U".into(), plugins.display().to_string(),
    ]
}
