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
    connect::{self, AddressState, ConnectError, ConnectResult, Fetch, FetchFailure, Host, Mode, Response},
    connect_proxy::{ConnectProxy, PlainDialer, TailnetDialer},
    socket::Sockets,
    tailscale::{self, SignIn, Tailnet, TailscaleStatus},
    MAIN_WINDOW, SETTINGS_WINDOW,
};

/// The stored address, in the app config directory.
const ADDRESS_FILE: &str = "deployment-address.json";
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(20);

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
    let stored_origin = state.reported_origin().map(str::to_owned);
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
}

impl Default for Shell {
    fn default() -> Self {
        Self {
            address: Mutex::default(),
            tailnet: Arc::new(Tailnet::new(Box::new(tailscale::ffi::Libtailscale::default()))),
            proxy: OnceLock::new(),
            exclusive: tokio::sync::Mutex::default(),
            launch: tokio::sync::Mutex::default(),
            sockets: Sockets::default(),
            activity: crate::activity::Activity::default(),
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
    CapabilityBuilder::new(identifier)
        .window(window)
        .local(true)
        .permission_scoped(
            "http:default",
            vec![serde_json::json!({ "url": origin })],
            Vec::<serde_json::Value>::new(),
        )
}

/// The settings window's grant of the stored origin, beside the workspace
/// window's (`capabilities/settings.json` gives it no static http scope).
#[cfg_attr(not(desktop), allow(dead_code))]
fn settings_window_grant(n: usize, origin: &str) -> CapabilityBuilder {
    http_grant(format!("runtime-http-settings-{n}"), SETTINGS_WINDOW, origin)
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
        // restart drops it (measured by the probe, row 9).
        let n = state.granted.len() + 1;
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
        std::fs::rename(&temporary, dir.join(ADDRESS_FILE)).map_err(|e| format!("write address: {e}"))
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
        let mut builder = reqwest::Client::builder()
            .https_only(true)
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(CONNECT_TIMEOUT)
            .timeout(REQUEST_TIMEOUT);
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
    let host = AppHost {
        app,
        shell: &shell,
    };
    let restored = connect::restore(&host, text.as_deref());
    let proxied = connect::main_window_proxied(restored.as_ref().map(|(_, mode)| *mode));
    let proxy_url = if proxied { start_proxy(app, &shell) } else { None };
    shell.lock().proxied = proxy_url.is_some();
    if let Some((_, mode)) = restored {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            if mode == Mode::Tailscale {
                // The launch read below dials through the node.
                let _ = start_node(&app).await;
            }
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
        Arc::new(TailnetDialer(shell.tailnet.clone())),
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

async fn start_node<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
    let dir = data_dir(app)?;
    let tailnet = app.state::<Shell>().tailnet.clone();
    tauri::async_runtime::spawn_blocking(move || tailnet.start(&dir))
        .await
        .map_err(|e| e.to_string())?
}

/// The stored origin's runtime config: read once at launch (which grants the
/// origin), or the last successful connect's. A failed read is reported and
/// does not clear the stored origin.
async fn launch_outcome<R: Runtime>(app: &AppHandle<R>, shell: &Shell) -> LaunchOutcome {
    let mut launch = shell.launch.lock().await;
    if !launch.read {
        launch.read = true;
        launch.outcome = match shell.address_state().stored {
            None => None,
            Some(origin) => Some(match NativeFetch::new(shell.proxy_url().as_deref()) {
                Ok(fetch) => connect::launch(&fetch, &AppHost { app, shell }, &origin).await,
                Err(detail) => Err(ConnectError::new(connect::ConnectErrorCode::ShellError, detail)),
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

const OS: &str = if cfg!(target_os = "ios") { "ios" } else { "macos" };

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
        ConnectError::new(connect::ConnectErrorCode::Unreachable, format!("shell: {detail}"))
    })?;
    let host = AppHost {
        app: &app,
        shell: &shell,
    };
    let mut result = connect_and_record(&address, mode, &fetch, &host, &shell.launch).await?;
    result.proxy_url = shell.proxy_url();
    Ok(result)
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
    RestartRequired,
}

/// Clears the stored address, ends every socket, and restarts (macOS). On iOS
/// an app cannot relaunch itself (`AppHandle::restart` spawns the binary and
/// exits, tauri-2.12.7/src/process.rs), so it answers `restart_required` and
/// keeps refusing sockets and a new connect until the operator reopens it.
#[tauri::command]
pub async fn forget_address<R: Runtime>(
    app: AppHandle<R>,
    shell: State<'_, Shell>,
) -> Result<ForgetResult, String> {
    let _one_at_a_time = shell.exclusive.lock().await;
    match std::fs::remove_file(config_dir(&app)?.join(ADDRESS_FILE)) {
        Ok(()) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        // Restarting now would bring the old address back.
        Err(e) => return Err(format!("could not clear the stored address: {e}")),
    }
    {
        let mut state = shell.lock();
        state.stored = None;
        state.forgotten = true;
    }
    shell.sockets.drop_all().await;

    if cfg!(target_os = "ios") {
        return Ok(ForgetResult::RestartRequired);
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
    Ok(node_status(&shell).await)
}

/// `tailscale_status()`: the built-in node's sign-in state, login and the
/// online nodes of its tailnet, tagged servers first.
#[tauri::command]
pub async fn tailscale_status(shell: State<'_, Shell>) -> Result<TailscaleStatus, String> {
    Ok(node_status(&shell).await)
}

/// `tailscale_device_servers()`: on macOS, the servers on the tailnet of the
/// device's own Tailscale app. iOS has no way to ask it.
#[tauri::command]
pub async fn tailscale_device_servers() -> Result<TailscaleStatus, String> {
    #[cfg(target_os = "macos")]
    {
        tauri::async_runtime::spawn_blocking(tailscale::device_servers)
            .await
            .map_err(|e| e.to_string())?
    }
    #[cfg(not(target_os = "macos"))]
    {
        Err("this device's Tailscale app cannot be asked for its servers".into())
    }
}

/// `tailscale_sign_out()`: signs the built-in node out, stops it and deletes
/// its state. The stored address stays; in the built-in Tailscale mode it
/// cannot be reached until the node signs in again.
#[tauri::command]
pub async fn tailscale_sign_out<R: Runtime>(
    app: AppHandle<R>,
    shell: State<'_, Shell>,
) -> Result<TailscaleStatus, String> {
    let dir = data_dir(&app)?;
    let tailnet = shell.tailnet.clone();
    tauri::async_runtime::spawn_blocking(move || tailnet.sign_out(&dir))
        .await
        .map_err(|e| e.to_string())??;
    Ok(TailscaleStatus::off())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn forget_result_serializes_as_the_contract_spells_it() {
        assert_eq!(serde_json::to_value(ForgetResult::Restarting).unwrap(), "restarting");
        assert_eq!(
            serde_json::to_value(ForgetResult::RestartRequired).unwrap(),
            "restart_required"
        );
    }

    use crate::connect::fakes::{FakeFetch, FakeHost, CONFIG, ORIGIN};

    /// What a reload sees after `launch`, then a connect to `ORIGIN`.
    fn reload_after_connect(launch: Launch, host: &FakeHost) -> (Option<String>, Option<String>, Option<ConnectError>) {
        let launch = tokio::sync::Mutex::new(launch);
        tauri::async_runtime::block_on(connect_and_record(ORIGIN, Mode::Address, &FakeFetch::healthy(), host, &launch))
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
        crate::connect::restore(&host, Some(&crate::connect::stored_file_body(ORIGIN, Mode::Address)));
        let launch = Launch {
            read: true,
            outcome: Some(Err(ConnectError::new(connect::ConnectErrorCode::Unreachable, "timed out"))),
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
        let forgotten = AddressState {
            stored: Some(ORIGIN.into()),
            granted: vec![ORIGIN.into()],
            forgotten: true,
            ..AddressState::default()
        };
        assert_eq!(report(&forgotten, &launch.outcome), (None, None, None));
    }

    #[test]
    fn the_settings_window_grant_names_only_the_stored_origin_and_only_that_window() {
        use tauri::{ipc::RuntimeCapability, utils::acl::capability::CapabilityFile};
        let CapabilityFile::Capability(capability) = settings_window_grant(1, ORIGIN).build() else {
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
    fn status_serializes_as_the_contract_spells_it() {
        let status = ShellStatus {
            stored_origin: Some("https://gateway.example".into()),
            runtime_config: None,
            launch_error: Some(ConnectError::new(connect::ConnectErrorCode::Unreachable, "timed out")),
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
