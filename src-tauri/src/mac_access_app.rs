//! `mac_agents.rs` in the app: the switch and the agents in Settings, the
//! address on the tailnet, the macOS permissions (`mac_helper.rs`) and the dialog.
//!
//! Off until the operator turns it on. It listens only on this Mac's own
//! Tailscale address, never on every interface.

use std::{
    future::Future,
    net::{IpAddr, SocketAddr},
    path::{Path, PathBuf},
    pin::Pin,
    sync::{Arc, Mutex, MutexGuard, OnceLock},
    time::Duration,
};

use serde::{Deserialize, Serialize};
use tauri::{async_runtime::JoinHandle, AppHandle, Manager, Runtime, State, WebviewWindow};
use tokio::{net::TcpListener, process::Child};

use crate::{
    mac_access::{MacAccess, LIMIT, LIMITS},
    mac_agents::{self, Agent, AgentStatus, MacAgents},
    mac_helper::{self, MacPermission, MacPermissions},
    mac_phones::{MacPhones, Phone, PhoneStatus},
    shell::{alert_phones, write_private, Shell},
    tailscale::{
        default_node_name, device_host_name, device_name, is_tailscale_address, local_addresses,
        valid_node_name,
    },
    MAIN_WINDOW,
};

/// A debug build has its own, so it runs beside the installed app.
const PORT: u16 = if cfg!(debug_assertions) { 4181 } else { 4180 };
/// How often it looks for the Tailscale address while it has none, and tells
/// the updater that the app is in use.
const TICK: Duration = Duration::from_secs(10);
/// The switch, the time limit, the agents and the phones, in the app config directory.
const FILE: &str = "mac-access.json";
/// How long a question waits at the Mac before the iPhones are alerted, so they
/// stay quiet while the person is there.
const ALERT_AFTER: Duration = Duration::from_secs(10);
/// Held from reading the file to writing it: a command and an agent that
/// connects can change it at once.
static STORE: Mutex<()> = Mutex::new(());

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default)]
struct Stored {
    enabled: bool,
    /// How long one yes can last.
    hours: u64,
    agents: Vec<Agent>,
    phones: Vec<Phone>,
}

impl Default for Stored {
    fn default() -> Self {
        Self {
            enabled: false,
            hours: LIMIT,
            agents: Vec::new(),
            phones: Vec::new(),
        }
    }
}

/// `ShellMacAccess` in `src/host/shell-contract.ts`.
#[derive(Debug, Serialize)]
pub struct MacAccessStatus {
    enabled: bool,
    /// This Mac's name among an agent's MCP servers.
    name: String,
    /// Where agents reach it; none while this Mac is not on Tailscale.
    url: Option<String>,
    /// The agents that connected, and the ones about to.
    agents: Vec<AgentStatus>,
    /// The iPhones that may answer for the person.
    phones: Vec<PhoneStatus>,
    permissions: MacPermissions,
    hours: u64,
}

/// `ShellMacInvite` in `src/host/shell-contract.ts`: what one agent needs to
/// connect.
#[derive(Debug, Serialize)]
pub struct MacInvite {
    /// Where the code is swapped for a key.
    connect: String,
    code: String,
}

/// Alerts the person's iPhones that the named agent asks.
type Alert = Box<dyn Fn(String) -> Pin<Box<dyn Future<Output = ()> + Send>> + Send + Sync>;

/// `ask`, and once it has waited [`ALERT_AFTER`], `alert` beside it.
async fn alerting(ask: impl Future<Output = bool>, alert: impl Future<Output = ()>) -> bool {
    let late = async {
        tokio::time::sleep(ALERT_AFTER).await;
        alert.await;
        std::future::pending().await
    };
    tokio::select! {
        yes = ask => yes,
        never = late => never,
    }
}

pub struct MacAccessApp {
    agents: Arc<MacAgents>,
    phones: Arc<MacPhones>,
    /// Set at launch: it needs the running app.
    alert: Arc<OnceLock<Alert>>,
    running: Mutex<Vec<JoinHandle<()>>>,
    /// The guide over System Settings; dropping it takes it away.
    guide: Mutex<Option<Child>>,
}

impl Default for MacAccessApp {
    fn default() -> Self {
        let alert: Arc<OnceLock<Alert>> = Arc::default();
        let alerts = alert.clone();
        let agents = MacAgents::new(Box::new(move |name| {
            let (agent, alerts) = (name.to_owned(), alerts.clone());
            MacAccess::new(
                name,
                find_driver,
                Box::new(|| Box::pin(async { mac_helper::permissions().await.all() })),
                Box::new(move |hours| {
                    let (agent, alerts) = (agent.clone(), alerts.clone());
                    Box::pin(alerting(
                        mac_helper::ask(agent.clone(), hours),
                        async move {
                            if let Some(alert) = alerts.get() {
                                alert(agent).await;
                            }
                        },
                    ))
                }),
            )
        }));
        Self {
            phones: MacPhones::new(agents.clone(), mac_helper::screen_locked),
            agents,
            alert,
            running: Mutex::default(),
            guide: Mutex::default(),
        }
    }
}

/// `cua-driver`, which the build puts beside the app's own program
/// (`build.rs`): elsewhere in the bundle macOS does not count it as AOS, and two
/// of them end each other's screen captures. One installed on the Mac is never
/// used.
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

fn change(dir: &Path, change: impl FnOnce(&mut Stored)) -> Result<Stored, String> {
    let _held = lock(&STORE);
    let mut now = stored(dir);
    change(&mut now);
    write_private(&dir.join(FILE), &serde_json::json!(now).to_string())?;
    Ok(now)
}

/// This Mac's name for an agent's MCP settings, `almogs-macbook-pro`: from its
/// Computer Name, or its host name when that leaves nothing.
fn server_name(computer: Option<&str>, host: &str) -> String {
    [computer.unwrap_or_default(), host]
        .into_iter()
        .filter_map(|name| {
            default_node_name(name)
                .strip_suffix("-aos-app")
                .map(str::to_owned)
        })
        .find(|name| valid_node_name(name))
        .unwrap_or_else(|| "mac".into())
}

async fn status_of(stored: Stored, state: &MacAccessApp) -> MacAccessStatus {
    MacAccessStatus {
        name: server_name(device_name().as_deref(), &device_host_name()),
        url: base_url().await.map(|base| format!("{base}/mcp")),
        agents: state.agents.list(),
        phones: state.phones.list(),
        enabled: stored.enabled,
        hours: stored.hours,
        permissions: mac_helper::permissions().await,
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

/// What a window is told: only the settings window hears of agents and phones.
fn told(window: &str, status: MacAccessStatus) -> MacAccessStatus {
    if window == MAIN_WINDOW {
        return MacAccessStatus {
            agents: Vec::new(),
            phones: Vec::new(),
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
    state: State<'_, MacAccessApp>,
) -> Result<MacAccessStatus, String> {
    check(&window)?;
    let status = status_of(stored(&config_dir(&app)?), &state).await;
    Ok(told(window.label(), status))
}

/// `mac_access_set({ enabled })`. Turning it off ends what agents are doing
/// and closes this Mac to them; those that connected can ask again once it is on.
#[tauri::command]
pub async fn mac_access_set<R: Runtime>(
    app: AppHandle<R>,
    window: WebviewWindow<R>,
    state: State<'_, MacAccessApp>,
    enabled: bool,
) -> Result<MacAccessStatus, String> {
    check(&window)?;
    let dir = config_dir(&app)?;
    let was = stored(&dir).enabled;
    let now = change(&dir, |now| now.enabled = enabled)?;
    if was != enabled {
        halt(&state);
        state.agents.stop_all().await;
        state.phones.cancel();
        if enabled {
            run(&app);
        }
    }
    Ok(told(window.label(), status_of(now, &state).await))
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
    let now = change(&dir, |now| now.hours = hours)?;
    state.agents.set_hours(hours);
    Ok(told(window.label(), status_of(now, &state).await))
}

/// `mac_access_invite({ id, name })`: what the agent needs to connect, with a
/// code that works once, and the workspace window in front, where Settings
/// has the agent's chat open.
#[tauri::command]
pub async fn mac_access_invite<R: Runtime>(
    app: AppHandle<R>,
    window: WebviewWindow<R>,
    state: State<'_, MacAccessApp>,
    id: String,
    name: String,
) -> Result<MacInvite, String> {
    from_settings(window.label())?;
    if !stored(&config_dir(&app)?).enabled {
        return Err("agents may not use this Mac".into());
    }
    let base = base_url().await.ok_or("this Mac is not on Tailscale")?;
    show_workspace(&app)?;
    let code = state.agents.invite(&id, &name)?;
    Ok(MacInvite {
        connect: format!("{base}/connect"),
        code,
    })
}

/// `mac_access_disconnect({ id, chat })`: cancels one agent's key and ends
/// what it is doing. With `chat`, the workspace window comes to the front:
/// Settings has the agent remove this Mac from its setup there.
#[tauri::command]
pub async fn mac_access_disconnect<R: Runtime>(
    app: AppHandle<R>,
    window: WebviewWindow<R>,
    state: State<'_, MacAccessApp>,
    id: String,
    chat: bool,
) -> Result<MacAccessStatus, String> {
    from_settings(window.label())?;
    state.agents.disconnect(&id).await?;
    if chat {
        // The key is gone either way; without the window there is no chat.
        let _ = show_workspace(&app);
    }
    Ok(status_of(stored(&config_dir(&app)?), &state).await)
}

/// `mac_access_pair()`: the link that pairs an iPhone with this Mac, once,
/// which Settings shows as a QR code.
#[tauri::command]
pub async fn mac_access_pair<R: Runtime>(
    app: AppHandle<R>,
    window: WebviewWindow<R>,
    state: State<'_, MacAccessApp>,
) -> Result<String, String> {
    from_settings(window.label())?;
    if !stored(&config_dir(&app)?).enabled {
        return Err("agents may not use this Mac".into());
    }
    let base = base_url().await.ok_or("this Mac is not on Tailscale")?;
    let mut link = url::Url::parse("aos://pair-mac/").map_err(|e| e.to_string())?;
    link.query_pairs_mut()
        .append_pair("name", &device_name().unwrap_or_else(device_host_name))
        .append_pair("url", &base)
        .append_pair("code", &state.phones.invite()?);
    Ok(link.into())
}

/// `mac_access_unpair({ id })`: a phone answers no more questions.
#[tauri::command]
pub async fn mac_access_unpair<R: Runtime>(
    app: AppHandle<R>,
    window: WebviewWindow<R>,
    state: State<'_, MacAccessApp>,
    id: String,
) -> Result<MacAccessStatus, String> {
    from_settings(window.label())?;
    state.phones.remove(&id)?;
    Ok(status_of(stored(&config_dir(&app)?), &state).await)
}

fn show_workspace<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
    let window = app
        .get_webview_window(MAIN_WINDOW)
        .ok_or("the workspace window is closed")?;
    let _ = window.unminimize();
    let _ = window.set_focus();
    Ok(())
}

/// Where agents reach this Mac; none while it is not on Tailscale.
async fn base_url() -> Option<String> {
    let address = tailnet_address()?;
    let host = mac_agents::host(address.ip()).await;
    Some(format!("http://{host}:{}", address.port()))
}

fn from_settings(window: &str) -> Result<(), String> {
    if window == MAIN_WINDOW {
        return Err("only from Settings".into());
    }
    Ok(())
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
    let state = app.state::<MacAccessApp>();
    let agents = &state.agents;
    if LIMITS.contains(&stored.hours) {
        agents.set_hours(stored.hours);
    }
    let file = dir.clone();
    agents.load(
        stored.agents,
        Box::new(move |agents| change(&file, |now| now.agents = agents.to_vec()).map(|_| ())),
    );
    let file = dir.clone();
    state.phones.load(
        stored.phones,
        Box::new(move |phones| change(&file, |now| now.phones = phones.to_vec()).map(|_| ())),
    );
    let handle = app.clone();
    let _ = state.alert.set(Box::new(move |agent| {
        let app = handle.clone();
        Box::pin(async move {
            // No iPhone could answer, or none could say yes.
            if app.state::<MacAccessApp>().phones.list().is_empty() || mac_helper::screen_locked() {
                return;
            }
            let mac = device_name().unwrap_or_else(device_host_name);
            alert_phones(&app.state::<Shell>(), &agent, &mac).await;
        })
    }));
    if stored.enabled {
        run(app);
    }
}

fn run<R: Runtime>(app: &AppHandle<R>) {
    let state = app.state::<MacAccessApp>();
    let agents = state.agents.clone();
    let tailnet = {
        let (agents, phones) = (agents.clone(), state.phones.clone());
        async move {
            loop {
                if let Some(address) = tailnet_address() {
                    if let Ok(listener) = TcpListener::bind(address).await {
                        let _ = mac_agents::serve(agents.clone(), phones.clone(), listener).await;
                    }
                }
                tokio::time::sleep(TICK).await;
            }
        }
    };
    let app_handle = app.clone();
    let busy = async move {
        loop {
            // An automatic update must not restart the app under the agent.
            if agents.in_use() {
                app_handle.state::<Shell>().activity.frame();
            }
            tokio::time::sleep(TICK).await;
        }
    };
    let mut running = lock(&state.running);
    running.push(tauri::async_runtime::spawn(tailnet));
    running.push(tauri::async_runtime::spawn(busy));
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
        change(&dir, |now| now.enabled = true).unwrap();
        change(&dir, |now| now.hours = 8).unwrap();
        assert_eq!((stored(&dir).enabled, stored(&dir).hours), (true, 8));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_workspace_window_sets_it_up_only_before_it_connects_and_never_hears_of_agents() {
        assert!(allowed(MAIN_WINDOW, false).is_ok());
        assert!(allowed(MAIN_WINDOW, true).is_err());
        assert!(allowed("settings", true).is_ok());

        let status = || MacAccessStatus {
            enabled: true,
            name: "danas-mac".into(),
            url: None,
            agents: vec![AgentStatus {
                id: "research".into(),
                name: "Research".into(),
                state: "connected",
                machine: None,
                used_at: None,
            }],
            phones: vec![PhoneStatus {
                id: "1".into(),
                name: "Dana's iPhone".into(),
                paired: 0,
            }],
            permissions: MacPermissions::default(),
            hours: LIMIT,
        };
        let workspace = told(MAIN_WINDOW, status());
        assert!(workspace.agents.is_empty() && workspace.phones.is_empty());
        assert_eq!(told("settings", status()).agents.len(), 1);
        assert!(from_settings(MAIN_WINDOW).is_err());
    }

    #[tokio::test(start_paused = true)]
    async fn the_iphones_are_alerted_only_when_nobody_answers_at_the_mac() {
        for (seconds, alerted) in [(9, false), (30, true)] {
            let told = std::cell::Cell::new(false);
            let ask = async {
                tokio::time::sleep(Duration::from_secs(seconds)).await;
                true
            };
            assert!(alerting(ask, async { told.set(true) }).await);
            assert_eq!(told.get(), alerted, "{seconds}s");
        }
    }

    #[test]
    fn each_mac_has_a_name_of_its_own() {
        assert_eq!(
            server_name(Some("Dana’s MacBook Pro"), "x.local"),
            "danas-macbook-pro"
        );
        assert_eq!(
            server_name(Some("המק של דנה"), "Danas-Mac.local"),
            "danas-mac"
        );
        assert_eq!(server_name(None, ""), "mac");
    }
}
