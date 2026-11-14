mod engine;

use engine::sequencer::Snapshot;
use engine::{BootInfo, Engine, EngineStatus, JsonMsg};
use tauri::{AppHandle, Manager, RunEvent, State};

#[tauri::command]
async fn engine_boot(app: AppHandle, engine: State<'_, Engine>) -> Result<BootInfo, String> {
    engine.boot(&app)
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
fn transport_play(engine: State<'_, Engine>, from_bar: f64, snapshot: Snapshot) -> Result<(), String> {
    engine.transport_play(from_bar, snapshot)
}

#[tauri::command]
fn transport_update(engine: State<'_, Engine>, snapshot: Snapshot) -> Result<(), String> {
    engine.transport_update(snapshot)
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
fn engine_quit(engine: State<'_, Engine>) {
    engine.shutdown();
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(Engine::default())
        .invoke_handler(tauri::generate_handler![
            engine_boot, engine_status, engine_send, engine_quit,
            transport_play, transport_update, transport_stop, save_text_file
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            if let RunEvent::Exit = event {
                app.state::<Engine>().shutdown();
            }
        });
}
