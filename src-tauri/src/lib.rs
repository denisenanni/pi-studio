mod app_menu;
mod samples;
mod engine;

use engine::midi::{LiveTarget, MidiDevice};
use engine::rand_table;
use engine::sequencer::Snapshot;
use engine::{BootInfo, Engine, EngineStatus, JsonMsg};
use std::sync::atomic::{AtomicBool, Ordering};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use tauri::{AppHandle, Emitter, Manager, RunEvent, State, WindowEvent};

/// Asked to close/quit and waiting for the frontend to confirm (unsaved-changes prompt).
/// If the frontend doesn't acknowledge quickly (e.g. it failed to load), we quit anyway.
#[derive(Default)]
struct ClosePending(Arc<AtomicBool>);

const EVENT_CLOSE_REQUESTED: &str = "app://close-requested";
const CLOSE_ACK_TIMEOUT: Duration = Duration::from_secs(3);

fn request_close(app: &AppHandle) {
    let pending = app.state::<ClosePending>().0.clone();
    if pending.swap(true, Ordering::SeqCst) {
        return; // already asking
    }
    let _ = app.emit(EVENT_CLOSE_REQUESTED, ());
    let handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(CLOSE_ACK_TIMEOUT);
        if pending.load(Ordering::SeqCst) {
            handle.exit(0); // no answer from the UI
        }
    });
}

#[tauri::command]
async fn engine_boot(app: AppHandle, engine: State<'_, Engine>) -> Result<BootInfo, String> {
    engine.boot(&app)
}

/// Reserve the engine for a restart. Called before the UI stops anything: a `Refused` error means
/// nothing was stopped. Bounces cannot start until `engine_restart` or `engine_restart_cancel`.
#[tauri::command]
fn engine_restart_begin(engine: State<'_, Engine>) -> Result<(), RestartError> {
    engine.begin_restart().map_err(|message| RestartError::Refused { message })
}

/// Give up a reservation made by `engine_restart_begin` (the UI could not finish its part).
#[tauri::command]
fn engine_restart_cancel(engine: State<'_, Engine>) {
    engine.end_restart();
}

/// Why `engine_restart` did not give a new engine. `Refused` means nothing was stopped: the old
/// engine is still running and the UI keeps it. `Failed` means the old one was stopped and the new
/// one did not start.
#[derive(serde::Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum RestartError {
    Refused { message: String },
    Failed { message: String },
}

/// Stop scsynth and boot a fresh one in place (the UI forgets the old nodes and rebuilds the mixer).
#[tauri::command]
async fn engine_restart(app: AppHandle, engine: State<'_, Engine>) -> Result<BootInfo, RestartError> {
    engine.check_reserved().map_err(|message| RestartError::Refused { message })?;
    // The reservation ends with this call, also when the boot panics.
    let booted = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        // A bounce on a dead server can never finish: stop it, free its slot. The UI hears its end
        // once, from here (the bounce itself says nothing more after it is given up).
        if let Some(end) = engine.abandon_bounce() {
            let _ = app.emit(engine::EVENT_BOUNCE, end);
        }
        engine.shutdown();
        engine.boot(&app)
    }));
    engine.end_restart();
    match booted {
        Ok(result) => result.map_err(|message| RestartError::Failed { message }),
        Err(_) => Err(RestartError::Failed { message: "the audio engine crashed while restarting".into() }),
    }
}

#[tauri::command]
async fn engine_status(engine: State<'_, Engine>) -> Result<EngineStatus, String> {
    engine.status()
}

/// Send one or more OSC messages. With `at_unix_ms` they go as a timetagged bundle.
#[tauri::command]
fn engine_send(engine: State<'_, Engine>, msgs: Vec<JsonMsg>, at_unix_ms: Option<f64>) -> Result<(), String> {
    engine.send(msgs, at_unix_ms)
}

#[tauri::command]
fn transport_play(engine: State<'_, Engine>, from_bar: f64, count_in: Option<f64>, snapshot: Snapshot) -> Result<(), String> {
    engine.transport_play(from_bar, count_in.unwrap_or(0.0), snapshot)
}

#[tauri::command]
fn transport_update(engine: State<'_, Engine>, snapshot: Snapshot) -> Result<(), String> {
    engine.transport_update(snapshot)
}

#[tauri::command]
async fn bounce_start(app: AppHandle, engine: State<'_, Engine>, path: String, from_bar: f64, to_bar: f64, snapshot: Snapshot) -> Result<(), String> {
    engine.bounce_start(&app, path, from_bar, to_bar, snapshot)
}

#[tauri::command]
fn bounce_busy(engine: State<'_, Engine>) -> Option<String> {
    engine.bounce_busy()
}

#[tauri::command]
fn bounce_cancel(engine: State<'_, Engine>) -> Result<(), String> {
    engine.bounce_cancel()
}

#[tauri::command]
fn transport_stop(engine: State<'_, Engine>) -> Result<(), String> {
    engine.transport_stop()
}

/// Write a text file the user picked in the Save dialog (the `.rb` export).
#[tauri::command]
fn save_text_file(path: String, contents: String) -> Result<(), String> {
    std::fs::write(&path, contents).map_err(|e| format!("could not write {path}: {e}"))
}

#[tauri::command]
fn midi_devices(engine: State<'_, Engine>) -> Vec<MidiDevice> {
    engine.midi_devices()
}

/// Listen to one MIDI input (`id`) or all of them (`null`).
#[tauri::command]
fn midi_select(engine: State<'_, Engine>, id: Option<String>) {
    engine.midi_select(id);
}

/// What the MIDI keyboard plays: the tracks it sounds (one synth each). An empty list is silent.
#[tauri::command]
fn midi_set_target(engine: State<'_, Engine>, targets: Vec<LiveTarget>) {
    engine.midi_set_target(targets);
}

/// Note on/off from the on-screen keyboard or musical typing (velocity 0 = off).
#[tauri::command]
fn midi_play(engine: State<'_, Engine>, note: u8, velocity: u8) {
    let note = note.min(127);
    let bytes = if velocity > 0 { [0x90, note, velocity.min(127)] } else { [0x80, note, 0] };
    engine.midi_inject(&bytes, "PiStudio Keyboard");
}

#[tauri::command]
fn read_text_file(path: String) -> Result<String, String> {
    std::fs::read_to_string(&path).map_err(|e| format!("could not read {path}: {e}"))
}

#[tauri::command]
fn save_binary_file(path: String, bytes: Vec<u8>) -> Result<(), String> {
    std::fs::write(&path, bytes).map_err(|e| format!("could not write {path}: {e}"))
}

/// Loads a library sample into the engine (once per engine) and returns its buffer and facts. Waits on
/// the engine, so it runs on a worker thread, not the main thread.
#[tauri::command]
async fn sample_load(app: AppHandle, id: String) -> Result<engine::user_samples::LoadedSample, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let library = app.state::<samples::Library>();
        let path = library
            .path_of(&id)
            .ok_or_else(|| format!("{id} is not in the sample library, or its file is missing"))?;
        app.state::<Engine>().load_user_sample(&id, &path.to_string_lossy())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Where the library keeps an imported sample's file, for the waveform. An error when it is not there.
#[tauri::command]
fn sample_path(app: AppHandle, id: String) -> Result<String, String> {
    app.state::<samples::Library>().path_text(&id)
}

/// The imported samples, in the order the library lists them.
#[tauri::command]
fn sample_list(library: State<'_, samples::Library>) -> Result<Vec<samples::Entry>, String> {
    library.entries()
}

/// Imports a file into the library (File ▸ Import Audio File…). It is read, so it runs off the main thread.
#[tauri::command]
async fn sample_import(app: AppHandle, path: String) -> Result<samples::ImportReport, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let library = app.state::<samples::Library>();
        library.import(std::path::Path::new(&path)).map(samples::ImportReport::from)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn sample_rename(library: State<'_, samples::Library>, id: String, name: String) -> Result<(), String> {
    library.rename(&id, &name)
}

/// Deletes an imported sample: its buffer is freed in the engine, then its folder goes to the Trash.
/// The caller stops the songs' playing hits first.
#[tauri::command]
fn sample_delete(app: AppHandle, id: String) -> Result<String, String> {
    // The folder goes to the Trash first; only then is the buffer freed. A failed free keeps the buffer in the
    // engine's cache, where a later free frees it, so it is not reported as a failed delete.
    let engine = app.state::<Engine>();
    app.state::<samples::Library>().delete(&id, || {
        let _ = engine.free_user_sample(&id);
    })
}

/// Frees every user sample in the engine (the caller stops their playing hits first).
#[tauri::command]
fn sample_free_all(engine: State<'_, Engine>) -> Result<(), String> {
    engine.free_user_samples()
}

/// The file's bytes as a raw response: the webview gets an ArrayBuffer. (A `Vec<u8>` return goes
/// through JSON as an array of numbers: about 4 bytes of text per byte, and slow for long samples.)
#[tauri::command]
fn read_binary_file(path: String) -> Result<tauri::ipc::Response, String> {
    let bytes = std::fs::read(&path).map_err(|e| format!("could not read {path}: {e}"))?;
    Ok(tauri::ipc::Response::new(bytes))
}

/// Where autosave and the sample library live. A release build uses the app's own folder (the owner's songs and
/// samples). A debug build (a dev run, the tests) uses a separate folder, so it never writes to the real one.
/// `PISTUDIO_DATA_DIR` overrides both.
pub fn resolve_data_dir(override_dir: Option<PathBuf>, debug: bool, app_data: &std::path::Path, dev_data: &std::path::Path) -> PathBuf {
    match override_dir {
        Some(dir) => dir,
        None if debug => dev_data.to_path_buf(),
        None => app_data.to_path_buf(),
    }
}

/// The override from `PISTUDIO_DATA_DIR`. An empty value is no override (it would mean the current folder).
fn data_dir_override(value: Option<std::ffi::OsString>) -> Option<PathBuf> {
    value.filter(|v| !v.is_empty()).map(PathBuf::from)
}

fn data_dir(app: &AppHandle) -> tauri::Result<PathBuf> {
    let app_data = app.path().app_data_dir()?;
    let dev_data = app.path().data_dir()?.join("PiStudio Dev");
    Ok(resolve_data_dir(data_dir_override(std::env::var_os("PISTUDIO_DATA_DIR")), cfg!(debug_assertions), &app_data, &dev_data))
}

fn autosave_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = data_dir(app).map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join("autosave.pistudio"))
}

/// Crash-recovery copy of the current song (written periodically while there are unsaved edits).
#[tauri::command]
fn autosave_write(app: AppHandle, contents: String) -> Result<(), String> {
    std::fs::write(autosave_path(&app)?, contents).map_err(|e| e.to_string())
}

#[tauri::command]
fn autosave_read(app: AppHandle) -> Option<String> {
    std::fs::read_to_string(autosave_path(&app).ok()?).ok()
}

#[tauri::command]
fn autosave_clear(app: AppHandle) {
    if let Ok(p) = autosave_path(&app) {
        let _ = std::fs::remove_file(p);
    }
}

#[tauri::command]
fn set_recent_menu(app: AppHandle, paths: Vec<String>) -> Result<(), String> {
    app_menu::set_recent(&app, &paths).map_err(|e| e.to_string())
}

/// The UI got the close request and is handling it (prompting).
#[tauri::command]
fn close_ack(pending: State<'_, ClosePending>) {
    pending.0.store(false, Ordering::SeqCst);
}

/// The UI decided to quit (after saving / "Don't Save").
#[tauri::command]
fn app_exit(app: AppHandle) {
    app.exit(0);
}

#[tauri::command]
fn engine_quit(engine: State<'_, Engine>) {
    engine.shutdown();
}

/// Files macOS handed us (Finder double-click / "Open With") that the UI has not taken yet.
#[derive(Default)]
struct PendingOpens(std::sync::Mutex<Vec<String>>);

/// Sonic Pi's random table: the cached copy in a dev build, the installed Sonic Pi's in a release build
/// (read-only; see engine/rand_table.rs).
#[tauri::command]
async fn random_table() -> Result<Vec<f64>, String> {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let home = std::env::var_os("HOME").map(PathBuf::from);
    tauri::async_runtime::spawn_blocking(move || rand_table::load_for_build(&dir, home.as_deref()))
        .await
        .map_err(|e| e.to_string())?
}

/// The local path of a file:// URL (for files opened from Finder), or None for anything else.
pub fn path_from_file_url(url: &tauri::Url) -> Option<String> {
    if url.scheme() != "file" {
        return None;
    }
    url.to_file_path().ok()?.to_str().map(str::to_owned)
}

/// The UI takes (and clears) the files it has been asked to open.
#[tauri::command]
fn take_pending_opens(pending: State<'_, PendingOpens>) -> Vec<String> {
    std::mem::take(&mut *pending.0.lock().unwrap())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(Engine::default())
        .manage(ClosePending::default())
        .manage(PendingOpens::default())
        .setup(|app| {
            let library = data_dir(app.handle())?.join("samples");
            app.manage(samples::Library::new(library));
            let menu = app_menu::build(app.handle())?;
            app.set_menu(menu)?;
            app.on_menu_event(|app, event| app_menu::on_event(app, event.id().as_ref()));
            Ok(())
        })
        .on_window_event(|window, event| {
            // Closing the window = quitting; let the UI ask about unsaved changes first.
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                request_close(window.app_handle());
            }
        })
        .invoke_handler(tauri::generate_handler![
            sample_load, sample_path, sample_free_all, sample_list, sample_import, sample_rename, sample_delete, engine_boot, engine_restart, engine_restart_begin, engine_restart_cancel, engine_status, engine_send, engine_quit,
            transport_play, transport_update, transport_stop, bounce_start, bounce_busy, bounce_cancel, save_text_file,
            midi_devices, midi_select, midi_set_target, midi_play, random_table,
            read_text_file, save_binary_file, read_binary_file,
            autosave_write, autosave_read, autosave_clear, set_recent_menu, close_ack, app_exit, take_pending_opens
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| match event {
            // ⌘Q from the Dock / system (not our own exit): ask the UI first.
            RunEvent::ExitRequested { api, code: None, .. } => {
                api.prevent_exit();
                request_close(app);
            }
            RunEvent::Exit => app.state::<Engine>().shutdown(),
            // Finder double-click / "Open With": queue the files, then tell the UI to take them.
            #[cfg(target_os = "macos")]
            RunEvent::Opened { urls } => {
                let paths: Vec<String> = urls.iter().filter_map(path_from_file_url).collect();
                if !paths.is_empty() {
                    app.state::<PendingOpens>().0.lock().unwrap().extend(paths);
                    let _ = app.emit("app://open-files", ());
                }
            }
            _ => {}
        });
}

#[cfg(test)]
mod data_dir_tests {
    use super::*;
    use std::path::Path;

    const APP_DATA: &str = "/Users/me/Library/Application Support/dev.pistudio.app";
    const DATA_ROOT: &str = "/Users/me/Library/Application Support";

    fn dev() -> PathBuf { Path::new(DATA_ROOT).join("PiStudio Dev") }

    #[test]
    fn a_release_build_uses_the_apps_own_folder() {
        let got = resolve_data_dir(None, false, Path::new(APP_DATA), &dev());
        assert_eq!(got, Path::new(APP_DATA));
    }

    #[test]
    fn a_debug_build_uses_its_own_folder_and_never_the_apps_folder() {
        let got = resolve_data_dir(None, true, Path::new(APP_DATA), &dev());
        assert_eq!(got, dev());
        assert_ne!(got, Path::new(APP_DATA));
        assert!(!got.starts_with(APP_DATA));
    }

    #[test]
    fn an_empty_override_is_no_override() {
        assert_eq!(data_dir_override(Some(std::ffi::OsString::new())), None);
        assert_eq!(data_dir_override(None), None);
        assert_eq!(data_dir_override(Some("/tmp/x".into())), Some(PathBuf::from("/tmp/x")));
    }

    #[test]
    fn an_explicit_override_wins_in_both_builds() {
        let over = PathBuf::from("/tmp/pistudio-test-data");
        assert_eq!(resolve_data_dir(Some(over.clone()), true, Path::new(APP_DATA), &dev()), over);
        assert_eq!(resolve_data_dir(Some(over.clone()), false, Path::new(APP_DATA), &dev()), over);
    }
}

#[cfg(test)]
mod open_file_tests {
    use super::*;

    #[test]
    fn a_file_url_becomes_its_path_with_spaces_decoded() {
        let url = tauri::Url::parse("file:///Users/me/My%20Song.pistudio").unwrap();
        assert_eq!(path_from_file_url(&url).as_deref(), Some("/Users/me/My Song.pistudio"));
    }

    #[test]
    fn other_urls_are_not_files() {
        let url = tauri::Url::parse("https://example.com/Song.pistudio").unwrap();
        assert_eq!(path_from_file_url(&url), None);
    }
}

#[cfg(test)]
mod read_binary_tests {
    use super::*;
    use tauri::ipc::{IpcResponse, InvokeResponseBody};

    fn temp_file(name: &str, content: &[u8]) -> PathBuf {
        let p = std::env::temp_dir().join(format!("pistudio-read-{}-{name}", std::process::id()));
        std::fs::write(&p, content).unwrap();
        p
    }

    #[test]
    fn a_read_returns_the_file_bytes_as_a_raw_body() {
        let content: Vec<u8> = (0..=255u8).cycle().take(70_000).collect();
        let path = temp_file("raw.bin", &content);
        let resp = read_binary_file(path.display().to_string()).unwrap();
        match resp.body().unwrap() {
            InvokeResponseBody::Raw(bytes) => assert_eq!(bytes, content),
            _ => panic!("expected raw bytes, not JSON"),
        }
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn a_missing_file_is_an_error_that_names_it() {
        let err = read_binary_file("/nonexistent/pistudio/missing.flac".into()).err().unwrap();
        assert!(err.contains("missing.flac"), "{err}");
    }
}
