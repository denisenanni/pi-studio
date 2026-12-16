//! Locating and spawning the scsynth child process.
//!
//! scsynth, its plugins, the synthdefs and the samples are bundled with the app
//! (`engine/` in the resource dir; fetched by `scripts/fetch-engine.sh` into
//! `src-tauri/resources/engine/`). Dev and release builds use the same files.
//! Override the location with the `PISTUDIO_ENGINE_DIR` environment variable.

use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::thread;

use tauri::{AppHandle, Manager};

/// UDP port scsynth listens on. Deliberately not 57110 so we don't clash with
/// a running Sonic Pi / SuperCollider instance.
pub const SCSYNTH_PORT: u16 = 57130;

/// Filesystem locations of everything the engine needs.
#[derive(Debug, Clone, serde::Serialize)]
pub struct EnginePaths {
    pub scsynth: PathBuf,
    pub plugins: PathBuf,
    pub synthdefs: PathBuf,
    pub samples: PathBuf,
}

impl EnginePaths {
    pub fn resolve(app: &AppHandle) -> Result<Self, String> {
        let root = match std::env::var("PISTUDIO_ENGINE_DIR") {
            Ok(dir) => PathBuf::from(dir),
            Err(_) => app.path().resource_dir().map_err(|e| format!("no resource dir: {e}"))?.join("engine"),
        };
        Self::from_root(&root)
    }

    /// Paths inside an engine folder (`resources/engine` layout); errors if anything is missing.
    pub fn from_root(root: &Path) -> Result<Self, String> {
        let sc = root.join("supercollider/Resources");
        let paths = Self {
            scsynth: sc.join("scsynth"),
            plugins: sc.join("plugins"),
            synthdefs: root.join("synthdefs"),
            samples: root.join("samples"),
        };
        for (label, p) in [
            ("scsynth", &paths.scsynth),
            ("plugins", &paths.plugins),
            ("synthdefs", &paths.synthdefs),
            ("samples", &paths.samples),
        ] {
            if !p.exists() {
                return Err(format!("{label} not found at {} (run `npm run fetch-engine`)", p.display()));
            }
        }
        Ok(paths)
    }
}

/// Spawn scsynth. Readiness is confirmed separately via OSC `/status`
/// (stdout can be block-buffered when not attached to a terminal).
/// Every stdout/stderr line is passed to `on_log`.
pub fn spawn_scsynth<F>(paths: &EnginePaths, port: u16, on_log: F) -> Result<Child, String>
where
    F: Fn(String) + Send + Sync + Clone + 'static,
{
    let mut child = Command::new(&paths.scsynth)
        .args(scsynth_args(&paths.plugins, port))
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

fn scsynth_args(plugins: &Path, port: u16) -> Vec<String> {
    vec![
        "-u".into(), port.to_string(),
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
