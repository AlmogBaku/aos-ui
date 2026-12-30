//! The macOS menu bar: the default menus plus "Settings…" (Cmd+,), which
//! opens the settings window. That window loads the same bundled page under
//! its own capability (`capabilities/settings.json`) and opens its own
//! connection to the stored deployment: its socket through `socket_open`, its
//! requests through the http grant `shell.rs` adds for this window alone.
//!
//! The workspace window opens it too, at one tab (`settings_open`, "Manage
//! agents" opens the Agents tab), and the settings window closes itself
//! (`settings_close`, on Esc).

use serde::{Deserialize, Serialize};
use tauri::menu::{Menu, MenuItemBuilder, MenuItemKind, PredefinedMenuItem};
use tauri::{
    AppHandle, Emitter, Manager, Runtime, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
};

use crate::SETTINGS_WINDOW;

const SETTINGS_ITEM: &str = "settings";

/// The event that moves an open settings window to a tab
/// (`src/host/settings-tab.ts`).
const SETTINGS_TAB_EVENT: &str = "aos-settings-tab";

/// A settings window tab, as the page names it (`src/app/settings-window.tsx`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum SettingsTab {
    General,
    Server,
    Agents,
    Computer,
    Notifications,
}

impl SettingsTab {
    fn name(self) -> &'static str {
        match self {
            Self::General => "general",
            Self::Server => "server",
            Self::Agents => "agents",
            Self::Computer => "computer",
            Self::Notifications => "notifications",
        }
    }
}

/// The page a new settings window loads: the bundled page, at `tab` when
/// one is asked for (`?tab=agents`).
fn settings_page(tab: Option<SettingsTab>) -> WebviewUrl {
    WebviewUrl::App(match tab {
        Some(tab) => format!("index.html?tab={}", tab.name()).into(),
        None => "index.html".into(),
    })
}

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
            open_settings(app, None);
        }
    });
    Ok(())
}

/// `settings_open({ tab })`, from the workspace window: opens the settings
/// window at `tab`, or brings the open one forward and moves it there.
#[tauri::command]
pub fn settings_open<R: Runtime>(app: AppHandle<R>, tab: SettingsTab) {
    open_settings(&app, Some(tab));
}

/// `settings_close()`, from the settings window: closes it. Any other window
/// asking is refused, though only the settings window's capability grants it.
#[tauri::command]
pub fn settings_close<R: Runtime>(window: WebviewWindow<R>) -> Result<(), String> {
    if window.label() != SETTINGS_WINDOW {
        return Err("only the settings window closes itself".into());
    }
    window.close().map_err(|error| error.to_string())
}

fn open_settings<R: Runtime>(app: &AppHandle<R>, tab: Option<SettingsTab>) {
    if let Some(window) = app.get_webview_window(SETTINGS_WINDOW) {
        if let Some(tab) = tab {
            let _ = app.emit_to(SETTINGS_WINDOW, SETTINGS_TAB_EVENT, tab);
        }
        let _ = window.unminimize();
        let _ = window.set_focus();
        return;
    }
    let mut builder = WebviewWindowBuilder::new(app, SETTINGS_WINDOW, settings_page(tab));
    // The same proxy as the workspace window, so both webviews reach the
    // deployment the same way.
    if let Some(proxy) = app
        .state::<crate::shell::Shell>()
        .proxy_url()
        .and_then(|p| tauri::Url::parse(&p).ok())
    {
        builder = builder.proxy_url(proxy);
    }
    // Resizable from its opening size down to one where the toolbar and
    // every row still fit; the Agent list scrolls inside.
    let built = builder
        .title("Settings")
        // The page draws up to the top edge, so the title and the tabs are
        // one surface with the window (`src/host/window-chrome.ts` drags it).
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true)
        .inner_size(640.0, 540.0)
        .min_inner_size(460.0, 400.0)
        .resizable(true)
        .maximizable(false)
        .minimizable(false)
        .build();
    if let Err(error) = built {
        eprintln!("aos-ui shell: settings window: {error}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_tab_opens_the_page_at_that_tab() {
        let WebviewUrl::App(path) = settings_page(Some(SettingsTab::Agents)) else {
            panic!("an app page");
        };
        assert_eq!(path.to_str(), Some("index.html?tab=agents"));
        let WebviewUrl::App(path) = settings_page(None) else {
            panic!("an app page");
        };
        assert_eq!(path.to_str(), Some("index.html"));
    }

    #[test]
    fn only_the_page_s_tabs_are_accepted() {
        let tab: SettingsTab = serde_json::from_str("\"agents\"").unwrap();
        assert_eq!(tab, SettingsTab::Agents);
        assert!(serde_json::from_str::<SettingsTab>("\"../../evil\"").is_err());
    }
}
