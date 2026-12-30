//! `mac_access.rs` in the app: the switch in Settings, the address on the
//! tailnet, the key, the dialog, and `mac …` from a terminal.
//!
//! Off until the operator turns it on. It listens only on this Mac's own
//! Tailscale address, never on every interface.

use std::{
    io::{Read, Write},
    net::{IpAddr, SocketAddr},
    os::unix::net::UnixStream,
    path::{Path, PathBuf},
    process::Stdio,
    sync::{Arc, Mutex},
    time::Duration,
};

use serde::{Deserialize, Serialize};
use tauri::{async_runtime::JoinHandle, AppHandle, Manager, Runtime, State};
use tokio::net::{TcpListener, UnixListener};

use crate::{
    mac_access::{self, MacAccess, USAGE},
    shell::{write_private, Shell},
    tailscale::{is_tailscale_address, local_addresses},
};

const PORT: u16 = 4180;
/// How often it looks for the Tailscale address while it has none, and tells
/// the updater that the app is in use.
const TICK: Duration = Duration::from_secs(10);
/// The switch and the key, in the app config directory.
const FILE: &str = "mac-access.json";
const SOCKET: &str = "mac.sock";

/// The answer is the button's name; the default button is the safe one.
const DIALOG: &str = r#"display dialog "An agent asks to use this Mac for 15 minutes. It can see and use your apps, with your logins. You can stop it at any time." with title "AOS" buttons {"Deny", "Allow"} default button "Deny" with icon caution"#;

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
struct Stored {
    enabled: bool,
    key: String,
}

/// `ShellMacAccess` in `src/host/shell-contract.ts`.
#[derive(Debug, Serialize)]
pub struct MacAccessStatus {
    enabled: bool,
    /// Where agents reach it; none while this Mac is not on Tailscale.
    url: Option<String>,
    key: String,
    driver: bool,
    /// What a terminal runs to answer.
    terminal: String,
}

pub struct MacAccessApp {
    access: Arc<MacAccess>,
    running: Mutex<Vec<JoinHandle<()>>>,
}

impl Default for MacAccessApp {
    fn default() -> Self {
        Self {
            access: MacAccess::new(find_driver, Box::new(|| Box::pin(ask()))),
            running: Mutex::default(),
        }
    }
}

/// Where `cua-driver`'s installer puts it. An app has no shell `PATH`.
fn find_driver() -> Option<PathBuf> {
    let home = std::env::var_os("HOME").map(PathBuf::from)?;
    [
        home.join(".local/bin/cua-driver"),
        "/usr/local/bin/cua-driver".into(),
        "/Applications/CuaDriver.app/Contents/MacOS/cua-driver".into(),
    ]
    .into_iter()
    .find(|path| path.is_file())
}

/// The dialog, as a process: ending it takes the dialog away when a terminal
/// answered first.
async fn ask() -> bool {
    let dialog = tokio::process::Command::new("/usr/bin/osascript")
        .args(["-e", "activate", "-e", DIALOG])
        .stdin(Stdio::null())
        .kill_on_drop(true)
        .output()
        .await;
    dialog.is_ok_and(|answer| {
        answer.status.success() && answer.stdout.starts_with(b"button returned:Allow")
    })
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

fn status_of(stored: Stored) -> MacAccessStatus {
    let program = std::env::current_exe().unwrap_or_default();
    MacAccessStatus {
        url: tailnet_address()
            .filter(|_| stored.enabled)
            .map(|address| format!("http://{address}/mcp")),
        enabled: stored.enabled,
        key: stored.key,
        driver: find_driver().is_some(),
        terminal: format!("'{}' mac allow", program.display()),
    }
}

/// `mac_access_status()`.
#[tauri::command]
pub fn mac_access_status<R: Runtime>(app: AppHandle<R>) -> Result<MacAccessStatus, String> {
    Ok(status_of(stored(&config_dir(&app)?)))
}

/// `mac_access_set({ enabled })`. Turning it off ends a running grant and
/// throws the key away, so an agent that had it is locked out for good.
#[tauri::command]
pub async fn mac_access_set<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, MacAccessApp>,
    enabled: bool,
) -> Result<MacAccessStatus, String> {
    let dir = config_dir(&app)?;
    let mut now = stored(&dir);
    if now.enabled != enabled {
        now = Stored {
            enabled,
            key: if enabled { new_key()? } else { String::new() },
        };
        write_private(&dir.join(FILE), &serde_json::json!(now).to_string())?;
        halt(&state);
        state.access.stop().await;
        if enabled {
            run(&app, &dir, now.key.clone());
        }
    }
    Ok(status_of(now))
}

fn halt(state: &MacAccessApp) {
    let mut running = state
        .running
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    running.drain(..).for_each(|task| task.abort());
}

/// Starts it at launch when the switch is on.
pub fn start<R: Runtime>(app: &AppHandle<R>) {
    let Ok(dir) = config_dir(app) else { return };
    let stored = stored(&dir);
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
    let mut running = state
        .running
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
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
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn every_key_is_new() {
        let (one, two) = (new_key().unwrap(), new_key().unwrap());
        assert_eq!(one.len(), 64);
        assert_ne!(one, two);
    }
}
