//! The tray icon. Closing the window leaves Lgt here, so the person still
//! hears when an agent needs them.
//!
//! The web app owns what the tray says: it sends the waiting questions and the
//! number of working agents (`update_tray`) whenever the server's agent
//! statuses change, and answers the two events below.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::sync::Mutex;
use tauri::{
    AppHandle, Emitter, Manager, Wry,
    image::Image,
    menu::{Menu, MenuBuilder, MenuItemBuilder},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
};

const TRAY: &str = "main";
/// Open the conversation in the payload, after the window is shown.
const OPEN_EVENT: &str = "tray-open";
/// Quit was chosen. The web app asks first while agents are working.
const QUIT_EVENT: &str = "tray-quit";
/// More questions than this are only counted, so the menu stays short.
const LISTED: usize = 5;

/// A question that waits for the person.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Waiting {
    label: String,
    /// The conversation to open, handed back to the web app as it came.
    target: Value,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
pub struct TrayStatus {
    waiting: Vec<Waiting>,
    working: usize,
}

#[derive(Default)]
pub struct TrayState(Mutex<TrayStatus>);

pub fn create(app: &AppHandle) -> tauri::Result<()> {
    let status = TrayStatus::default();
    TrayIconBuilder::with_id(TRAY)
        .icon(icon(false))
        .tooltip(tooltip(&status))
        .menu(&menu(app, &status)?)
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show(tray.app_handle());
            }
        })
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => show(app),
            "quit" => {
                let _ = app.emit(QUIT_EVENT, ());
            }
            id => {
                if let Some(target) = target(app, id) {
                    open(app, target);
                }
            }
        })
        .build(app)?;
    Ok(())
}

/// Bring the window back from the tray, the taskbar or behind other windows.
pub fn show(app: &AppHandle) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    #[cfg(windows)]
    let _ = AsRef::<tauri::Webview>::as_ref(&window).show();
    let _ = window.show();
    let _ = window.unminimize();
    let _ = window.set_focus();
}

pub fn open(app: &AppHandle, target: Value) {
    show(app);
    let _ = app.emit(OPEN_EVENT, target);
}

#[tauri::command]
pub fn show_window(app: AppHandle) {
    show(&app);
}

/// Hide the window and stay in the tray. Without a tray (some Linux desktops)
/// nothing could bring the window back, so the client quits instead; the
/// workspace daemon keeps running either way.
#[tauri::command]
pub fn close_to_tray(app: AppHandle) {
    let window = app
        .get_webview_window("main")
        .filter(|window| app.tray_by_id(TRAY).is_some() && window.hide().is_ok());
    match window {
        // WebView2 doesn't notice that its window is hidden. Told so, it stops
        // drawing, and the page knows that nobody is looking at it.
        #[cfg(windows)]
        Some(window) => {
            let _ = AsRef::<tauri::Webview>::as_ref(&window).hide();
        }
        #[cfg(not(windows))]
        Some(_) => {}
        None => app.exit(0),
    }
}

#[tauri::command]
pub fn update_tray(app: AppHandle, status: TrayStatus) -> Result<(), String> {
    let Some(tray) = app.tray_by_id(TRAY) else {
        return Ok(());
    };
    let state = app.state::<TrayState>();
    let before = {
        let mut shown = state.0.lock().map_err(|_| "Tray state is unavailable")?;
        std::mem::replace(&mut *shown, status.clone())
    };
    if before == status {
        return Ok(());
    }
    let update = || -> tauri::Result<()> {
        let waits = !status.waiting.is_empty();
        if waits == before.waiting.is_empty() {
            tray.set_icon(Some(icon(waits)))?;
        }
        tray.set_tooltip(Some(tooltip(&status)))?;
        tray.set_menu(Some(menu(&app, &status)?))
    };
    update().map_err(|error| format!("Could not update the tray icon: {error}"))
}

fn target(app: &AppHandle, id: &str) -> Option<Value> {
    let index: usize = id.strip_prefix("waiting-")?.parse().ok()?;
    let status = app.state::<TrayState>();
    let status = status.0.lock().ok()?;
    Some(status.waiting.get(index)?.target.clone())
}

fn menu(app: &AppHandle, status: &TrayStatus) -> tauri::Result<Menu<Wry>> {
    let mut menu = MenuBuilder::new(app);
    for (index, item) in status.waiting.iter().take(LISTED).enumerate() {
        // "&" marks a keyboard shortcut in native menus; doubled, it is shown.
        menu = menu.text(format!("waiting-{index}"), item.label.replace('&', "&&"));
    }
    if status.waiting.len() > LISTED {
        let more = format!("{} more", status.waiting.len() - LISTED);
        menu = menu.item(&MenuItemBuilder::new(more).enabled(false).build(app)?);
    }
    if !status.waiting.is_empty() {
        menu = menu.separator();
    }
    menu.text("open", "Open Lgt")
        .text("quit", "Quit Lgt")
        .build()
}

/// "Lgt: 1 needs you, 2 working". Windows cuts a tooltip at 127 characters.
fn tooltip(status: &TrayStatus) -> String {
    let mut parts = Vec::new();
    match status.waiting.len() {
        0 => {}
        1 => parts.push("1 needs you".to_string()),
        count => parts.push(format!("{count} need you")),
    }
    if status.working > 0 {
        parts.push(format!("{} working", status.working));
    }
    if parts.is_empty() {
        "Lgt".to_string()
    } else {
        format!("Lgt: {}", parts.join(", "))
    }
}

/// The app's mark, with an amber dot while an agent waits for the person.
fn icon(waiting: bool) -> Image<'static> {
    let base = tauri::include_image!("icons/32x32.png");
    if !waiting {
        return base;
    }
    /// `--accent` in styles/tokens.css.
    const ACCENT: [u8; 3] = [0xf5, 0xa6, 0x23];
    let (width, height) = (base.width(), base.height());
    let mut pixels = base.rgba().to_vec();
    let size = width as f32;
    let radius = size * 0.24;
    // The top right corner is the empty part of the "L".
    let center = (size - radius, radius);
    // Share of a pixel inside a circle, for smooth edges.
    let inside = |distance: f32, radius: f32| (radius - distance + 0.5).clamp(0.0, 1.0);
    for (index, pixel) in pixels.chunks_exact_mut(4).enumerate() {
        let x = (index as u32 % width) as f32 + 0.5;
        let y = (index as u32 / width) as f32 + 0.5;
        let distance = (x - center.0).hypot(y - center.1);
        // A clear ring sets the dot apart from the mark on any taskbar colour.
        let mark = f32::from(pixel[3]) * (1.0 - inside(distance, radius + size * 0.06));
        let dot = 255.0 * inside(distance, radius);
        let alpha = mark + dot;
        if alpha > 0.0 {
            for (channel, accent) in pixel.iter_mut().zip(ACCENT) {
                *channel = ((f32::from(*channel) * mark + f32::from(accent) * dot) / alpha) as u8;
            }
        }
        pixel[3] = alpha.min(255.0) as u8;
    }
    Image::new_owned(pixels, width, height)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn status(waiting: usize, working: usize) -> TrayStatus {
        let item = Waiting {
            label: "scout needs you".into(),
            target: serde_json::json!({}),
        };
        TrayStatus {
            waiting: vec![item; waiting],
            working,
        }
    }

    #[test]
    fn tooltip_says_who_waits_before_who_works() {
        assert_eq!(tooltip(&status(0, 0)), "Lgt");
        assert_eq!(tooltip(&status(0, 2)), "Lgt: 2 working");
        assert_eq!(tooltip(&status(1, 0)), "Lgt: 1 needs you");
        assert_eq!(tooltip(&status(3, 1)), "Lgt: 3 need you, 1 working");
    }

    #[test]
    fn the_dot_is_drawn_only_while_an_agent_waits() {
        let (plain, dotted) = (icon(false), icon(true));
        let pixel = |image: &Image<'_>, x: u32, y: u32| {
            let at = ((y * image.width() + x) * 4) as usize;
            image.rgba()[at..at + 4].to_vec()
        };
        assert_eq!(
            (dotted.width(), dotted.height()),
            (plain.width(), plain.height())
        );
        assert_eq!(pixel(&dotted, 25, 6), [0xf5, 0xa6, 0x23, 0xff]);
        assert_ne!(pixel(&plain, 25, 6), pixel(&dotted, 25, 6));
        assert_eq!(pixel(&plain, 11, 22), pixel(&dotted, 11, 22));
    }
}
