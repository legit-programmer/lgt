//! Desktop notifications that open the conversation they are about.
//!
//! They come from this process, so a click works only while Lgt runs, in its
//! window or in the tray.

use crate::tray;
use serde::Deserialize;
use serde_json::Value;
use tauri::AppHandle;

#[derive(Debug, Deserialize)]
pub struct Notification {
    title: String,
    body: String,
    /// The conversation to open on a click, handed back to the web app as it came.
    target: Value,
}

// Async commands leave the main thread, which showing a notification can block.
#[tauri::command]
pub async fn notify(app: AppHandle, notification: Notification) -> Result<(), String> {
    display(app, notification).map_err(|error| format!("Could not show a notification: {error}"))
}

#[cfg(windows)]
fn display(app: AppHandle, notification: Notification) -> tauri_winrt_notification::Result<()> {
    use tauri_winrt_notification::Toast;
    // Windows shows notifications only for an app it knows. The installers
    // register the identifier with the Start menu shortcut. A build started
    // from its target folder has none, so it borrows PowerShell's.
    let id = if runs_from_target() {
        Toast::POWERSHELL_APP_ID.to_string()
    } else {
        app.config().identifier.clone()
    };
    Toast::new(&id)
        .title(&notification.title)
        .text1(&notification.body)
        .on_activated(move |_| {
            tray::open(&app, notification.target.clone());
            Ok(())
        })
        .show()
}

#[cfg(windows)]
fn runs_from_target() -> bool {
    std::env::current_exe().is_ok_and(|exe| {
        exe.parent().is_some_and(|folder| {
            folder.ends_with("target\\debug") || folder.ends_with("target\\release")
        })
    })
}

#[cfg(not(windows))]
fn display(app: AppHandle, notification: Notification) -> notify_rust::error::Result<()> {
    let handle = notify_rust::Notification::new()
        .appname("Lgt")
        .summary(&notification.title)
        .body(&notification.body)
        .action("default", "Open")
        .show()?;
    // Waits until the notification is clicked or closed.
    std::thread::spawn(move || {
        handle.wait_for_action(|action| {
            if action == "default" {
                tray::open(&app, notification.target);
            }
        });
    });
    Ok(())
}
