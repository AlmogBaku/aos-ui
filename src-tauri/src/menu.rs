//! The macOS menu bar: the default menus plus "Settings…" (Cmd+,), which
//! opens the settings window. That window loads the same bundled page under
//! its own capability (`capabilities/settings.json`): it can read the shell's
//! status and forget the address, and nothing else.

use tauri::menu::{Menu, MenuItemBuilder, MenuItemKind, PredefinedMenuItem};
use tauri::{AppHandle, Manager, Runtime, WebviewUrl, WebviewWindowBuilder};

/// The settings window's label, as `capabilities/settings.json` names it.
pub(crate) const SETTINGS_WINDOW: &str = "settings";

const SETTINGS_ITEM: &str = "settings";

pub(crate) fn install<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    let menu = Menu::default(app)?;
    let settings = MenuItemBuilder::with_id(SETTINGS_ITEM, "Settings…")
        .accelerator("CmdOrCtrl+,")
        .build(app)?;
    // The first menu is the app's: About, a separator, then Services.
    if let Some(MenuItemKind::Submenu(app_menu)) = menu.items()?.into_iter().next() {
        app_menu.insert_items(&[&settings, &PredefinedMenuItem::separator(app)?], 2)?;
    }
    app.set_menu(menu)?;
    app.on_menu_event(|app, event| {
        if event.id().as_ref() == SETTINGS_ITEM {
            open_settings(app);
        }
    });
    Ok(())
}

fn open_settings<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = app.get_webview_window(SETTINGS_WINDOW) {
        let _ = window.unminimize();
        let _ = window.set_focus();
        return;
    }
    let built = WebviewWindowBuilder::new(app, SETTINGS_WINDOW, WebviewUrl::App("index.html".into()))
        .title("Settings")
        .inner_size(440.0, 290.0)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .build();
    if let Err(error) = built {
        eprintln!("aos-ui shell: settings window: {error}");
    }
}
