//! Tauri glue for the address rules in `connect.rs`: the real HTTP client,
//! the runtime http grant, the stored-address file, launch, the local HTTP
//! CONNECT proxy and the built-in Tailscale node, and the `shell_status`,
//! `connect`, `forget_address` and `tailscale_*` commands.

use std::{
    path::PathBuf,
    sync::{Arc, Mutex, MutexGuard, OnceLock},
    time::Duration,
};

use serde::Serialize;
use tauri::{ipc::CapabilityBuilder, AppHandle, Manager, Runtime, State};
use tauri_plugin_http::reqwest;
use url::Url;

use crate::{
    connect::{
        self, AddressState, ConnectError, ConnectResult, Fetch, FetchFailure, Host, Mode, Response,
    },
    connect_proxy::{ConnectProxy, PlainDialer, Policy, RefuseDialer, TailnetDialer, Target},
    socket::Sockets,
    tailscale::{self, SignIn, Tailnet, TailscaleStatus},
    MAIN_WINDOW, SETTINGS_WINDOW,
};

/// The stored address, in the app config directory.
const ADDRESS_FILE: &str = "deployment-address.json";
/// The operator's name for the built-in node, in the app config directory.
const TAILSCALE_FILE: &str = "tailscale-preferences.json";
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(20);
/// Through the local proxy, the connect includes the proxy's tailnet dial
/// (which waits for a starting node, then dials over a cold path), so it
/// waits out that dial before its own TLS handshake: a shorter wait gave up
/// on a node the proxy was still bringing up.
const PROXIED_CONNECT_TIMEOUT: Duration = Duration::from_secs(
    crate::connect_proxy::TAILNET_DIAL_TIMEOUT.as_secs() + CONNECT_TIMEOUT.as_secs(),
);
const PROXIED_REQUEST_TIMEOUT: Duration = Duration::from_secs(
    crate::connect_proxy::TAILNET_DIAL_TIMEOUT.as_secs() + REQUEST_TIMEOUT.as_secs(),
);

/// The stored origin's runtime config as the page should load it: none
/// while nothing is stored.
type LaunchOutcome = Option<Result<String, ConnectError>>;

/// The launch read, made once per process, then replaced by each successful
/// connect: a page that reloads after a first-run connect or a Retry loads
/// with that connect's config, not the launch's failure.
#[derive(Default)]
struct Launch {
    read: bool,
    outcome: LaunchOutcome,
}

impl Launch {
    fn connected(&mut self, runtime_config: &str) {
        self.read = true;
        self.outcome = Some(Ok(runtime_config.to_owned()));
    }
}

/// `storedOrigin`, `runtimeConfig` and `launchError` of the shell status.
fn report(
    state: &AddressState,
    launch: &LaunchOutcome,
) -> (Option<String>, Option<String>, Option<ConnectError>) {
    let stored_origin = state.stored.clone();
    let (runtime_config, launch_error) = match (&stored_origin, launch) {
        (Some(_), Some(Ok(config))) => (Some(config.clone()), None),
        (Some(_), Some(Err(error))) => (None, Some(error.clone())),
        _ => (None, None),
    };
    (stored_origin, runtime_config, launch_error)
}

pub struct Shell {
    address: Mutex<AddressState>,
    /// The built-in Tailscale node, started on request or at launch in the
    /// built-in Tailscale mode.
    pub tailnet: Arc<Tailnet>,
    /// The local HTTP CONNECT proxy, when the workspace window has it.
    proxy: OnceLock<ConnectProxy>,
    /// One connect or forget at a time, so two origins can never both pass
    /// `may_connect` before either is granted.
    exclusive: tokio::sync::Mutex<()>,
    launch: tokio::sync::Mutex<Launch>,
    pub sockets: Sockets,
    pub activity: crate::activity::Activity,
    probe: ProbeProxy,
}

/// The gateway probe's own local CONNECT proxy, started on the first probe:
/// over the tailnet it sends only the peers being probed, on 443, while a
/// probe runs; every other host is refused. The workspace proxy's policy
/// (only the stored gateway) is left as it is, and a run whose window has no
/// proxy can still list its gateways.
#[derive(Default)]
struct ProbeProxy {
    proxy: tokio::sync::OnceCell<ConnectProxy>,
    policy: Arc<Mutex<Policy>>,
    /// One probe at a time, so one cannot clear another's peers.
    one_at_a_time: tokio::sync::Mutex<()>,
}

impl Default for Shell {
    fn default() -> Self {
        Self {
            address: Mutex::default(),
            tailnet: Arc::new(Tailnet::new(Box::new(
                tailscale::ffi::Libtailscale::default(),
            ))),
            proxy: OnceLock::new(),
            exclusive: tokio::sync::Mutex::default(),
            launch: tokio::sync::Mutex::default(),
            sockets: Sockets::default(),
            activity: crate::activity::Activity::default(),
            probe: ProbeProxy::default(),
        }
    }
}

impl Shell {
    /// The local proxy's URL, when the shell's and the page's requests to the
    /// stored origin go through it (the built-in Tailscale mode).
    pub fn proxy_url(&self) -> Option<String> {
        self.address_state()
            .uses_proxy()
            .then(|| self.proxy.get().map(ConnectProxy::url))
            .flatten()
    }

    /// The local proxy's address for the shell's own socket, as for
    /// [`Self::proxy_url`].
    pub fn proxy_address(&self) -> Option<std::net::SocketAddr> {
        self.address_state()
            .uses_proxy()
            .then(|| self.proxy.get().map(ConnectProxy::address))
            .flatten()
    }

    fn lock(&self) -> MutexGuard<'_, AddressState> {
        // State is plain data; a panic elsewhere cannot leave it half-written.
        self.address.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn address_state(&self) -> AddressState {
        self.lock().clone()
    }
}

/// The http plugin's `http:default` scoped to exactly `origin`, for one
/// window and local content only. The scope entry is the bare origin: the
/// http plugin turns an empty path into `*` (any path on that origin) and
/// keeps host and port exact (tauri-plugin-http-2.9.0/src/scope.rs,
/// `parse_url_pattern`).
fn http_grant(identifier: String, window: &str, origin: &str) -> CapabilityBuilder {
    http_scope(identifier, window, origin, Entry::Allow)
}

/// The http plugin's `http:default` denying exactly `origin`, for one window
/// and local content only: the very entry its grant allowed, so it matches
/// every URL that grant did. The plugin refuses a URL any deny entry matches,
/// whatever allows it (tauri-plugin-http-2.9.0/src/scope.rs,
/// `Scope::is_allowed`), and the window's capabilities are resolved afresh on
/// every request (tauri-2.12.7/src/webview/mod.rs, `resolve_access`). Tauri
/// can add a runtime capability but never remove one (`RuntimeAuthority` has
/// only `add_capability`), so this is how a grant ends without a restart.
fn http_revoke(identifier: String, window: &str, origin: &str) -> CapabilityBuilder {
    http_scope(identifier, window, origin, Entry::Deny)
}

enum Entry {
    Allow,
    Deny,
}

fn http_scope(identifier: String, window: &str, origin: &str, entry: Entry) -> CapabilityBuilder {
    let scope = vec![serde_json::json!({ "url": origin })];
    let (allow, deny) = match entry {
        Entry::Allow => (scope, Vec::new()),
        Entry::Deny => (Vec::new(), scope),
    };
    CapabilityBuilder::new(identifier)
        .window(window)
        .local(true)
        .permission_scoped("http:default", allow, deny)
}

/// Every window a grant goes to: the workspace window, and on macOS the
/// settings window.
const GRANTED_WINDOWS: &[&str] = if cfg!(desktop) {
    &[MAIN_WINDOW, SETTINGS_WINDOW]
} else {
    &[MAIN_WINDOW]
};

/// The settings window's grant of the stored origin, beside the workspace
/// window's (`capabilities/settings.json` gives it no static http scope).
#[cfg_attr(not(desktop), allow(dead_code))]
fn settings_window_grant(n: usize, origin: &str) -> CapabilityBuilder {
    http_grant(
        format!("runtime-http-settings-{n}"),
        SETTINGS_WINDOW,
        origin,
    )
}

/// `connect::Host` over the running app.
struct AppHost<'a, R: Runtime> {
    app: &'a AppHandle<R>,
    shell: &'a Shell,
}

fn config_dir<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    app.path()
        .app_config_dir()
        .map_err(|e| format!("no app config directory: {e}"))
}

fn data_dir<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map_err(|e| format!("no app data directory: {e}"))
}

impl<R: Runtime> Host for AppHost<'_, R> {
    fn state(&self) -> AddressState {
        self.shell.address_state()
    }

    fn grant(&self, origin: &str) -> Result<(), String> {
        let mut state = self.shell.lock();
        // Under the state lock: a launch grant runs outside `exclusive`.
        if state.check_grant(origin)? {
            return Ok(());
        }
        // One capability per window, each bound to that window and local
        // content only. A runtime capability cannot be removed again; a
        // forget adds one that denies the origin (`http_revoke`), and a
        // restart drops both (measured by the probe, row 9).
        let n = state.granted.len() + state.revoked.len() + 1;
        self.app
            .add_capability(http_grant(format!("runtime-http-{n}"), MAIN_WINDOW, origin))
            .map_err(|e| e.to_string())?;
        // The settings window opens its own connection to the same origin.
        #[cfg(desktop)]
        self.app
            .add_capability(settings_window_grant(n, origin))
            .map_err(|e| e.to_string())?;
        state.granted.push(origin.to_string());
        Ok(())
    }

    fn persist(&self, origin: &str, mode: Mode) -> Result<(), String> {
        let dir = config_dir(self.app)?;
        std::fs::create_dir_all(&dir).map_err(|e| format!("create config directory: {e}"))?;
        let temporary = dir.join(format!("{ADDRESS_FILE}.tmp"));
        std::fs::write(&temporary, connect::stored_file_body(origin, mode))
            .map_err(|e| format!("write address: {e}"))?;
        std::fs::rename(&temporary, dir.join(ADDRESS_FILE))
            .map_err(|e| format!("write address: {e}"))
    }

    fn remember(&self, origin: &str, mode: Mode) {
        let mut state = self.shell.lock();
        state.stored = Some(origin.to_string());
        state.mode = Some(mode);
    }

    fn set_sandbox_port(&self, port: Option<u16>) {
        self.shell.lock().sandbox_port = port;
    }

    fn set_validating(&self, origin: Option<&str>) {
        self.shell.lock().validating = origin.map(str::to_owned);
    }
}

/// The shell's own HTTP client: the http plugin's reqwest, https only, no
/// redirects followed (`connect.rs` decides), no cookie store, and no
/// `Origin` header (reqwest adds none). In the built-in Tailscale mode it
/// goes through the local proxy.
pub struct NativeFetch {
    client: reqwest::Client,
}

impl NativeFetch {
    pub fn new(proxy: Option<&str>) -> Result<Self, String> {
        let (connect, total) = match proxy {
            Some(_) => (PROXIED_CONNECT_TIMEOUT, PROXIED_REQUEST_TIMEOUT),
            None => (CONNECT_TIMEOUT, REQUEST_TIMEOUT),
        };
        let mut builder = reqwest::Client::builder()
            .https_only(true)
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(connect)
            .timeout(total);
        if let Some(proxy) = proxy {
            builder = builder.proxy(reqwest::Proxy::all(proxy).map_err(|e| e.to_string())?);
        }
        let client = builder.build().map_err(|e| e.to_string())?;
        Ok(Self { client })
    }
}

/// The error chain of a failed request, without the URL (no host names in
/// diagnostics beyond what the operator typed).
fn describe(error: &reqwest::Error) -> String {
    let mut detail = if error.is_timeout() {
        "timed out".to_string()
    } else if error.is_connect() {
        "could not connect".to_string()
    } else {
        "request failed".to_string()
    };
    let mut source = std::error::Error::source(error);
    while let Some(cause) = source {
        detail.push_str(": ");
        detail.push_str(&cause.to_string());
        source = cause.source();
    }
    detail
}

/// Has the gateway alert the operator's iPhones that `agent` asks to use this
/// Mac, `mac` (harness-gw docs/protocol.md, "A Mac's question"). It is only an
/// alert, so a gateway that has no such route, or no APNs, changes nothing.
#[cfg(target_os = "macos")]
pub async fn alert_phones(shell: &Shell, agent: &str, mac: &str) {
    let Some(origin) = shell.address_state().stored else {
        return;
    };
    let Ok(fetch) = NativeFetch::new(shell.proxy_url().as_deref()) else {
        return;
    };
    let body = serde_json::json!({ "agentName": agent, "macName": mac });
    let _ = fetch
        .client
        .post(format!("{origin}/api/v1/push/mac-question"))
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .body(body.to_string())
        .send()
        .await;
}

impl Fetch for NativeFetch {
    async fn get(&self, url: &Url, limit: usize) -> Result<Response, FetchFailure> {
        let mut response = self
            .client
            .get(url.as_str())
            .header(reqwest::header::ACCEPT, "application/json")
            .send()
            .await
            .map_err(|e| FetchFailure::Unreachable(describe(&e)))?;
        let status = response.status().as_u16();
        let location = response
            .headers()
            .get(reqwest::header::LOCATION)
            .and_then(|v| v.to_str().ok())
            .map(str::to_owned);
        let mut body = Vec::new();
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|e| FetchFailure::Unreachable(describe(&e)))?
        {
            if body.len() + chunk.len() > limit {
                return Err(FetchFailure::TooLarge);
            }
            body.extend_from_slice(&chunk);
        }
        Ok(Response {
            status,
            location,
            body,
        })
    }
}

/// At launch: remember the stored origin and mode, if the file holds valid
/// ones; start the local proxy when the workspace window gets it, and the
/// built-in node in that mode; then read the stored origin's runtime config
/// in the background, which grants it. Returns the proxy URL the workspace
/// window is created with.
pub fn restore_at_launch<R: Runtime>(app: &AppHandle<R>) -> Option<String> {
    let shell = app.state::<Shell>();
    let text = config_dir(app)
        .ok()
        .and_then(|dir| std::fs::read_to_string(dir.join(ADDRESS_FILE)).ok());
    let host = AppHost { app, shell: &shell };
    let restored = connect::restore(&host, text.as_deref());
    let proxied = connect::main_window_proxied(restored.as_ref().map(|(_, mode)| *mode));
    let proxy_url = if proxied {
        start_proxy(app, &shell)
    } else {
        None
    };
    shell.lock().proxied = proxy_url.is_some();
    if restored.is_some() {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            launch_outcome(&app, &app.state::<Shell>()).await;
        });
    }
    proxy_url
}

/// Starts the local proxy; its policy follows the shell's address state.
fn start_proxy<R: Runtime>(app: &AppHandle<R>, shell: &Shell) -> Option<String> {
    let policy_app = app.clone();
    let started = tauri::async_runtime::block_on(ConnectProxy::start(
        Arc::new(move || policy_app.state::<Shell>().address_state().policy()),
        Arc::new(TailnetDialer::new(shell.tailnet.clone())),
        Arc::new(PlainDialer),
    ));
    match started {
        Ok(proxy) => {
            let url = proxy.url();
            let _ = shell.proxy.set(proxy);
            Some(url)
        }
        Err(error) => {
            eprintln!("aos-ui shell: local proxy: {error}");
            None
        }
    }
}

/// Back in the foreground (iOS): binds both local proxies again on their own
/// ports. iOS can reclaim a listening socket while the app is suspended, and
/// the webview's proxy URL cannot change (Apple TN2277; `connect_proxy.rs`).
#[cfg(mobile)]
pub fn rebind_proxies<R: Runtime>(app: &AppHandle<R>) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let shell = app.state::<Shell>();
        for proxy in [shell.proxy.get(), shell.probe.proxy.get()]
            .into_iter()
            .flatten()
        {
            if let Err(error) = proxy.rebind().await {
                // The proxy keeps trying on its own.
                eprintln!("aos-ui shell: local proxy {}: {error}", proxy.address());
            }
        }
    });
}

async fn start_node<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
    let dir = data_dir(app)?;
    let name = read_node_name(app).name;
    let tailnet = app.state::<Shell>().tailnet.clone();
    tauri::async_runtime::spawn_blocking(move || tailnet.start(&dir, &name))
        .await
        .map_err(|e| e.to_string())?
}

/// `TailscaleNodeName` in `src/host/shell-contract.ts`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NodeName {
    name: String,
    default_name: String,
    custom: bool,
}

impl NodeName {
    fn of(stored: Option<String>, default_name: String) -> Self {
        match stored {
            Some(name) => Self {
                name,
                default_name,
                custom: true,
            },
            None => Self {
                name: default_name.clone(),
                default_name,
                custom: false,
            },
        }
    }
}

/// `TailscaleNodeNameSet` in `src/host/shell-contract.ts`.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NodeNameSet {
    #[serde(flatten)]
    node_name: NodeName,
    applied: tailscale::NameApplied,
}

fn read_node_name<R: Runtime>(app: &AppHandle<R>) -> NodeName {
    let text = config_dir(app)
        .ok()
        .and_then(|dir| std::fs::read_to_string(dir.join(TAILSCALE_FILE)).ok());
    NodeName::of(
        tailscale::stored_node_name(text.as_deref()),
        tailscale::device_default_node_name(),
    )
}

/// What the operator typed as the node's name: none (blank) is the default;
/// anything else must be one DNS label.
fn requested_node_name(name: Option<&str>) -> Result<Option<String>, String> {
    match name.map(str::trim).filter(|n| !n.is_empty()) {
        None => Ok(None),
        Some(n) if tailscale::valid_node_name(n) => Ok(Some(n.to_owned())),
        Some(_) => {
            Err("a device name is 1 to 63 of a-z, 0-9 and -, not starting or ending with -".into())
        }
    }
}

/// Writes `body` to `path` through a temporary file, readable by this user
/// only (0600).
pub(crate) fn write_private(path: &std::path::Path, body: &str) -> Result<(), String> {
    use std::{io::Write, os::unix::fs::OpenOptionsExt, os::unix::fs::PermissionsExt};
    let temporary = path.with_extension("json.tmp");
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .mode(0o600)
        .open(&temporary)
        .map_err(|e| format!("write {}: {e}", temporary.display()))?;
    std::fs::set_permissions(&temporary, std::fs::Permissions::from_mode(0o600))
        .map_err(|e| e.to_string())?;
    file.write_all(body.as_bytes()).map_err(|e| e.to_string())?;
    std::fs::rename(&temporary, path).map_err(|e| format!("write {}: {e}", path.display()))
}

/// `tailscale_node_name()`: the built-in node's name on the tailnet, the
/// default made from the device's host name, and whether the operator set
/// it.
#[tauri::command]
pub async fn tailscale_node_name<R: Runtime>(app: AppHandle<R>) -> Result<NodeName, String> {
    Ok(read_node_name(&app))
}

/// `tailscale_set_node_name({ name })`: stores the operator's name for the
/// built-in node (null or blank: the default) and renames the running node
/// through its LocalAPI; a node that cannot take it now takes it at the next
/// start. Never signs the node out.
#[tauri::command]
pub async fn tailscale_set_node_name<R: Runtime>(
    app: AppHandle<R>,
    shell: State<'_, Shell>,
    name: Option<String>,
) -> Result<NodeNameSet, String> {
    let custom = requested_node_name(name.as_deref())?;
    let dir = config_dir(&app)?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("create config directory: {e}"))?;
    write_private(
        &dir.join(TAILSCALE_FILE),
        &tailscale::node_name_file_body(custom.as_deref()),
    )?;
    let node_name = read_node_name(&app);
    let tailnet = shell.tailnet.clone();
    let wanted = node_name.name.clone();
    let applied = tauri::async_runtime::spawn_blocking(move || tailnet.rename(&wanted))
        .await
        .map_err(|e| e.to_string())?;
    Ok(NodeNameSet { node_name, applied })
}

/// The stored origin's runtime config: read once at launch (which grants the
/// origin), or the last successful connect's. A failed read is reported and
/// does not clear the stored origin. In the built-in Tailscale mode the node
/// starts first, under the same lock: whichever comes first, the launch's
/// own read or the page's first `shell_status`, the read never dials through
/// a node that is still off.
async fn launch_outcome<R: Runtime>(app: &AppHandle<R>, shell: &Shell) -> LaunchOutcome {
    let mut launch = shell.launch.lock().await;
    if !launch.read {
        launch.read = true;
        let state = shell.address_state();
        if state.stored.is_some() && state.mode == Some(Mode::Tailscale) {
            // A node that could not start leaves the read to fail and say so.
            let _ = start_node(app).await;
        }
        launch.outcome = match state.stored {
            None => None,
            Some(origin) => Some(match NativeFetch::new(shell.proxy_url().as_deref()) {
                Ok(fetch) => {
                    match connect::launch(&fetch, &AppHost { app, shell }, &origin).await {
                        Err(error) => Err(sign_in_failure(shell, error, state.mode).await),
                        ok => ok,
                    }
                }
                Err(detail) => Err(ConnectError::new(
                    connect::ConnectErrorCode::ShellError,
                    detail,
                )),
            }),
        };
    }
    launch.outcome.clone()
}

/// `ShellStatus` in `src/host/shell-contract.ts`.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShellStatus {
    stored_origin: Option<String>,
    runtime_config: Option<String>,
    launch_error: Option<ConnectError>,
    os: &'static str,
    app_version: String,
    /// The stored origin's mode, or none while nothing is stored.
    mode: Option<Mode>,
    /// The built-in node's sign-in state, and its login once signed in.
    sign_in: SignIn,
    login: Option<String>,
    /// The device has its own Tailscale connection.
    device_tailscale: bool,
    /// The local proxy the page's requests go through, in the built-in
    /// Tailscale mode.
    proxy_url: Option<String>,
    /// The APNs environment that issues this build's device tokens.
    apns_environment: &'static str,
}

const OS: &str = if cfg!(target_os = "ios") {
    "ios"
} else {
    "macos"
};

/// The APNs environment this build's `aps-environment` entitlement names:
/// `AOS_UI_APNS_ENVIRONMENT` when the build set it (`build.rs` accepts only
/// `sandbox` or `production`), otherwise `sandbox` for a debug build, signed
/// for development, and `production` for a release build.
const APNS_ENVIRONMENT: &str = match option_env!("AOS_UI_APNS_ENVIRONMENT") {
    Some(environment) => environment,
    None if cfg!(debug_assertions) => "sandbox",
    None => "production",
};

#[tauri::command]
pub async fn shell_status<R: Runtime>(
    app: AppHandle<R>,
    shell: State<'_, Shell>,
) -> Result<ShellStatus, String> {
    let launch = launch_outcome(&app, &shell).await;
    let state = shell.address_state();
    let (stored_origin, runtime_config, launch_error) = report(&state, &launch);
    let node = node_status(&shell).await;
    Ok(ShellStatus {
        mode: stored_origin.as_ref().and(state.mode),
        stored_origin,
        runtime_config,
        launch_error,
        os: OS,
        app_version: app.package_info().version.to_string(),
        sign_in: node.sign_in,
        login: node.login,
        device_tailscale: tailscale::device_has_tailscale(tailscale::local_addresses()),
        proxy_url: shell.proxy_url(),
        apns_environment: APNS_ENVIRONMENT,
    })
}

/// The built-in node's status (a LocalAPI read, off the async threads).
async fn node_status(shell: &Shell) -> TailscaleStatus {
    let tailnet = shell.tailnet.clone();
    tauri::async_runtime::spawn_blocking(move || tailnet.status())
        .await
        .unwrap_or_else(|_| TailscaleStatus::off())
}

/// The built-in node's status with its gateways found: once it runs, every
/// online peer is asked for its health over the tailnet, through the shell's
/// client and the probe proxy's tailnet dial.
async fn node_servers(shell: &Shell) -> TailscaleStatus {
    let status = node_status(shell).await;
    if status.sign_in != SignIn::Running || status.servers.is_empty() {
        return status;
    }
    let probe = &shell.probe;
    let _one_at_a_time = probe.one_at_a_time.lock().await;
    let proxy = probe
        .proxy
        .get_or_try_init(|| {
            let policy = probe.policy.clone();
            ConnectProxy::start(
                Arc::new(move || policy.lock().unwrap_or_else(|e| e.into_inner()).clone()),
                Arc::new(TailnetDialer::new(shell.tailnet.clone())),
                Arc::new(RefuseDialer),
            )
        })
        .await;
    let fetch = match proxy {
        Ok(proxy) => NativeFetch::new(Some(&proxy.url())),
        Err(error) => Err(error.to_string()),
    };
    let Ok(fetch) = fetch else {
        // No probe: every node is listed as an ordinary device.
        return status;
    };
    let set = |tailnet: Vec<Target>| {
        *probe.policy.lock().unwrap_or_else(|e| e.into_inner()) = Policy { tailnet }
    };
    set(status
        .servers
        .iter()
        .map(|s| Target::new(&s.name, 443))
        .collect());
    let found = tailscale::find_gateways(&fetch, status, tailscale::PROBE_TIMEOUT).await;
    set(Vec::new());
    found
}

#[tauri::command]
pub async fn connect<R: Runtime>(
    app: AppHandle<R>,
    shell: State<'_, Shell>,
    address: String,
    mode: Mode,
) -> Result<ConnectResult, ConnectError> {
    let _one_at_a_time = shell.exclusive.lock().await;
    // Validation in the built-in Tailscale mode goes through the proxy,
    // which then sends only this address over the tailnet.
    let proxy = match mode {
        Mode::Tailscale => shell.proxy.get().map(ConnectProxy::url),
        Mode::Device | Mode::Address => None,
    };
    let fetch = NativeFetch::new(proxy.as_deref()).map_err(|detail| {
        ConnectError::new(
            connect::ConnectErrorCode::Unreachable,
            format!("shell: {detail}"),
        )
    })?;
    let host = AppHost {
        app: &app,
        shell: &shell,
    };
    let mut result = match connect_and_record(&address, mode, &fetch, &host, &shell.launch).await {
        Ok(result) => result,
        Err(error) => return Err(sign_in_failure(&shell, error, Some(mode)).await),
    };
    result.proxy_url = shell.proxy_url();
    Ok(result)
}

/// A failed read in the built-in Tailscale mode, named a sign-in failure when
/// the node needs a person ([`connect::with_sign_in`]).
async fn sign_in_failure(shell: &Shell, error: ConnectError, mode: Option<Mode>) -> ConnectError {
    match mode {
        Some(mode @ Mode::Tailscale) => {
            connect::with_sign_in(error, mode, node_status(shell).await.sign_in)
        }
        _ => error,
    }
}

/// The connect, and on success its config as the one a reload loads with.
async fn connect_and_record<F: Fetch, H: Host>(
    address: &str,
    mode: Mode,
    fetch: &F,
    host: &H,
    launch: &tokio::sync::Mutex<Launch>,
) -> Result<ConnectResult, ConnectError> {
    let result = connect::connect(address, mode, fetch, host).await?;
    launch.lock().await.connected(&result.runtime_config);
    Ok(result)
}

/// `ForgetResult` in `src/host/shell-contract.ts`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ForgetResult {
    Restarting,
    Forgotten,
}

/// Denies each of `origins` to every granted window ([`http_revoke`]).
/// `first` numbers the capabilities apart from earlier revokes'.
fn revoke<R: Runtime>(app: &AppHandle<R>, first: usize, origins: &[String]) -> Result<(), String> {
    for (n, origin) in (first..).zip(origins) {
        for window in GRANTED_WINDOWS {
            app.add_capability(http_revoke(
                format!("runtime-http-revoke-{window}-{n}"),
                window,
                origin,
            ))
            .map_err(|e| format!("could not revoke the address: {e}"))?;
        }
    }
    Ok(())
}

/// Ends every request and response body the pages opened through the http
/// plugin, so nothing reads on from the forgotten origin. Of the plugins the
/// pages may call, only the http plugin keeps resources in a webview's table,
/// and a page reloads after a forget, so no one still holds these ids.
fn close_page_resources<R: Runtime>(app: &AppHandle<R>) {
    for webview in app.webview_windows().values() {
        let mut table = webview.resources_table();
        let ids: Vec<_> = table.names().map(|(id, _)| id).collect();
        for id in ids {
            let _ = table.close(id);
        }
    }
}

/// Clears the stored address and ends its grant in this process: the http
/// plugin is told to deny the origin to every granted window, the pages'
/// open requests and every shell socket end, and nothing is stored, so
/// `socket_open` refuses until a new address connects, which gets its own
/// grant. The forgotten origin cannot be granted again in this run
/// ([`AddressState::forget`]). On iOS that is all, and the page goes to the
/// address entry. macOS also restarts, as before, which drops every runtime
/// capability and lets the next launch choose the window's proxy afresh.
#[tauri::command]
pub async fn forget_address<R: Runtime>(
    app: AppHandle<R>,
    shell: State<'_, Shell>,
) -> Result<ForgetResult, String> {
    let _one_at_a_time = shell.exclusive.lock().await;
    match std::fs::remove_file(config_dir(&app)?.join(ADDRESS_FILE)) {
        Ok(()) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        // Going on would bring the old address back at the next launch.
        Err(e) => return Err(format!("could not clear the stored address: {e}")),
    }
    {
        // Under the state lock: a launch grant, which runs outside
        // `exclusive`, cannot land between the forget and the denies. A
        // failed deny leaves the state as it was and reports the failure.
        let mut state = shell.lock();
        let mut forgotten = state.clone();
        let origins = forgotten.forget();
        revoke(&app, state.revoked.len() + 1, &origins)?;
        *state = forgotten;
    }
    shell.sockets.drop_all().await;
    close_page_resources(&app);

    if cfg!(target_os = "ios") {
        return Ok(ForgetResult::Forgotten);
    }
    // Answer first, then restart: `request_restart` exits the event loop and
    // relaunches the binary (tauri-2.12.7/src/app.rs).
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(250)).await;
        handle.request_restart();
    });
    Ok(ForgetResult::Restarting)
}

/// `tailscale_start()`: starts the built-in node (its state under the app
/// data directory) and answers its status; a node already started only
/// answers.
#[tauri::command]
pub async fn tailscale_start<R: Runtime>(
    app: AppHandle<R>,
    shell: State<'_, Shell>,
) -> Result<TailscaleStatus, String> {
    start_node(&app).await?;
    Ok(node_servers(&shell).await)
}

/// `tailscale_status()`: the built-in node's sign-in state, login and the
/// online nodes of its tailnet; once it runs, gateways (found by asking each
/// node) first.
#[tauri::command]
pub async fn tailscale_status(shell: State<'_, Shell>) -> Result<TailscaleStatus, String> {
    Ok(node_servers(&shell).await)
}

/// `tailscale_device_servers()`: on macOS, the online nodes on the tailnet of
/// the device's own Tailscale app, gateways first. They are asked over the
/// system network, which that app routes to the tailnet. iOS has no way to
/// ask it.
#[tauri::command]
pub async fn tailscale_device_servers() -> Result<TailscaleStatus, String> {
    #[cfg(target_os = "macos")]
    {
        let status = tauri::async_runtime::spawn_blocking(tailscale::device_servers)
            .await
            .map_err(|e| e.to_string())??;
        let fetch = NativeFetch::new(None)?;
        Ok(tailscale::find_gateways(&fetch, status, tailscale::PROBE_TIMEOUT).await)
    }
    #[cfg(not(target_os = "macos"))]
    {
        Err("this device's Tailscale app cannot be asked for its servers".into())
    }
}

/// `tailscale_sign_out()`: signs the built-in node out (its key expires at
/// the coordination server when it can be reached within a few seconds),
/// stops it and deletes its state. The stored address stays; in the built-in
/// Tailscale mode it cannot be reached until the node signs in again.
#[tauri::command]
pub async fn tailscale_sign_out<R: Runtime>(
    app: AppHandle<R>,
    shell: State<'_, Shell>,
) -> Result<TailscaleStatus, String> {
    let dir = data_dir(&app)?;
    let tailnet = shell.tailnet.clone();
    let logged_out = tauri::async_runtime::spawn_blocking(move || tailnet.sign_out(&dir))
        .await
        .map_err(|e| e.to_string())??;
    if !logged_out {
        eprintln!("aos-ui shell: Tailscale sign-out: the coordination server did not take the logout; only this device's state was deleted");
    }
    Ok(TailscaleStatus::off())
}

/// The built-in node's sign-in page, if it is one the in-app sheet may
/// show: an `https` address, as the coordination server gives it.
fn sign_in_page(url: &str) -> Option<String> {
    let page = url::Url::parse(url).ok()?;
    (page.scheme() == "https" && page.host_str().is_some()).then(|| page.into())
}

/// `tailscale_sign_in_open()`, iOS: shows the built-in node's own sign-in
/// page in an in-app sheet that shares Safari's sign-ins. Takes no address:
/// the page is the one the node asked for, so the sheet shows nothing else.
/// False when the node has no sign-in page to show.
#[tauri::command]
pub async fn tailscale_sign_in_open<R: Runtime>(
    app: AppHandle<R>,
    shell: State<'_, Shell>,
) -> Result<bool, String> {
    let tailnet = shell.tailnet.clone();
    let status = tauri::async_runtime::spawn_blocking(move || tailnet.status())
        .await
        .map_err(|e| e.to_string())?;
    let Some(page) = status.sign_in_url.as_deref().and_then(sign_in_page) else {
        return Ok(false);
    };
    #[cfg(target_os = "ios")]
    {
        crate::ios::open_sign_in(&app, &page)?;
        Ok(true)
    }
    #[cfg(not(target_os = "ios"))]
    {
        let _ = (app, page);
        Err("the in-app sign-in sheet is on iOS only".into())
    }
}

/// `tailscale_sign_in_close()`, iOS: closes the sign-in sheet once the node
/// is signed in; nothing when none is open.
#[tauri::command]
pub fn tailscale_sign_in_close<R: Runtime>(app: AppHandle<R>) {
    #[cfg(target_os = "ios")]
    crate::ios::close_sign_in(&app);
    #[cfg(not(target_os = "ios"))]
    let _ = app;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_sheet_shows_only_an_https_sign_in_page() {
        assert_eq!(
            sign_in_page("https://login.tailscale.com/a/example1234").as_deref(),
            Some("https://login.tailscale.com/a/example1234")
        );
        for refused in [
            "http://login.tailscale.com/a/example1234",
            "javascript:alert(1)",
            "",
            "not a url",
        ] {
            assert_eq!(sign_in_page(refused), None, "{refused}");
        }
    }

    #[test]
    fn forget_result_serializes_as_the_contract_spells_it() {
        assert_eq!(
            serde_json::to_value(ForgetResult::Restarting).unwrap(),
            "restarting"
        );
        assert_eq!(
            serde_json::to_value(ForgetResult::Forgotten).unwrap(),
            "forgotten"
        );
    }

    use crate::connect::fakes::{FakeFetch, FakeHost, CONFIG, ORIGIN};

    /// What a reload sees after `launch`, then a connect to `ORIGIN`.
    fn reload_after_connect(
        launch: Launch,
        host: &FakeHost,
    ) -> (Option<String>, Option<String>, Option<ConnectError>) {
        let launch = tokio::sync::Mutex::new(launch);
        tauri::async_runtime::block_on(connect_and_record(
            ORIGIN,
            Mode::Address,
            &FakeFetch::healthy(),
            host,
            &launch,
        ))
        .expect("connect");
        let outcome = launch.blocking_lock().outcome.clone();
        report(&host.state(), &outcome)
    }

    #[test]
    fn after_a_first_run_connect_a_reload_loads_the_workspace() {
        // Nothing was stored at launch.
        let launch = Launch {
            read: true,
            outcome: None,
        };
        assert_eq!(
            reload_after_connect(launch, &FakeHost::default()),
            (Some(ORIGIN.into()), Some(CONFIG.into()), None)
        );
    }

    #[test]
    fn after_a_failed_launch_and_a_retry_a_reload_loads_the_workspace() {
        let host = FakeHost::default();
        crate::connect::restore(
            &host,
            Some(&crate::connect::stored_file_body(ORIGIN, Mode::Address)),
        );
        let launch = Launch {
            read: true,
            outcome: Some(Err(ConnectError::new(
                connect::ConnectErrorCode::Unreachable,
                "timed out",
            ))),
        };
        assert_eq!(
            reload_after_connect(launch, &host),
            (Some(ORIGIN.into()), Some(CONFIG.into()), None)
        );
    }

    #[test]
    fn a_forgotten_address_reports_nothing() {
        let mut launch = Launch::default();
        launch.connected(CONFIG);
        let mut forgotten = AddressState {
            stored: Some(ORIGIN.into()),
            granted: vec![ORIGIN.into()],
            ..AddressState::default()
        };
        forgotten.forget();
        assert_eq!(report(&forgotten, &launch.outcome), (None, None, None));
    }

    type MockWindow = tauri::WebviewWindow<tauri::test::MockRuntime>;

    /// The http plugin's `fetch` from `window`'s bundled page: `Ok` once the
    /// plugin built the request (it sends nothing before `fetch_send`), else
    /// the refusal.
    fn page_fetch(window: &MockWindow, url: &str) -> Result<(), String> {
        let config = serde_json::json!({ "method": "GET", "url": url, "headers": [] });
        let encoded = percent_encoding::utf8_percent_encode(
            &config.to_string(),
            percent_encoding::NON_ALPHANUMERIC,
        )
        .to_string();
        let mut headers = tauri::http::HeaderMap::new();
        headers.insert("client-config", encoded.parse().unwrap());
        tauri::test::get_ipc_response(
            window,
            tauri::webview::InvokeRequest {
                cmd: "plugin:http|fetch".into(),
                callback: tauri::ipc::CallbackFn(0),
                error: tauri::ipc::CallbackFn(1),
                url: "tauri://localhost".parse().unwrap(),
                body: tauri::ipc::InvokeBody::Raw(Vec::new()),
                headers,
                invoke_key: tauri::test::INVOKE_KEY.to_string(),
            },
        )
        .map(|_| ())
        .map_err(|refusal| refusal.to_string())
    }

    /// Whether `fetch` was refused for the http plugin's scope (the command
    /// itself still allowed).
    fn out_of_scope(result: Result<(), String>) -> bool {
        result.is_err_and(|refusal| refusal.contains("url not allowed on the configured scope"))
    }

    #[test]
    fn a_revoke_ends_the_grant_and_a_new_origin_gets_its_own() {
        let app = tauri::test::mock_builder()
            .plugin(tauri_plugin_http::init())
            .build(tauri::generate_context!(test = true))
            .unwrap();
        let page = tauri::WebviewWindowBuilder::new(&app, MAIN_WINDOW, Default::default())
            .build()
            .unwrap();
        let other = "https://other.example";
        let old_urls = [
            format!("{ORIGIN}/api/v1/runtime"),
            format!("{ORIGIN}:443/api/v1/files?path=a"),
            ORIGIN.to_string(),
        ];
        // No static http permission: the command itself is refused.
        assert!(page_fetch(&page, &old_urls[0]).is_err());

        app.add_capability(http_grant("runtime-http-1".into(), MAIN_WINDOW, ORIGIN))
            .unwrap();
        for url in &old_urls {
            assert_eq!(page_fetch(&page, url), Ok(()), "{url}");
        }
        assert!(page.resources_table().names().next().is_some());

        revoke(app.handle(), 1, &[ORIGIN.to_string()]).unwrap();
        close_page_resources(app.handle());
        assert!(page.resources_table().names().next().is_none());
        for url in &old_urls {
            assert!(out_of_scope(page_fetch(&page, url)), "still reaches {url}");
        }

        app.add_capability(http_grant("runtime-http-2".into(), MAIN_WINDOW, other))
            .unwrap();
        assert_eq!(
            page_fetch(&page, &format!("{other}/api/v1/runtime")),
            Ok(())
        );
        assert!(out_of_scope(page_fetch(&page, &old_urls[0])));
    }

    #[test]
    fn the_settings_window_grant_names_only_the_stored_origin_and_only_that_window() {
        use tauri::{ipc::RuntimeCapability, utils::acl::capability::CapabilityFile};
        let CapabilityFile::Capability(capability) = settings_window_grant(1, ORIGIN).build()
        else {
            panic!("a runtime grant is one capability");
        };
        let granted = serde_json::to_value(&capability).unwrap();
        assert_eq!(granted["windows"], serde_json::json!([SETTINGS_WINDOW]));
        assert!(granted["webviews"].as_array().is_none_or(Vec::is_empty));
        assert_eq!(granted["local"], true);
        assert!(granted.get("remote").is_none_or(serde_json::Value::is_null));
        assert_eq!(
            granted["permissions"],
            serde_json::json!([{ "identifier": "http:default", "allow": [{ "url": ORIGIN }], "deny": [] }])
        );
    }

    #[test]
    fn a_blank_name_is_the_default_and_anything_else_must_be_a_dns_label() {
        assert_eq!(requested_node_name(None), Ok(None));
        assert_eq!(requested_node_name(Some("  ")), Ok(None));
        assert_eq!(
            requested_node_name(Some(" dana-mac ")),
            Ok(Some("dana-mac".into()))
        );
        assert!(requested_node_name(Some("Dana Mac")).is_err());
        assert!(requested_node_name(Some("-dana")).is_err());
    }

    #[test]
    fn node_names_serialize_as_the_contract_spells_them() {
        let set = NodeNameSet {
            node_name: NodeName::of(None, "danas-mbp-aos-app".into()),
            applied: tailscale::NameApplied::AfterRestart,
        };
        assert_eq!(
            serde_json::to_value(set).unwrap(),
            serde_json::json!({
                "name": "danas-mbp-aos-app",
                "defaultName": "danas-mbp-aos-app",
                "custom": false,
                "applied": "after_restart"
            })
        );
        assert_eq!(
            serde_json::to_value(NodeName::of(
                Some("dana".into()),
                "danas-mbp-aos-app".into()
            ))
            .unwrap(),
            serde_json::json!({ "name": "dana", "defaultName": "danas-mbp-aos-app", "custom": true })
        );
        assert_eq!(
            serde_json::to_value(tailscale::NameApplied::Now).unwrap(),
            "now"
        );
    }

    #[test]
    fn the_preferences_file_is_readable_by_this_user_only() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("aos-ui-shell-prefs-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(TAILSCALE_FILE);
        write_private(&path, &tailscale::node_name_file_body(Some("dana"))).unwrap();
        assert_eq!(
            std::fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o600
        );
        assert_eq!(
            tailscale::stored_node_name(std::fs::read_to_string(&path).ok().as_deref()).as_deref(),
            Some("dana")
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn status_serializes_as_the_contract_spells_it() {
        let status = ShellStatus {
            stored_origin: Some("https://gateway.example".into()),
            runtime_config: None,
            launch_error: Some(ConnectError::new(
                connect::ConnectErrorCode::Unreachable,
                "timed out",
            )),
            os: "macos",
            app_version: "0.0.1".into(),
            mode: Some(Mode::Tailscale),
            sign_in: SignIn::NeedsLogin,
            login: None,
            device_tailscale: true,
            proxy_url: Some("http://127.0.0.1:49152".into()),
            apns_environment: "sandbox",
        };
        assert_eq!(
            serde_json::to_value(status).unwrap(),
            serde_json::json!({
                "storedOrigin": "https://gateway.example",
                "runtimeConfig": null,
                "launchError": { "code": "unreachable", "detail": "timed out" },
                "os": "macos",
                "appVersion": "0.0.1",
                "mode": "tailscale",
                "signIn": "needs_login",
                "login": null,
                "deviceTailscale": true,
                "proxyUrl": "http://127.0.0.1:49152",
                "apnsEnvironment": "sandbox"
            })
        );
    }
}
