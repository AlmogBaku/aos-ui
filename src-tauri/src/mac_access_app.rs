//! `mac_access.rs` in the app: the switch in Settings, the address on the
//! tailnet, the key, the macOS permissions (`mac_helper.rs`), the dialog, and
//! `mac …` from a terminal.
//!
//! Off until the operator turns it on. It listens only on this Mac's own
//! Tailscale address, never on every interface.

use std::{
    io::{Read, Write},
    net::{IpAddr, SocketAddr},
    os::unix::net::UnixStream,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, MutexGuard},
    time::Duration,
};

use serde::{Deserialize, Serialize};
use tauri::{async_runtime::JoinHandle, AppHandle, Manager, Runtime, State, WebviewWindow};
use tokio::{
    net::{TcpListener, UnixListener},
    process::Child,
};

use crate::{
    mac_access::{self, MacAccess, LIMIT, LIMITS, USAGE},
    mac_helper::{self, MacPermission, MacPermissions},
    shell::{write_private, Shell},
    tailscale::{is_tailscale_address, local_addresses},
    MAIN_WINDOW,
};

const PORT: u16 = 4180;
/// How often it looks for the Tailscale address while it has none, and tells
/// the updater that the app is in use.
const TICK: Duration = Duration::from_secs(10);
/// The switch and the key, in the app config directory.
const FILE: &str = "mac-access.json";
const SOCKET: &str = "mac.sock";

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default)]
struct Stored {
    enabled: bool,
    key: String,
    /// How long one yes can last.
    hours: u64,
}

impl Default for Stored {
    fn default() -> Self {
        Self {
            enabled: false,
            key: String::new(),
            hours: LIMIT,
        }
    }
}

/// `ShellMacAccess` in `src/host/shell-contract.ts`.
#[derive(Debug, Serialize)]
pub struct MacAccessStatus {
    enabled: bool,
    /// Where agents reach it; none while this Mac is not on Tailscale.
    url: Option<String>,
    key: String,
    permissions: MacPermissions,
    hours: u64,
    /// What a terminal runs to answer.
    terminal: String,
}

pub struct MacAccessApp {
    access: Arc<MacAccess>,
    running: Mutex<Vec<JoinHandle<()>>>,
    /// The guide over System Settings; dropping it takes it away.
    guide: Mutex<Option<Child>>,
}

impl Default for MacAccessApp {
    fn default() -> Self {
        Self {
            access: MacAccess::new(
                find_driver,
                Box::new(|| Box::pin(async { mac_helper::permissions().await.all() })),
                Box::new(|hours| Box::pin(mac_helper::ask(hours))),
            ),
            running: Mutex::default(),
            guide: Mutex::default(),
        }
    }
}

/// `cua-driver`, which the build puts beside the app's own program
/// (`build.rs`). One installed on the Mac is never used.
fn find_driver() -> Option<PathBuf> {
    let path = std::env::current_exe().ok()?.with_file_name("cua-driver");
    path.is_file().then_some(path)
}

fn tailnet_address() -> Option<SocketAddr> {
    local_addresses()
        .into_iter()
        .find(|ip| ip.is_ipv4() && is_tailscale_address(*ip))
        .map(|ip: IpAddr| SocketAddr::new(ip, PORT))
}

fn config_dir<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| format!("no app config directory: {e}"))?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("create config directory: {e}"))?;
    Ok(dir)
}

fn stored(dir: &Path) -> Stored {
    std::fs::read_to_string(dir.join(FILE))
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

fn new_key() -> Result<String, String> {
    let mut bytes = [0u8; 32];
    std::fs::File::open("/dev/urandom")
        .and_then(|mut random| random.read_exact(&mut bytes))
        .map_err(|e| format!("no random key: {e}"))?;
    Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

async fn status_of(stored: Stored) -> MacAccessStatus {
    let program = std::env::current_exe().unwrap_or_default();
    MacAccessStatus {
        url: tailnet_address()
            .filter(|_| stored.enabled)
            .map(|address| format!("http://{address}/mcp")),
        enabled: stored.enabled,
        hours: stored.hours,
        key: stored.key,
        permissions: mac_helper::permissions().await,
        terminal: format!("'{}' mac allow", program.display()),
    }
}

/// Whether a window may use these commands. The settings window always may.
/// The workspace window may for onboarding only, before its first socket: after
/// that its page shows what agents write.
fn allowed(window: &str, connected: bool) -> Result<(), String> {
    if window == MAIN_WINDOW && connected {
        return Err("only from Settings".into());
    }
    Ok(())
}

fn check<R: Runtime>(window: &WebviewWindow<R>) -> Result<(), String> {
    let shell = window.state::<Shell>();
    allowed(window.label(), shell.sockets.main_opened())
}

/// What a window is told: only the settings window gets what an agent
/// connects with.
fn told(window: &str, status: MacAccessStatus) -> MacAccessStatus {
    if window == MAIN_WINDOW {
        return MacAccessStatus {
            url: None,
            key: String::new(),
            ..status
        };
    }
    status
}

/// `mac_access_status()`.
#[tauri::command]
pub async fn mac_access_status<R: Runtime>(
    app: AppHandle<R>,
    window: WebviewWindow<R>,
) -> Result<MacAccessStatus, String> {
    check(&window)?;
    let status = status_of(stored(&config_dir(&app)?)).await;
    Ok(told(window.label(), status))
}

/// `mac_access_set({ enabled })`. Turning it off ends a running grant and
/// throws the key away, so an agent that had it is locked out for good.
#[tauri::command]
pub async fn mac_access_set<R: Runtime>(
    app: AppHandle<R>,
    window: WebviewWindow<R>,
    state: State<'_, MacAccessApp>,
    enabled: bool,
) -> Result<MacAccessStatus, String> {
    check(&window)?;
    let dir = config_dir(&app)?;
    let mut now = stored(&dir);
    if now.enabled != enabled {
        now = Stored {
            enabled,
            key: if enabled { new_key()? } else { String::new() },
            hours: now.hours,
        };
        write_private(&dir.join(FILE), &serde_json::json!(now).to_string())?;
        halt(&state);
        state.access.stop().await;
        if enabled {
            run(&app, &dir, now.key.clone());
        }
    }
    Ok(told(window.label(), status_of(now).await))
}

/// `mac_access_set_hours({ hours })`: how long one yes can last.
#[tauri::command]
pub async fn mac_access_set_hours<R: Runtime>(
    app: AppHandle<R>,
    window: WebviewWindow<R>,
    state: State<'_, MacAccessApp>,
    hours: u64,
) -> Result<MacAccessStatus, String> {
    check(&window)?;
    if !LIMITS.contains(&hours) {
        return Err("not a time Settings offers".into());
    }
    let dir = config_dir(&app)?;
    let now = Stored {
        hours,
        ..stored(&dir)
    };
    write_private(&dir.join(FILE), &serde_json::json!(now).to_string())?;
    state.access.set_hours(hours);
    Ok(told(window.label(), status_of(now).await))
}

/// `mac_access_permit({ permission, settings })`: has macOS ask the person for
/// one permission in AOS's name, or opens its page in System Settings, and
/// guides them there. Only the person can give it.
#[tauri::command]
pub async fn mac_access_permit<R: Runtime>(
    window: WebviewWindow<R>,
    state: State<'_, MacAccessApp>,
    permission: MacPermission,
    settings: bool,
) -> Result<(), String> {
    check(&window)?;
    if settings {
        mac_helper::open_settings(permission).await?;
    } else {
        mac_helper::request(permission).await?;
    }
    *lock(&state.guide) = Some(mac_helper::guide(permission)?);
    Ok(())
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn halt(state: &MacAccessApp) {
    lock(&state.guide).take();
    lock(&state.running).drain(..).for_each(|task| task.abort());
}

/// Starts it at launch when the switch is on.
pub fn start<R: Runtime>(app: &AppHandle<R>) {
    let Ok(dir) = config_dir(app) else { return };
    let stored = stored(&dir);
    if LIMITS.contains(&stored.hours) {
        app.state::<MacAccessApp>().access.set_hours(stored.hours);
    }
    if stored.enabled && !stored.key.is_empty() {
        run(app, &dir, stored.key);
    }
}

fn run<R: Runtime>(app: &AppHandle<R>, dir: &Path, key: String) {
    let access = app.state::<MacAccessApp>().access.clone();
    let tailnet = {
        let access = access.clone();
        async move {
            loop {
                if let Some(address) = tailnet_address() {
                    if let Ok(listener) = TcpListener::bind(address).await {
                        let _ = mac_access::serve(access.clone(), listener, key.clone()).await;
                    }
                }
                tokio::time::sleep(TICK).await;
            }
        }
    };
    let terminal = {
        let (access, socket) = (access.clone(), dir.join(SOCKET));
        async move {
            // Left behind by a run that did not end cleanly.
            let _ = std::fs::remove_file(&socket);
            if let Ok(listener) = UnixListener::bind(&socket) {
                use std::os::unix::fs::PermissionsExt;
                let owner_only = std::fs::Permissions::from_mode(0o600);
                if std::fs::set_permissions(&socket, owner_only).is_ok() {
                    mac_access::serve_terminal(access, listener).await;
                }
            }
        }
    };
    let app_handle = app.clone();
    let busy = async move {
        loop {
            // An automatic update must not restart the app under the agent.
            if access.left().is_some() {
                app_handle.state::<Shell>().activity.frame();
            }
            tokio::time::sleep(TICK).await;
        }
    };
    let state = app.state::<MacAccessApp>();
    let mut running = lock(&state.running);
    running.push(tauri::async_runtime::spawn(tailnet));
    running.push(tauri::async_runtime::spawn(terminal));
    running.push(tauri::async_runtime::spawn(busy));
}

/// `<app> mac allow|deny|stop|status` in a terminal: asks the running app and
/// answers the exit code.
pub fn terminal(identifier: &str, words: &[String]) -> i32 {
    let [word] = words else {
        eprintln!("{USAGE}");
        return 2;
    };
    let home = std::env::var_os("HOME")
        .map(PathBuf::from)
        .unwrap_or_default();
    let socket = home
        .join("Library/Application Support")
        .join(identifier)
        .join(SOCKET);
    let asked = UnixStream::connect(socket).and_then(|mut stream| {
        writeln!(stream, "{word}")?;
        let mut answer = String::new();
        stream.read_to_string(&mut answer)?;
        Ok(answer)
    });
    match asked {
        Ok(answer) => {
            println!("{answer}");
            0
        }
        Err(_) => {
            eprintln!(
                "AOS is not open, or \"Let agents ask to use this Mac\" is off in its Settings."
            );
            1
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn it_is_off_until_it_is_turned_on() {
        let dir = std::env::temp_dir().join(format!("aos-mac-access-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        assert_eq!(stored(&dir), Stored::default());
        std::fs::write(dir.join(FILE), "not json").unwrap();
        assert!(!stored(&dir).enabled);
        std::fs::write(dir.join(FILE), r#"{"enabled":true,"key":"k"}"#).unwrap();
        assert_eq!(stored(&dir).hours, LIMIT);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_workspace_window_sets_it_up_only_before_it_connects_and_never_gets_the_key() {
        assert!(allowed(MAIN_WINDOW, false).is_ok());
        assert!(allowed(MAIN_WINDOW, true).is_err());
        assert!(allowed("settings", true).is_ok());

        let status = || MacAccessStatus {
            enabled: true,
            url: Some("http://100.64.0.7:4180/mcp".into()),
            key: "secret".into(),
            permissions: MacPermissions::default(),
            hours: LIMIT,
            terminal: String::new(),
        };
        let main = told(MAIN_WINDOW, status());
        assert_eq!((main.url, main.key), (None, String::new()));
        assert_eq!(told("settings", status()).key, "secret");
    }

    #[test]
    fn every_key_is_new() {
        let (one, two) = (new_key().unwrap(), new_key().unwrap());
        assert_eq!(one.len(), 64);
        assert_ne!(one, two);
    }
}
