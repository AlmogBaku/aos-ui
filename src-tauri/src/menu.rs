//! The macOS menu bar: the default menus plus "Settings…" (Cmd+,), which
//! opens the settings window. That window loads the same bundled page under
//! its own capability (`capabilities/settings.json`) and opens its own
//! connection to the stored deployment: its socket through `socket_open`, its
//! requests through the http grant `shell.rs` adds for this window alone.

use tauri::menu::{Menu, MenuItemBuilder, MenuItemKind, PredefinedMenuItem};
use tauri::{AppHandle, Manager, Runtime, WebviewUrl, WebviewWindowBuilder};

use crate::SETTINGS_WINDOW;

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
    let mut builder = WebviewWindowBuilder::new(app, SETTINGS_WINDOW, WebviewUrl::App("index.html".into()));
    // The same proxy as the workspace window, so both webviews reach the
    // deployment the same way.
    if let Some(proxy) = app
        .state::<crate::shell::Shell>()
        .proxy_url()
        .and_then(|p| tauri::Url::parse(&p).ok())
    {
        builder = builder.proxy_url(proxy);
    }
    let built = builder
        .title("Settings")
        .inner_size(560.0, 540.0)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .build();
    if let Err(error) = built {
        eprintln!("aos-ui shell: settings window: {error}");
    }
}
