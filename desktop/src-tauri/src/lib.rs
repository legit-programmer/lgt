//! Desktop shell and persistent local backend discovery.
//!
//! Mobile builds are paired clients only: a phone hosts no workspace, so the
//! daemon launcher, the tray and their commands exist on desktop alone.

#[cfg(desktop)]
mod daemon;
#[cfg(desktop)]
mod notify;
#[cfg(desktop)]
mod tray;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();

    // Lgt can be open with its window in the tray. Starting it again then shows
    // that window instead of adding a second tray icon. This plugin has to come
    // first. Development builds can run beside the installed app.
    #[cfg(desktop)]
    let builder = if cfg!(debug_assertions) {
        builder
    } else {
        builder.plugin(tauri_plugin_single_instance::init(|app, _, _| {
            tray::show(app)
        }))
    };

    let builder = builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init());

    #[cfg(desktop)]
    let builder = builder
        .manage(daemon::DaemonState::default())
        .manage(tray::TrayState::default())
        .setup(|app| {
            // Lgt works without a tray; closing its window then quits it.
            if let Err(error) = tray::create(app.handle()) {
                eprintln!("Could not create the tray icon: {error}");
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            daemon::ensure_backend,
            daemon::quit_workspace,
            daemon::quit_client,
            notify::notify,
            tray::close_to_tray,
            tray::show_window,
            tray::update_tray
        ]);

    #[cfg(mobile)]
    let builder = builder
        .plugin(tauri_plugin_barcode_scanner::init())
        .plugin(tauri_plugin_fs::init());

    builder
        .run(tauri::generate_context!())
        .expect("error while running the Lgt shell");
}
