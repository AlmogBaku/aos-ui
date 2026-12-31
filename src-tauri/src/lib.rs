//! aos-ui native shell (ALM-109): the bundled UI in one window, plus the
//! commands of `src/host/shell-contract.ts`.
//!
//! The shell owns the deployment address. The page has no static http scope:
//! `connect` grants the http plugin exactly the validated origin at run time.
//! The page never gets the websocket plugin; `socket_open` is its only way to a
//! socket and dials only the stored host and port. The page gets no fs,
//! dialog, shell or process permission, and of the notifications plugin only
//! the permission, the APNs device token and taps (`capabilities/main.json`).
//! On macOS the app updates itself, by default automatically, through
//! `update_check`, `update_install` and `update_set_automatic` (`update.rs`),
//! and lets an agent use this Mac when the operator allows it
//! (`mac_access.rs`), which a paired iPhone can do too (`approvals.rs`).
//!
//! The app reaches the deployment one of three ways (`connect::Mode`): the
//! built-in Tailscale node (`tailscale.rs`), through the shell's local HTTP
//! CONNECT proxy (`connect_proxy.rs`); the device's own Tailscale
//! connection; or a plain address. The workspace window is created here, not
//! from the config, so it can be given the proxy.

mod activity;
mod address;
#[cfg(any(test, target_os = "ios"))]
mod approvals;
mod connect;
mod connect_proxy;
#[cfg(target_os = "macos")]
mod full_screen;
#[cfg(target_os = "ios")]
mod ios;
#[cfg(target_os = "ios")]
mod ios_key;
#[cfg(target_os = "macos")]
mod mac_access;
#[cfg(target_os = "macos")]
mod mac_access_app;
#[cfg(target_os = "macos")]
mod mac_agents;
#[cfg(target_os = "macos")]
mod mac_guide;
#[cfg(target_os = "macos")]
mod mac_helper;
#[cfg(target_os = "macos")]
mod mac_phones;
#[cfg(desktop)]
mod menu;
mod save;
mod shell;
mod socket;
mod tailscale;
#[cfg(any(test, target_os = "ios"))]
mod tilt;
#[cfg(target_os = "macos")]
mod update;

/// The workspace window. The settings window (`menu.rs`) has its own
/// capability and none of this one's.
pub(crate) const MAIN_WINDOW: &str = "main";

/// The settings window's label (macOS), as `capabilities/settings.json` names
/// it; the shell grants it the stored origin beside the workspace window.
#[cfg_attr(not(desktop), allow(dead_code))]
pub(crate) const SETTINGS_WINDOW: &str = "settings";

/// `mac-helper …`, which the app runs itself (`mac_helper.rs`).
#[cfg(target_os = "macos")]
pub fn mac_helper(words: &[String]) -> i32 {
    mac_helper::run(&context().config().identifier, words)
}

fn context() -> tauri::Context {
    tauri::generate_context!()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // reqwest (rustls) and tokio-tungstenite both need a process-wide rustls
    // provider; ring is the one the websocket plugin installs.
    let _ = rustls::crypto::ring::default_provider().install_default();

    let builder = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let builder = builder
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(update::Updates::default())
        .manage(mac_access_app::MacAccessApp::default());
    #[cfg(target_os = "ios")]
    let builder = builder.manage(approvals::Approvals::default());

    builder
        .manage(shell::Shell::default())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_haptics::init())
        // For the shell's own save dialog and write; no page permission.
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        // The OS permission, the APNs device token and taps on notifications;
        // the page gets only those commands (`capabilities/main.json`).
        .plugin(tauri_plugin_notifications::init())
        // Debug builds only: one line per page load, scheme and host only
        // (the app page is tauri://localhost), so a build can be checked
        // without the Web Inspector.
        .on_window_event(|_window, _event| {
            use tauri::Manager;
            let activity = &_window.state::<shell::Shell>().activity;
            match _event {
                tauri::WindowEvent::Focused(focused) => activity.focus(_window.label(), *focused),
                tauri::WindowEvent::Destroyed => activity.closed(_window.label()),
                // `applicationWillEnterForeground` (or the scene's) on iOS,
                // only after the app was in the background.
                #[cfg(mobile)]
                tauri::WindowEvent::Resumed if _window.label() == MAIN_WINDOW => {
                    shell::rebind_proxies(_window.app_handle())
                }
                _ => {}
            }
            #[cfg(target_os = "macos")]
            if _window.label() == MAIN_WINDOW && matches!(_event, tauri::WindowEvent::Resized(_)) {
                full_screen::sync(_window);
            }
        })
        .on_page_load(|_webview, payload| {
            #[cfg(target_os = "macos")]
            if _webview.label() == MAIN_WINDOW
                && matches!(payload.event(), tauri::webview::PageLoadEvent::Finished)
            {
                full_screen::sync(_webview);
            }
            if cfg!(debug_assertions) {
                let url = payload.url();
                eprintln!(
                    "aos-ui shell: page load {:?} {}://{}",
                    payload.event(),
                    url.scheme(),
                    url.host_str().unwrap_or_default()
                );
            }
        })
        .setup(|app| {
            // Before the launch can start the node, which is named from it.
            #[cfg(target_os = "ios")]
            ios::remember_device_name();
            let proxy_url = shell::restore_at_launch(app.handle());
            create_main_window(app.handle(), proxy_url.as_deref())?;
            #[cfg(desktop)]
            menu::install(app.handle())?;
            #[cfg(target_os = "macos")]
            {
                update::start(app.handle());
                mac_access_app::start(app.handle());
            }
            #[cfg(all(target_os = "ios", feature = "system-glass"))]
            ios::use_system_glass(app.handle());
            #[cfg(target_os = "ios")]
            ios::pin_page_scroll(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            shell::shell_status,
            shell::connect,
            shell::forget_address,
            socket::socket_open,
            socket::socket_send,
            socket::socket_close,
            save::save_file,
            #[cfg(target_os = "macos")]
            update::update_check,
            #[cfg(target_os = "macos")]
            update::update_install,
            #[cfg(target_os = "macos")]
            update::update_set_automatic,
            #[cfg(target_os = "macos")]
            mac_access_app::mac_access_status,
            #[cfg(target_os = "macos")]
            mac_access_app::mac_access_set,
            #[cfg(target_os = "macos")]
            mac_access_app::mac_access_set_hours,
            #[cfg(target_os = "macos")]
            mac_access_app::mac_access_permit,
            #[cfg(target_os = "macos")]
            mac_access_app::mac_access_invite,
            #[cfg(target_os = "macos")]
            mac_access_app::mac_access_disconnect,
            #[cfg(target_os = "macos")]
            mac_access_app::mac_access_pair,
            #[cfg(target_os = "macos")]
            mac_access_app::mac_access_unpair,
            #[cfg(target_os = "ios")]
            approvals::approvals_macs,
            #[cfg(target_os = "ios")]
            approvals::approvals_pair,
            #[cfg(target_os = "ios")]
            approvals::approvals_remove,
            #[cfg(target_os = "ios")]
            approvals::approvals_questions,
            #[cfg(target_os = "ios")]
            approvals::approvals_answer,
            #[cfg(target_os = "ios")]
            tilt::tilt_start,
            #[cfg(target_os = "ios")]
            tilt::tilt_stop,
            shell::tailscale_start,
            shell::tailscale_status,
            shell::tailscale_device_servers,
            shell::tailscale_sign_out,
            shell::tailscale_sign_in_open,
            shell::tailscale_sign_in_close,
            shell::tailscale_node_name,
            shell::tailscale_set_node_name,
            #[cfg(desktop)]
            menu::settings_open,
            #[cfg(desktop)]
            menu::settings_close,
        ])
        .run(context())
        .expect("error while running the aos-ui shell");
}

/// The workspace window, as `tauri.conf.json` describes it (`create: false`
/// there), with the local proxy when the launch decided it gets one
/// (`connect::main_window_proxied`). A webview's proxy is fixed when it is
/// created.
fn create_main_window<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    proxy_url: Option<&str>,
) -> tauri::Result<()> {
    let config = app
        .config()
        .app
        .windows
        .iter()
        .find(|w| w.label == MAIN_WINDOW)
        .cloned()
        .expect("tauri.conf.json describes the main window");
    let mut builder = tauri::WebviewWindowBuilder::from_config(app, &config)?;
    if let Some(proxy) = proxy_url.and_then(|p| tauri::Url::parse(p).ok()) {
        builder = builder.proxy_url(proxy);
    }
    builder.build()?;
    Ok(())
}
