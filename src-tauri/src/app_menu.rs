//! Native macOS menu bar. Items with app logic (New, Open, Save, Undo, …) just forward their id to
//! the frontend as a `menu` event; standard editing items (Cut/Copy/Paste) are the system ones.
//! Undo/Redo/Select All are custom on purpose: the system versions would swallow ⌘Z/⌘A before the
//! web view sees them, and PiStudio's undo lives in the frontend.

use std::sync::Mutex;

use tauri::menu::{Menu, MenuItemBuilder, PredefinedMenuItem, Submenu, SubmenuBuilder};
use tauri::{AppHandle, Emitter, Manager, Wry};

pub const EVENT_MENU: &str = "menu";

/// Handle to "File ▸ Open Recent" so its items can be rebuilt.
pub struct RecentMenu(pub Mutex<Submenu<Wry>>);

fn item(app: &AppHandle, id: &str, label: &str, accel: Option<&str>) -> tauri::Result<tauri::menu::MenuItem<Wry>> {
    let mut b = MenuItemBuilder::with_id(id, label);
    if let Some(a) = accel {
        b = b.accelerator(a);
    }
    b.build(app)
}

pub fn build(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let app_menu = SubmenuBuilder::new(app, "PiStudio")
        .about(None)
        .separator()
        .services()
        .separator()
        .hide()
        .hide_others()
        .show_all()
        .separator()
        .item(&item(app, "quit", "Quit PiStudio", Some("CmdOrCtrl+Q"))?)
        .build()?;

    let recent = SubmenuBuilder::with_id(app, "recent", "Open Recent")
        .item(&MenuItemBuilder::with_id("recent-none", "No Recent Songs").enabled(false).build(app)?)
        .build()?;

    let export = SubmenuBuilder::new(app, "Export")
        .item(&item(app, "export-rb", "Song as Sonic Pi Code (.rb)…", Some("Shift+CmdOrCtrl+E"))?)
        .item(&item(app, "export-mid", "Song as MIDI File (.mid)…", None)?)
        .item(&item(app, "export-wav", "Song as Audio File (.wav)…", Some("CmdOrCtrl+B"))?)
        .build()?;

    let file = SubmenuBuilder::new(app, "File")
        .item(&item(app, "new", "New", Some("CmdOrCtrl+N"))?)
        .item(&item(app, "open", "Open…", Some("CmdOrCtrl+O"))?)
        .item(&recent)
        .separator()
        .item(&item(app, "save", "Save", Some("CmdOrCtrl+S"))?)
        .item(&item(app, "save-as", "Save As…", Some("Shift+CmdOrCtrl+S"))?)
        .separator()
        .item(&item(app, "import-audio", "Import Audio File…", None)?)
        .item(&item(app, "import-mid", "Import MIDI File…", None)?)
        .item(&export)
        .separator()
        .item(&item(app, "close", "Close Window", Some("CmdOrCtrl+W"))?)
        .build()?;

    let edit = SubmenuBuilder::new(app, "Edit")
        .item(&item(app, "undo", "Undo", Some("CmdOrCtrl+Z"))?)
        .item(&item(app, "redo", "Redo", Some("Shift+CmdOrCtrl+Z"))?)
        .separator()
        .item(&PredefinedMenuItem::cut(app, None)?)
        .item(&PredefinedMenuItem::copy(app, None)?)
        .item(&PredefinedMenuItem::paste(app, None)?)
        .item(&item(app, "select-all", "Select All", Some("CmdOrCtrl+A"))?)
        .build()?;

    let audio = SubmenuBuilder::new(app, "Audio")
        .item(&item(app, "restart-engine", "Restart Audio Engine", None)?)
        .build()?;

    let window = SubmenuBuilder::new(app, "Window")
        .minimize()
        .item(&PredefinedMenuItem::fullscreen(app, None)?)
        .build()?;

    app.manage(RecentMenu(Mutex::new(recent)));
    Menu::with_items(app, &[&app_menu, &file, &edit, &audio, &window])
}

/// Forward clicks / shortcuts to the frontend.
pub fn on_event(app: &AppHandle, id: &str) {
    let _ = app.emit(EVENT_MENU, id.to_string());
}

/// Rebuild "Open Recent": one item per path (newest first) + "Clear Menu".
pub fn set_recent(app: &AppHandle, paths: &[String]) -> tauri::Result<()> {
    let Some(state) = app.try_state::<RecentMenu>() else { return Ok(()) };
    let menu = state.0.lock().unwrap();
    for old in menu.items()? {
        menu.remove(&old)?;
    }
    if paths.is_empty() {
        menu.append(&MenuItemBuilder::with_id("recent-none", "No Recent Songs").enabled(false).build(app)?)?;
        return Ok(());
    }
    for (i, p) in paths.iter().enumerate() {
        let name = std::path::Path::new(p).file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| p.clone());
        menu.append(&MenuItemBuilder::with_id(format!("recent:{i}"), name).build(app)?)?;
    }
    menu.append(&PredefinedMenuItem::separator(app)?)?;
    menu.append(&MenuItemBuilder::with_id("recent-clear", "Clear Menu").build(app)?)?;
    Ok(())
}
