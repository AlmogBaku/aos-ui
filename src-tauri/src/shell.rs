//! Tauri glue for the address rules in `connect.rs`: the real HTTP client,
//! the runtime http grant, the stored-address file, launch, and the
//! `shell_status`, `connect` and `forget_address` commands.

use std::{
    path::PathBuf,
    sync::{Mutex, MutexGuard},
    time::Duration,
};

use serde::Serialize;
use tauri::{ipc::CapabilityBuilder, AppHandle, Manager, Runtime, State};
use tauri_plugin_http::reqwest;
use url::Url;

use crate::{
    connect::{self, AddressState, ConnectError, ConnectResult, Fetch, FetchFailure, Host, Response},
    socket::Sockets,
    MAIN_WINDOW,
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

#[derive(Default)]
pub struct Shell {
    address: Mutex<AddressState>,
    /// One connect or forget at a time, so two origins can never both pass
    /// `may_connect` before either is granted.
    exclusive: tokio::sync::Mutex<()>,
    launch: tokio::sync::Mutex<Launch>,
    pub sockets: Sockets,
    pub activity: crate::activity::Activity,
}

impl Shell {
    fn lock(&self) -> MutexGuard<'_, AddressState> {
        // State is plain data; a panic elsewhere cannot leave it half-written.
        self.address.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn address_state(&self) -> AddressState {
        self.lock().clone()
    }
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
        // One capability, bound to the main window and local content only.
        // The scope entry is the bare origin: the http plugin turns an empty
        // path into `*` (any path on that origin) and keeps host and port
        // exact (tauri-plugin-http-2.9.0/src/scope.rs, `parse_url_pattern`).
        // A runtime capability cannot be removed again; a restart drops it
        // (measured by the probe, row 9).
        let capability = CapabilityBuilder::new(format!("runtime-http-{}", state.granted.len() + 1))
            .window(MAIN_WINDOW)
            .local(true)
            .permission_scoped(
                "http:default",
                vec![serde_json::json!({ "url": origin })],
                Vec::<serde_json::Value>::new(),
            );
        self.app.add_capability(capability).map_err(|e| e.to_string())?;
        state.granted.push(origin.to_string());
        Ok(())
    }

    fn persist(&self, origin: &str) -> Result<(), String> {
        let dir = config_dir(self.app)?;
        std::fs::create_dir_all(&dir).map_err(|e| format!("create config directory: {e}"))?;
        let temporary = dir.join(format!("{ADDRESS_FILE}.tmp"));
        std::fs::write(&temporary, connect::stored_file_body(origin))
            .map_err(|e| format!("write address: {e}"))?;
        std::fs::rename(&temporary, dir.join(ADDRESS_FILE)).map_err(|e| format!("write address: {e}"))
    }

    fn remember(&self, origin: &str) {
        self.shell.lock().stored = Some(origin.to_string());
    }
}

/// The shell's own HTTP client: the http plugin's reqwest, https only, no
/// redirects followed (`connect.rs` decides), no cookie store, and no
/// `Origin` header (reqwest adds none).
pub struct NativeFetch {
    client: reqwest::Client,
}

impl NativeFetch {
    pub fn new() -> Result<Self, String> {
        let client = reqwest::Client::builder()
            .https_only(true)
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(CONNECT_TIMEOUT)
            .timeout(REQUEST_TIMEOUT)
            .build()
            .map_err(|e| e.to_string())?;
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

/// At launch: remember the stored origin, if there is a valid one, and read
/// its runtime config in the background; the read grants it.
pub fn restore_at_launch<R: Runtime>(app: &AppHandle<R>) {
    let shell = app.state::<Shell>();
    let text = config_dir(app)
        .ok()
        .and_then(|dir| std::fs::read_to_string(dir.join(ADDRESS_FILE)).ok());
    let host = AppHost {
        app,
        shell: &shell,
    };
    if connect::restore(&host, text.as_deref()).is_some() {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            launch_outcome(&app, &app.state::<Shell>()).await;
        });
    }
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
            Some(origin) => Some(match NativeFetch::new() {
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
}

const OS: &str = if cfg!(target_os = "ios") { "ios" } else { "macos" };

#[tauri::command]
pub async fn shell_status<R: Runtime>(
    app: AppHandle<R>,
    shell: State<'_, Shell>,
) -> Result<ShellStatus, String> {
    let launch = launch_outcome(&app, &shell).await;
    let (stored_origin, runtime_config, launch_error) = report(&shell.address_state(), &launch);
    Ok(ShellStatus {
        stored_origin,
        runtime_config,
        launch_error,
        os: OS,
        app_version: app.package_info().version.to_string(),
    })
}

#[tauri::command]
pub async fn connect<R: Runtime>(
    app: AppHandle<R>,
    shell: State<'_, Shell>,
    address: String,
) -> Result<ConnectResult, ConnectError> {
    let _one_at_a_time = shell.exclusive.lock().await;
    let fetch = NativeFetch::new().map_err(|detail| {
        ConnectError::new(connect::ConnectErrorCode::Unreachable, format!("shell: {detail}"))
    })?;
    let host = AppHost {
        app: &app,
        shell: &shell,
    };
    connect_and_record(&address, &fetch, &host, &shell.launch).await
}

/// The connect, and on success its config as the one a reload loads with.
async fn connect_and_record<F: Fetch, H: Host>(
    address: &str,
    fetch: &F,
    host: &H,
    launch: &tokio::sync::Mutex<Launch>,
) -> Result<ConnectResult, ConnectError> {
    let result = connect::connect(address, fetch, host).await?;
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
        tauri::async_runtime::block_on(connect_and_record(ORIGIN, &FakeFetch::healthy(), host, &launch))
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
        crate::connect::restore(&host, Some(&crate::connect::stored_file_body(ORIGIN)));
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
        };
        assert_eq!(report(&forgotten, &launch.outcome), (None, None, None));
    }

    #[test]
    fn status_serializes_as_the_contract_spells_it() {
        let status = ShellStatus {
            stored_origin: Some("https://gateway.example".into()),
            runtime_config: None,
            launch_error: Some(ConnectError::new(connect::ConnectErrorCode::Unreachable, "timed out")),
            os: "macos",
            app_version: "0.0.1".into(),
        };
        assert_eq!(
            serde_json::to_value(status).unwrap(),
            serde_json::json!({
                "storedOrigin": "https://gateway.example",
                "runtimeConfig": null,
                "launchError": { "code": "unreachable", "detail": "timed out" },
                "os": "macos",
                "appVersion": "0.0.1"
            })
        );
    }
}
