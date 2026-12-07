//! The deployment address: connect, launch restore, and the socket rule.
//!
//! The shell, not the page, owns the address (ALM-109 decision 4). `connect`
//! parses a strict https origin, makes the two validation requests itself
//! (the deployment's `/runtime-config.json`, then one gateway read), and only
//! when both succeed stores that origin and grants the http plugin it. At
//! launch the stored origin is granted again only once its runtime config
//! has been read.
//!
//! The address file always carries the connection mode ([`Mode`]); a file
//! without one is refused at launch, and the app shows onboarding again.
//! In the built-in Tailscale mode the shell's local HTTP CONNECT proxy sends
//! the address under validation, then the stored gateway host, over the
//! tailnet ([`AddressState::policy`]).
//!
//! Everything here is generic over [`Fetch`] (one HTTP GET, no redirects
//! followed) and [`Host`] (grant, persist, remember), so the outcome logic is
//! tested with fakes and no running app. `shell.rs` supplies the real ones.

use std::future::Future;

use serde::Serialize;
use url::Url;

use crate::{address, connect_proxy::Policy, tailscale::SignIn};

/// `/runtime-config.json`, served by the aos-ui web server on the deployment.
pub const RUNTIME_CONFIG_PATH: &str = "/runtime-config.json";
/// The gateway read: `HgwRemoteClient.runtimeInfo()` (`GET /api/v1/runtime`
/// with `accept: application/json`), the client's cheapest GET with no
/// Session or Agent argument (`@harness-gw/sdk` `dist/client/index.js`).
pub const GATEWAY_READ_PATH: &str = "/api/v1/runtime";
/// Same-origin redirects followed before giving up.
pub const MAX_REDIRECTS: usize = 5;
/// Response size limits for the two validation reads.
pub const CONFIG_LIMIT: usize = 64 * 1024;
pub const GATEWAY_LIMIT: usize = 1024 * 1024;

/// `ConnectErrorCode` in `src/host/shell-contract.ts`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ConnectErrorCode {
    InvalidAddress,
    Unreachable,
    InvalidConfig,
    RedirectRefused,
    WrongHost,
    GatewayError,
    RestartRequired,
    ShellError,
    /// The gateway answered 401: no Tailscale identity reached it.
    NoIdentity,
    /// The gateway answered 403: the login is not an operator.
    NotOperator,
    /// The built-in Tailscale node needs a person: it was signed out (for
    /// instance, removed from the tailnet or its key expired) or waits for
    /// approval, so no tailnet dial is made.
    TailscaleSignIn,
}

/// `ConnectionMode` in `src/host/shell-contract.ts`: how the app reaches the
/// stored address.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Mode {
    /// The app's built-in Tailscale node, through the local CONNECT proxy.
    Tailscale,
    /// The device's own Tailscale connection: the normal network, no proxy.
    Device,
    /// A plain address on the normal network.
    Address,
}

/// `ConnectError` in `src/host/shell-contract.ts`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct ConnectError {
    pub code: ConnectErrorCode,
    pub detail: String,
}

impl ConnectError {
    pub fn new(code: ConnectErrorCode, detail: impl Into<String>) -> Self {
        Self {
            code,
            detail: detail.into(),
        }
    }
}

/// `ConnectResult` in `src/host/shell-contract.ts`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectResult {
    pub origin: String,
    pub runtime_config: String,
    pub mode: Mode,
    /// The local proxy the page's requests go through; set by the shell in
    /// the built-in Tailscale mode.
    pub proxy_url: Option<String>,
}

/// One response, as the shell's client saw it. Redirects are never followed by
/// the client; [`get_on_origin`] decides.
#[derive(Clone, Debug)]
pub struct Response {
    pub status: u16,
    pub location: Option<String>,
    pub body: Vec<u8>,
}

#[derive(Clone, Debug)]
pub enum FetchFailure {
    /// DNS, TCP or TLS failure, or a timeout.
    Unreachable(String),
    /// The body exceeded the limit given to [`Fetch::get`].
    TooLarge,
}

/// One HTTPS GET with `accept: application/json`, no `Origin` header, no
/// cookies, and no redirect followed.
pub trait Fetch: Sync {
    fn get(
        &self,
        url: &Url,
        limit: usize,
    ) -> impl Future<Output = Result<Response, FetchFailure>> + Send;
}

/// What the shell knows about the address in this process.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct AddressState {
    /// The stored origin (memory copy of the stored file).
    pub stored: Option<String>,
    /// Every origin the http plugin may reach in this process: granted, and
    /// not revoked since.
    pub granted: Vec<String>,
    /// Every origin `forget_address` revoked in this process. A runtime
    /// capability cannot be removed, so a revoke adds one that denies the
    /// origin, and a deny outweighs any grant: none of these can be granted
    /// again until the app restarts. This only grows; a restart clears it.
    pub revoked: Vec<String>,
    /// The stored origin's mode.
    pub mode: Option<Mode>,
    /// The MCP App sandbox's port, when the sandbox is on the stored host.
    pub sandbox_port: Option<u16>,
    /// The origin a built-in Tailscale connect is validating.
    pub validating: Option<String>,
    /// The workspace window was created with the local proxy (decided at
    /// launch, [`main_window_proxied`]); the built-in Tailscale mode needs it.
    pub proxied: bool,
}

impl AddressState {
    /// Connecting to `origin` must not leave two origins granted at once, nor
    /// grant one revoked in this process.
    pub fn may_connect(&self, origin: &str) -> Result<(), ConnectError> {
        self.may_connect_in(origin, Mode::Address)
    }

    /// [`Self::may_connect`], and the built-in Tailscale mode only in a run
    /// whose workspace window has the proxy.
    pub fn may_connect_in(&self, origin: &str, mode: Mode) -> Result<(), ConnectError> {
        if mode == Mode::Tailscale && !self.proxied {
            return Err(ConnectError::new(
                ConnectErrorCode::RestartRequired,
                "the window was opened without the Tailscale proxy; reopen the app first"
                    .to_string(),
            ));
        }
        if self.revoked.iter().any(|r| r == origin) {
            return Err(ConnectError::new(
                ConnectErrorCode::RestartRequired,
                "this address was forgotten in this run; reopen the app to connect to it again"
                    .to_string(),
            ));
        }
        if self.granted.iter().any(|g| g != origin) {
            return Err(ConnectError::new(
                ConnectErrorCode::RestartRequired,
                "another address is granted in this run".to_string(),
            ));
        }
        Ok(())
    }

    /// Whether `origin` may be granted now: `Ok(true)` when it already is,
    /// `Ok(false)` when it may be, and refused when another origin is granted
    /// or `origin` was revoked in this run. Every grant asks this under
    /// the lock that guards the state, so a launch grant, which runs outside
    /// the connect lock, cannot add a second origin.
    pub fn check_grant(&self, origin: &str) -> Result<bool, String> {
        self.may_connect(origin).map_err(|e| e.detail)?;
        Ok(self.granted.iter().any(|g| g == origin))
    }

    /// Forgets the stored origin: nothing is stored or granted afterwards,
    /// and every origin that was granted, or stored and so maybe about to be
    /// granted by a launch read still running, is revoked. Returns the origins
    /// newly revoked, which the http plugin must now be told to deny. The
    /// caller holds the lock that guards the state until those denies are in,
    /// so no grant lands between.
    pub fn forget(&mut self) -> Vec<String> {
        let mut newly = Vec::new();
        for origin in self.granted.drain(..).chain(self.stored.take()) {
            if !self.revoked.contains(&origin) && !newly.contains(&origin) {
                newly.push(origin);
            }
        }
        self.revoked.extend(newly.iter().cloned());
        self.mode = None;
        self.sandbox_port = None;
        newly
    }

    /// Which connections the local proxy sends over the tailnet: only the
    /// origin under validation while there is one, else the stored origin
    /// (and its sandbox port) in the built-in Tailscale mode, else none.
    pub fn policy(&self) -> Policy {
        let stored = match self.mode {
            Some(Mode::Tailscale) => self.stored.as_deref(),
            _ => None,
        };
        Policy::new(stored, self.sandbox_port, self.validating.as_deref())
    }

    /// Whether the shell's requests and sockets to the stored origin go
    /// through the local proxy.
    pub fn uses_proxy(&self) -> bool {
        self.mode == Some(Mode::Tailscale)
    }

    /// The socket URL `requested`, when it is `wss://` on exactly the stored
    /// host and port; refused while nothing is stored (as after a forget),
    /// and before the stored origin answered in this run.
    pub fn socket_url(&self, requested: &str) -> Result<Url, String> {
        let stored = self
            .stored
            .as_deref()
            .ok_or("no deployment address is stored")?;
        if !self.granted.iter().any(|g| g == stored) {
            return Err("the deployment has not answered in this run".into());
        }
        address::socket_target(stored, requested)
    }
}

/// The shell's side effects, behind a trait so tests can watch them.
pub trait Host: Sync {
    fn state(&self) -> AddressState;
    /// Grants the http plugin `origin` and records it in `granted`.
    fn grant(&self, origin: &str) -> Result<(), String>;
    /// Writes the stored-address file.
    fn persist(&self, origin: &str, mode: Mode) -> Result<(), String>;
    /// Sets the in-memory stored origin and its mode.
    fn remember(&self, origin: &str, mode: Mode);
    /// Sets the sandbox port the proxy sends over the tailnet.
    fn set_sandbox_port(&self, port: Option<u16>);
    /// Sets or clears the origin under validation.
    fn set_validating(&self, origin: Option<&str>);
}

fn shell_failure(detail: String) -> ConnectError {
    ConnectError::new(ConnectErrorCode::ShellError, detail)
}

/// The full connect: parse, refuse a second origin, validate, then persist,
/// grant and remember. A refusal or a failed persist leaves nothing granted
/// and nothing stored. A failed grant leaves the file written but nothing
/// granted or remembered; the next launch validates it before granting. The
/// caller serialises calls (one connect at a time).
pub async fn connect<F: Fetch, H: Host>(
    address: &str,
    mode: Mode,
    fetch: &F,
    host: &H,
) -> Result<ConnectResult, ConnectError> {
    let origin = address::parse_strict_https_origin(address)
        .map_err(|detail| ConnectError::new(ConnectErrorCode::InvalidAddress, detail))?;
    host.state().may_connect_in(&origin, mode)?;
    if mode == Mode::Tailscale {
        host.set_validating(Some(&origin));
    }
    let validated = validate(fetch, &origin).await;
    host.set_validating(None);
    let runtime_config = validated?;
    host.persist(&origin, mode).map_err(shell_failure)?;
    host.grant(&origin).map_err(shell_failure)?;
    host.remember(&origin, mode);
    host.set_sandbox_port(sandbox_port(&origin, &runtime_config));
    Ok(ConnectResult {
        origin,
        runtime_config,
        mode,
        proxy_url: None,
    })
}

/// The port of the runtime config's `mcpAppSandboxOrigin` when it is on the
/// same host as `origin` (a tailnet deployment's sandbox on 8443); the proxy
/// sends that port over the tailnet too. A sandbox elsewhere goes over the
/// normal network.
pub fn sandbox_port(origin: &str, runtime_config: &str) -> Option<u16> {
    let config: serde_json::Value = serde_json::from_str(runtime_config).ok()?;
    let sandbox = Url::parse(config.get("mcpAppSandboxOrigin")?.as_str()?).ok()?;
    let origin = Url::parse(origin).ok()?;
    if sandbox.scheme() != "https" || sandbox.host_str()? != origin.host_str()? {
        return None;
    }
    sandbox.port_or_known_default()
}

/// Whether the workspace window is created with the local proxy: when the
/// stored mode is the built-in Tailscale one, or nothing is stored yet (the
/// person may choose it in onboarding, and a window's proxy is fixed when it
/// is created). A stored plain or device mode gets no proxy.
pub fn main_window_proxied(stored_mode: Option<Mode>) -> bool {
    matches!(stored_mode, None | Some(Mode::Tailscale))
}

/// A read that could not reach the deployment in the built-in Tailscale mode
/// while the node needs a person (sign-in or approval) failed for that
/// reason: the proxy refuses every tailnet dial then. Anything else is left
/// as it is.
pub fn with_sign_in(error: ConnectError, mode: Mode, sign_in: SignIn) -> ConnectError {
    match (error.code, mode, sign_in) {
        (
            ConnectErrorCode::Unreachable,
            Mode::Tailscale,
            SignIn::NeedsLogin | SignIn::NeedsApproval,
        ) => ConnectError::new(ConnectErrorCode::TailscaleSignIn, error.detail),
        _ => error,
    }
}

/// The two validation reads, in order. Returns the runtime config text.
pub async fn validate<F: Fetch>(fetch: &F, origin: &str) -> Result<String, ConnectError> {
    let runtime_config = fetch_runtime_config(fetch, origin).await?;
    check_gateway(fetch, origin).await?;
    Ok(runtime_config)
}

fn origin_url(origin: &str) -> Result<Url, ConnectError> {
    Url::parse(origin)
        .map_err(|e| ConnectError::new(ConnectErrorCode::InvalidAddress, e.to_string()))
}

fn is_redirect(status: u16) -> bool {
    matches!(status, 301 | 302 | 303 | 307 | 308)
}

/// GETs `path` on `origin`, following redirects only while they stay on
/// exactly that origin. A redirect anywhere else is refused, not followed.
async fn get_on_origin<F: Fetch>(
    fetch: &F,
    origin: &str,
    path: &str,
    limit: usize,
    too_large: ConnectErrorCode,
) -> Result<Response, ConnectError> {
    let origin = origin_url(origin)?;
    let mut url = origin
        .join(path)
        .map_err(|e| ConnectError::new(ConnectErrorCode::InvalidAddress, e.to_string()))?;
    for _ in 0..=MAX_REDIRECTS {
        let response = match fetch.get(&url, limit).await {
            Ok(response) => response,
            Err(FetchFailure::Unreachable(detail)) => {
                return Err(ConnectError::new(ConnectErrorCode::Unreachable, detail))
            }
            Err(FetchFailure::TooLarge) => {
                return Err(ConnectError::new(
                    too_large,
                    format!("{path}: response larger than {limit} bytes"),
                ))
            }
        };
        let location = match (&response.location, is_redirect(response.status)) {
            (Some(location), true) => location.clone(),
            _ => return Ok(response),
        };
        let next = url.join(&location).map_err(|_| {
            ConnectError::new(
                ConnectErrorCode::RedirectRefused,
                format!("{path}: unreadable redirect location"),
            )
        })?;
        if !address::same_origin(&origin, &next) {
            return Err(ConnectError::new(
                ConnectErrorCode::RedirectRefused,
                format!(
                    "{path}: HTTP {} to another origin ({})",
                    response.status,
                    next.origin().ascii_serialization()
                ),
            ));
        }
        url = next;
    }
    Err(ConnectError::new(
        ConnectErrorCode::RedirectRefused,
        format!("{path}: more than {MAX_REDIRECTS} redirects"),
    ))
}

/// Fetches and validates `/runtime-config.json`; returns its text.
pub async fn fetch_runtime_config<F: Fetch>(
    fetch: &F,
    origin: &str,
) -> Result<String, ConnectError> {
    let response = get_on_origin(
        fetch,
        origin,
        RUNTIME_CONFIG_PATH,
        CONFIG_LIMIT,
        ConnectErrorCode::InvalidConfig,
    )
    .await?;
    match response.status {
        // A reverse proxy in front answers 421 to a host it does not serve.
        421 => Err(ConnectError::new(
            ConnectErrorCode::WrongHost,
            "runtime config: HTTP 421",
        )),
        200..=299 => validate_runtime_config(&response.body)
            .map_err(|detail| ConnectError::new(ConnectErrorCode::InvalidConfig, detail)),
        status => Err(ConnectError::new(
            ConnectErrorCode::InvalidConfig,
            format!("runtime config: HTTP {status}"),
        )),
    }
}

/// The gateway read. Success is a 2xx JSON object; 421 is the gateway's
/// "this host is not my public origin".
pub async fn check_gateway<F: Fetch>(fetch: &F, origin: &str) -> Result<(), ConnectError> {
    let response = get_on_origin(
        fetch,
        origin,
        GATEWAY_READ_PATH,
        GATEWAY_LIMIT,
        ConnectErrorCode::GatewayError,
    )
    .await?;
    match response.status {
        421 => Err(ConnectError::new(
            ConnectErrorCode::WrongHost,
            "gateway: HTTP 421",
        )),
        401 => Err(ConnectError::new(
            ConnectErrorCode::NoIdentity,
            "gateway: HTTP 401",
        )),
        403 => Err(ConnectError::new(
            ConnectErrorCode::NotOperator,
            "gateway: HTTP 403",
        )),
        200..=299 => match serde_json::from_slice::<serde_json::Value>(&response.body) {
            Ok(serde_json::Value::Object(_)) => Ok(()),
            _ => Err(ConnectError::new(
                ConnectErrorCode::GatewayError,
                "gateway: the answer is not a JSON object",
            )),
        },
        status => Err(ConnectError::new(
            ConnectErrorCode::GatewayError,
            format!("gateway: HTTP {status}"),
        )),
    }
}

/// The fields `publicConfigurationSchema` (`shared/runtime-config.ts`)
/// allows; it is `.strict()`, so any other key makes the config invalid.
const CONFIG_KEYS: &[&str] = &[
    "mode",
    "composerModelSelectorEnabled",
    "composerContextEnabled",
    "publicOrigins",
    "mcpAppSandboxOrigin",
    "mcpAppStableOrigins",
    "buildId",
];

/// A runtime config this app can use: the operator surface's public config
/// (`shared/runtime-config.ts`, `publicConfigurationSchema`) in `aos` mode.
/// `fixture` mode has no gateway, and a guest-surface config (`surface`) is
/// not the operator's. The origin values' own rules
/// (`isMcpAppPolicyOrigin`, `stableOriginsOf`) are left to the UI, which
/// parses the returned text with `parsePublicRuntimeConfiguration`.
pub fn validate_runtime_config(body: &[u8]) -> Result<String, String> {
    let text = std::str::from_utf8(body).map_err(|_| "runtime config is not UTF-8".to_string())?;
    let value: serde_json::Value =
        serde_json::from_str(text).map_err(|_| "runtime config is not JSON".to_string())?;
    let object = value
        .as_object()
        .ok_or("runtime config is not a JSON object")?;
    if let Some(key) = object.keys().find(|k| !CONFIG_KEYS.contains(&k.as_str())) {
        return Err(format!("runtime config has an unknown field {key:?}"));
    }
    match object.get("mode").and_then(|m| m.as_str()) {
        Some("aos") => {}
        Some("fixture") => {
            return Err("runtime config is in fixture mode, which has no gateway".into())
        }
        _ => return Err("runtime config has no usable mode".into()),
    }
    for key in ["composerModelSelectorEnabled", "composerContextEnabled"] {
        if object.get(key).is_some_and(|v| !v.is_boolean()) {
            return Err(format!("runtime config field {key} is not a boolean"));
        }
    }
    for key in ["mcpAppSandboxOrigin", "mcpAppStableOrigins", "buildId"] {
        if object.get(key).is_some_and(|v| !v.is_string()) {
            return Err(format!("runtime config field {key} is not a string"));
        }
    }
    if let Some(origins) = object.get("publicOrigins") {
        let ok = origins
            .as_array()
            .is_some_and(|a| !a.is_empty() && a.iter().all(|o| o.is_string()));
        if !ok {
            return Err("runtime config field publicOrigins is not a list of origins".into());
        }
    }
    Ok(text.to_string())
}

/// The stored-address file's body.
pub fn stored_file_body(origin: &str, mode: Mode) -> String {
    serde_json::json!({ "origin": origin, "mode": mode }).to_string()
}

/// The origin and mode in a stored-address file, re-validated (the file
/// lives outside the binary and could have been edited). A file without a
/// known mode is refused: the app shows onboarding again.
pub fn parse_stored_file(text: &str) -> Option<(String, Mode)> {
    let value: serde_json::Value = serde_json::from_str(text).ok()?;
    let origin = value.get("origin")?.as_str()?;
    let mode: Mode = serde_json::from_value(value.get("mode")?.clone()).ok()?;
    let canonical = address::parse_strict_https_origin(origin).ok()?;
    (canonical == origin).then_some((canonical, mode))
}

/// At launch: remember the stored origin and mode, if the file holds valid
/// ones. Nothing is granted until [`launch`] has read from it.
pub fn restore<H: Host>(host: &H, stored_file: Option<&str>) -> Option<(String, Mode)> {
    let (origin, mode) = parse_stored_file(stored_file?)?;
    host.remember(&origin, mode);
    Some((origin, mode))
}

/// At launch: the stored origin's runtime config, and only once it has been
/// read, the grant. A failure grants nothing and keeps the stored origin.
pub async fn launch<F: Fetch, H: Host>(
    fetch: &F,
    host: &H,
    origin: &str,
) -> Result<String, ConnectError> {
    let runtime_config = fetch_runtime_config(fetch, origin).await?;
    host.grant(origin).map_err(shell_failure)?;
    host.set_sandbox_port(sandbox_port(origin, &runtime_config));
    Ok(runtime_config)
}

#[cfg(test)]
pub(crate) mod fakes {
    //! A fake client and host, shared with `shell.rs`'s tests.
    use super::*;
    use std::{collections::HashMap, sync::Mutex};

    pub(crate) const ORIGIN: &str = "https://gateway.example";
    pub(crate) const CONFIG: &str = r#"{"mode":"aos","publicOrigins":["https://gateway.example","tauri://localhost"],"mcpAppSandboxOrigin":"https://sandbox.example","buildId":"b1"}"#;
    pub(crate) const RUNTIME: &str =
        r#"{"runtime":{"id":"r","name":"R"},"status":"ready","capabilities":{}}"#;

    pub(crate) fn ok(body: &str) -> Response {
        Response {
            status: 200,
            location: None,
            body: body.as_bytes().to_vec(),
        }
    }

    pub(crate) fn status(status: u16) -> Response {
        Response {
            status,
            location: None,
            body: Vec::new(),
        }
    }

    pub(crate) fn redirect(to: &str) -> Response {
        Response {
            status: 302,
            location: Some(to.into()),
            body: Vec::new(),
        }
    }

    /// Answers by full URL; anything unlisted is unreachable, and a URL
    /// given to [`FakeFetch::hang`] never answers. Records calls.
    #[derive(Default)]
    pub(crate) struct FakeFetch {
        answers: HashMap<String, Result<Response, FetchFailure>>,
        hanging: Vec<String>,
        calls: Mutex<Vec<String>>,
    }

    impl FakeFetch {
        pub(crate) fn with(mut self, url: &str, answer: Result<Response, FetchFailure>) -> Self {
            self.answers.insert(url.into(), answer);
            self
        }
        pub(crate) fn hang(mut self, url: &str) -> Self {
            self.hanging.push(url.into());
            self
        }
        pub(crate) fn healthy() -> Self {
            Self::default()
                .with(
                    "https://gateway.example/runtime-config.json",
                    Ok(ok(CONFIG)),
                )
                .with("https://gateway.example/api/v1/runtime", Ok(ok(RUNTIME)))
        }
        pub(crate) fn calls(&self) -> Vec<String> {
            self.calls.lock().unwrap().clone()
        }
    }

    impl Fetch for FakeFetch {
        fn get(
            &self,
            url: &Url,
            _limit: usize,
        ) -> impl Future<Output = Result<Response, FetchFailure>> + Send {
            self.calls.lock().unwrap().push(url.to_string());
            let hangs = self.hanging.iter().any(|h| h == url.as_str());
            let answer = self
                .answers
                .get(url.as_str())
                .cloned()
                .unwrap_or_else(|| Err(FetchFailure::Unreachable("no route".into())));
            async move {
                if hangs {
                    std::future::pending::<()>().await;
                }
                answer
            }
        }
    }

    #[derive(Default)]
    pub(crate) struct FakeHost {
        pub(crate) state: Mutex<AddressState>,
        pub(crate) persisted: Mutex<Option<String>>,
        /// Every value `set_validating` was given, in order.
        pub(crate) validations: Mutex<Vec<Option<String>>>,
        pub(crate) fail_grant: bool,
        pub(crate) fail_persist: bool,
    }

    impl FakeHost {
        pub(crate) fn granted(&self) -> Vec<String> {
            self.state.lock().unwrap().granted.clone()
        }
        pub(crate) fn stored(&self) -> Option<String> {
            self.state.lock().unwrap().stored.clone()
        }
        /// The origin in the written file.
        pub(crate) fn persisted(&self) -> Option<String> {
            self.persisted_file().map(|(origin, _)| origin)
        }
        pub(crate) fn persisted_file(&self) -> Option<(String, Mode)> {
            let body = self.persisted.lock().unwrap().clone()?;
            Some(parse_stored_file(&body).expect("the written file reads back"))
        }
        pub(crate) fn assert_untouched(&self) {
            assert!(self.granted().is_empty(), "granted {:?}", self.granted());
            assert_eq!(self.stored(), None, "stored");
            assert_eq!(self.persisted(), None, "persisted");
        }
    }

    impl Host for FakeHost {
        fn state(&self) -> AddressState {
            self.state.lock().unwrap().clone()
        }
        fn grant(&self, origin: &str) -> Result<(), String> {
            if self.fail_grant {
                return Err("grant failed".into());
            }
            let mut state = self.state.lock().unwrap();
            if !state.check_grant(origin)? {
                state.granted.push(origin.into());
            }
            Ok(())
        }
        fn persist(&self, origin: &str, mode: Mode) -> Result<(), String> {
            if self.fail_persist {
                return Err("disk full".into());
            }
            *self.persisted.lock().unwrap() = Some(stored_file_body(origin, mode));
            Ok(())
        }
        fn remember(&self, origin: &str, mode: Mode) {
            let mut state = self.state.lock().unwrap();
            state.stored = Some(origin.into());
            state.mode = Some(mode);
        }
        fn set_sandbox_port(&self, port: Option<u16>) {
            self.state.lock().unwrap().sandbox_port = port;
        }
        fn set_validating(&self, origin: Option<&str>) {
            self.validations
                .lock()
                .unwrap()
                .push(origin.map(str::to_owned));
            self.state.lock().unwrap().validating = origin.map(str::to_owned);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::fakes::*;
    use super::*;

    fn run(
        address: &str,
        fetch: &FakeFetch,
        host: &FakeHost,
    ) -> Result<ConnectResult, ConnectError> {
        tauri::async_runtime::block_on(connect(address, Mode::Address, fetch, host))
    }

    fn code(result: Result<ConnectResult, ConnectError>) -> ConnectErrorCode {
        result.expect_err("connect should refuse").code
    }

    #[test]
    fn success_grants_and_stores_exactly_that_origin() {
        let fetch = FakeFetch::healthy();
        let host = FakeHost::default();
        let result = run("https://GATEWAY.example/", &fetch, &host).unwrap();
        assert_eq!(result.origin, ORIGIN);
        assert_eq!(result.runtime_config, CONFIG);
        assert_eq!(host.granted(), vec![ORIGIN.to_string()]);
        assert_eq!(host.stored().as_deref(), Some(ORIGIN));
        assert_eq!(host.persisted().as_deref(), Some(ORIGIN));
        assert_eq!(
            fetch.calls(),
            vec![
                "https://gateway.example/runtime-config.json",
                "https://gateway.example/api/v1/runtime"
            ]
        );
    }

    #[test]
    fn bad_addresses_store_and_grant_nothing_and_send_nothing() {
        for address in [
            "http://gateway.example",
            "https://*",
            "https://*.example",
            "https://gateway.example/api",
            "https://user:pw@gateway.example",
            "https://user@gateway.example",
            "gateway.example",
        ] {
            let fetch = FakeFetch::healthy();
            let host = FakeHost::default();
            assert_eq!(
                code(run(address, &fetch, &host)),
                ConnectErrorCode::InvalidAddress,
                "{address}"
            );
            host.assert_untouched();
            assert!(
                fetch.calls().is_empty(),
                "{address} sent {:?}",
                fetch.calls()
            );
        }
    }

    #[test]
    fn failed_validation_stores_and_grants_nothing() {
        let config_url = "https://gateway.example/runtime-config.json";
        let gateway_url = "https://gateway.example/api/v1/runtime";
        let cases: Vec<(FakeFetch, ConnectErrorCode)> = vec![
            (FakeFetch::default(), ConnectErrorCode::Unreachable),
            (
                FakeFetch::healthy().with(config_url, Err(FetchFailure::Unreachable("tls".into()))),
                ConnectErrorCode::Unreachable,
            ),
            (
                FakeFetch::healthy().with(config_url, Ok(status(404))),
                ConnectErrorCode::InvalidConfig,
            ),
            (
                FakeFetch::healthy().with(config_url, Ok(ok("<html>"))),
                ConnectErrorCode::InvalidConfig,
            ),
            (
                FakeFetch::healthy().with(config_url, Ok(ok(r#"{"mode":"fixture"}"#))),
                ConnectErrorCode::InvalidConfig,
            ),
            (
                FakeFetch::healthy().with(config_url, Ok(ok(r#"{"surface":"guest"}"#))),
                ConnectErrorCode::InvalidConfig,
            ),
            (
                FakeFetch::healthy().with(config_url, Err(FetchFailure::TooLarge)),
                ConnectErrorCode::InvalidConfig,
            ),
            (
                FakeFetch::healthy().with(config_url, Ok(status(421))),
                ConnectErrorCode::WrongHost,
            ),
            (
                FakeFetch::healthy().with(gateway_url, Ok(status(421))),
                ConnectErrorCode::WrongHost,
            ),
            (
                FakeFetch::healthy().with(gateway_url, Ok(status(502))),
                ConnectErrorCode::GatewayError,
            ),
            (
                FakeFetch::healthy().with(gateway_url, Ok(status(404))),
                ConnectErrorCode::GatewayError,
            ),
            (
                FakeFetch::healthy().with(gateway_url, Ok(ok("ok"))),
                ConnectErrorCode::GatewayError,
            ),
            (
                FakeFetch::healthy().with(
                    gateway_url,
                    Err(FetchFailure::Unreachable("timeout".into())),
                ),
                ConnectErrorCode::Unreachable,
            ),
        ];
        for (index, (fetch, expected)) in cases.into_iter().enumerate() {
            let host = FakeHost::default();
            assert_eq!(code(run(ORIGIN, &fetch, &host)), expected, "case {index}");
            host.assert_untouched();
        }
    }

    #[test]
    fn gateway_error_names_the_status() {
        let fetch =
            FakeFetch::healthy().with("https://gateway.example/api/v1/runtime", Ok(status(503)));
        let error = run(ORIGIN, &fetch, &FakeHost::default()).unwrap_err();
        assert_eq!(error.code, ConnectErrorCode::GatewayError);
        assert!(error.detail.contains("503"), "{}", error.detail);
    }

    #[test]
    fn cross_host_redirect_is_refused_not_followed() {
        for (path, target) in [
            (
                "/runtime-config.json",
                "https://other.example/runtime-config.json",
            ),
            (
                "/runtime-config.json",
                "http://gateway.example/runtime-config.json",
            ),
            (
                "/runtime-config.json",
                "https://gateway.example:8443/runtime-config.json",
            ),
            ("/runtime-config.json", "//other.example/x"),
            ("/api/v1/runtime", "https://other.example/api/v1/runtime"),
            (
                "/api/v1/runtime",
                "https://sub.gateway.example/api/v1/runtime",
            ),
        ] {
            let fetch = FakeFetch::healthy()
                .with(&format!("{ORIGIN}{path}"), Ok(redirect(target)))
                // Would succeed if the shell followed the redirect.
                .with(target, Ok(ok(CONFIG)));
            let host = FakeHost::default();
            assert_eq!(
                code(run(ORIGIN, &fetch, &host)),
                ConnectErrorCode::RedirectRefused,
                "{path} -> {target}"
            );
            host.assert_untouched();
            assert!(
                !fetch
                    .calls()
                    .iter()
                    .any(|c| !c.starts_with("https://gateway.example/")),
                "followed {target}: {:?}",
                fetch.calls()
            );
        }
    }

    #[test]
    fn same_origin_redirect_is_followed_and_loops_end() {
        let fetch = FakeFetch::healthy()
            .with(
                "https://gateway.example/runtime-config.json",
                Ok(redirect("/config/v2.json")),
            )
            .with("https://gateway.example/config/v2.json", Ok(ok(CONFIG)));
        let host = FakeHost::default();
        assert!(run(ORIGIN, &fetch, &host).is_ok());
        assert_eq!(host.granted(), vec![ORIGIN.to_string()]);

        let looping = FakeFetch::healthy().with(
            "https://gateway.example/runtime-config.json",
            Ok(redirect("/runtime-config.json")),
        );
        let host = FakeHost::default();
        assert_eq!(
            code(run(ORIGIN, &looping, &host)),
            ConnectErrorCode::RedirectRefused
        );
        host.assert_untouched();
    }

    #[test]
    fn a_second_origin_in_one_run_is_refused() {
        let fetch = FakeFetch::healthy();
        let host = FakeHost::default();
        host.state
            .lock()
            .unwrap()
            .granted
            .push("https://old.example".into());
        let error = run(ORIGIN, &fetch, &host).unwrap_err();
        assert_eq!(error.code, ConnectErrorCode::RestartRequired);
        assert_eq!(host.granted(), vec!["https://old.example".to_string()]);
        assert!(fetch.calls().is_empty());

        // The same origin again re-validates (a retry after a launch error).
        let host = FakeHost::default();
        host.state.lock().unwrap().granted.push(ORIGIN.into());
        assert!(run(ORIGIN, &fetch, &host).is_ok());
    }

    #[test]
    fn after_forget_another_address_connects_and_the_forgotten_one_waits_for_a_restart() {
        let other = "https://other.example";
        let fetch = FakeFetch::healthy()
            .with(&format!("{other}/runtime-config.json"), Ok(ok(CONFIG)))
            .with(&format!("{other}/api/v1/runtime"), Ok(ok(RUNTIME)));
        let host = FakeHost::default();
        run(ORIGIN, &fetch, &host).expect("connect");

        let revoked = host.state.lock().unwrap().forget();
        assert_eq!(revoked, vec![ORIGIN.to_string()]);
        let state = host.state();
        assert_eq!(
            (state.stored, state.mode, state.granted),
            (None, None, Vec::new())
        );
        // Forgetting again revokes nothing new.
        assert!(host.state.lock().unwrap().forget().is_empty());

        assert_eq!(
            code(run(ORIGIN, &fetch, &host)),
            ConnectErrorCode::RestartRequired
        );
        assert!(host.granted().is_empty());

        run(other, &fetch, &host).expect("another address connects in the same run");
        assert_eq!(host.granted(), vec![other.to_string()]);
        assert_eq!(host.stored().as_deref(), Some(other));
    }

    #[test]
    fn a_launch_read_running_through_a_forget_never_grants() {
        // The stored origin was read at launch but not granted yet.
        let host = FakeHost::default();
        restore(&host, Some(&stored_file_body(ORIGIN, Mode::Address)));
        assert_eq!(
            host.state.lock().unwrap().forget(),
            vec![ORIGIN.to_string()]
        );
        assert_eq!(
            launch_with(&FakeFetch::healthy(), &host).map_err(|e| e.code),
            Err(ConnectErrorCode::ShellError)
        );
        assert!(host.granted().is_empty());
    }

    #[test]
    fn a_failed_persist_or_grant_leaves_nothing_granted() {
        let fetch = FakeFetch::healthy();
        // The file is written first; the next launch validates it again.
        let host = FakeHost {
            fail_grant: true,
            ..FakeHost::default()
        };
        assert!(run(ORIGIN, &fetch, &host).is_err());
        assert!(host.granted().is_empty());
        assert_eq!(host.stored(), None);
        assert_eq!(host.persisted().as_deref(), Some(ORIGIN));

        let host = FakeHost {
            fail_persist: true,
            ..FakeHost::default()
        };
        assert!(run(ORIGIN, &fetch, &host).is_err());
        host.assert_untouched();
    }

    #[test]
    fn socket_refuses_any_address_but_the_stored_one() {
        let state = AddressState {
            stored: Some("https://gateway.example:8443".into()),
            granted: vec!["https://gateway.example:8443".into()],
            ..AddressState::default()
        };
        assert!(state
            .socket_url("wss://gateway.example:8443/api/v1/acp")
            .is_ok());
        for bad in [
            "wss://other.example:8443/api/v1/acp",
            "wss://gateway.example/api/v1/acp",
            "ws://gateway.example:8443/api/v1/acp",
            "wss://gateway.example:8443@other.example/api/v1/acp",
        ] {
            assert!(state.socket_url(bad).is_err(), "accepted {bad}");
        }

        let nothing = AddressState::default();
        assert!(nothing
            .socket_url("wss://gateway.example/api/v1/acp")
            .is_err());

        let not_answered = AddressState {
            granted: Vec::new(),
            ..state.clone()
        };
        assert!(not_answered
            .socket_url("wss://gateway.example:8443/api/v1/acp")
            .is_err());

        let mut forgotten = state;
        forgotten.forget();
        assert!(forgotten
            .socket_url("wss://gateway.example:8443/api/v1/acp")
            .is_err());
    }

    #[test]
    fn runtime_config_rules() {
        assert!(validate_runtime_config(CONFIG.as_bytes()).is_ok());
        assert!(validate_runtime_config(br#"{"mode":"aos"}"#).is_ok());
        for bad in [
            &b""[..],
            b"[]",
            b"null",
            br#"{"mode":"aos","providerKey":"x"}"#,
            br#"{"mode":"other"}"#,
            br#"{"composerContextEnabled":true}"#,
            br#"{"mode":"aos","composerContextEnabled":"yes"}"#,
            br#"{"mode":"aos","publicOrigins":[]}"#,
            br#"{"mode":"aos","publicOrigins":"https://gateway.example"}"#,
            br#"{"mode":"aos","buildId":7}"#,
            br#"{"status":"unavailable","reason":"invalid-public-config"}"#,
            b"\xff\xfe",
        ] {
            assert!(
                validate_runtime_config(bad).is_err(),
                "accepted {:?}",
                String::from_utf8_lossy(bad)
            );
        }
    }

    #[test]
    fn restore_remembers_only_a_valid_stored_origin_and_grants_nothing() {
        let host = FakeHost::default();
        assert_eq!(
            restore(&host, Some(&stored_file_body(ORIGIN, Mode::Address))),
            Some((ORIGIN.to_string(), Mode::Address))
        );
        assert!(host.granted().is_empty(), "granted before any request");
        assert_eq!(host.stored().as_deref(), Some(ORIGIN));

        for bad in [
            None,
            Some("not json"),
            Some(r#"{"origin":"https://*"}"#),
            Some(r#"{"origin":"http://gateway.example"}"#),
            Some(r#"{"origin":"https://gateway.example/"}"#),
            Some(r#"{"origin":"https://gateway.example/path"}"#),
            Some(r#"{"other":"https://gateway.example"}"#),
            // The cut change: a file from before modes is refused.
            Some(r#"{"origin":"https://gateway.example"}"#),
            Some(r#"{"origin":"https://gateway.example","mode":"vpn"}"#),
            Some(r#"{"origin":"https://gateway.example","mode":null}"#),
        ] {
            let host = FakeHost::default();
            assert_eq!(restore(&host, bad), None, "{bad:?}");
            assert!(host.granted().is_empty());
            assert_eq!(host.stored(), None);
        }
    }

    fn launch_with(fetch: &FakeFetch, host: &FakeHost) -> Result<String, ConnectError> {
        tauri::async_runtime::block_on(launch(fetch, host, ORIGIN))
    }

    #[test]
    fn launch_grants_the_stored_origin_once_it_answered() {
        let host = FakeHost::default();
        restore(&host, Some(&stored_file_body(ORIGIN, Mode::Address)));
        assert_eq!(
            launch_with(&FakeFetch::healthy(), &host).as_deref(),
            Ok(CONFIG)
        );
        assert_eq!(host.granted(), vec![ORIGIN.to_string()]);
    }

    #[test]
    fn a_launch_never_grants_beside_another_granted_origin() {
        // A connect to another address granted it while the launch read ran.
        let host = FakeHost::default();
        restore(&host, Some(&stored_file_body(ORIGIN, Mode::Address)));
        host.state
            .lock()
            .unwrap()
            .granted
            .push("https://other.example".into());
        assert_eq!(
            launch_with(&FakeFetch::healthy(), &host).map_err(|e| e.code),
            Err(ConnectErrorCode::ShellError)
        );
        assert_eq!(host.granted(), vec!["https://other.example".to_string()]);
    }

    #[test]
    fn a_failed_launch_grants_nothing_and_keeps_the_address() {
        for fetch in [
            FakeFetch::default(),
            FakeFetch::default().with(
                "https://gateway.example/runtime-config.json",
                Ok(status(421)),
            ),
            FakeFetch::default().with(
                "https://gateway.example/runtime-config.json",
                Ok(ok(r#"{"mode":"fixture"}"#)),
            ),
        ] {
            let host = FakeHost::default();
            restore(&host, Some(&stored_file_body(ORIGIN, Mode::Address)));
            assert!(launch_with(&fetch, &host).is_err());
            assert!(host.granted().is_empty());
            assert_eq!(host.stored().as_deref(), Some(ORIGIN));
        }
    }

    #[test]
    fn an_unreachable_deployment_is_a_sign_in_only_when_the_built_in_node_needs_a_person() {
        let unreachable = || ConnectError::new(ConnectErrorCode::Unreachable, "could not connect");
        for sign_in in [SignIn::NeedsLogin, SignIn::NeedsApproval] {
            assert_eq!(
                with_sign_in(unreachable(), Mode::Tailscale, sign_in),
                ConnectError::new(ConnectErrorCode::TailscaleSignIn, "could not connect")
            );
        }
        // A running or starting node, another mode, or another failure stays.
        for sign_in in [
            SignIn::Running,
            SignIn::Starting,
            SignIn::Off,
            SignIn::Stopped,
        ] {
            assert_eq!(
                with_sign_in(unreachable(), Mode::Tailscale, sign_in),
                unreachable()
            );
        }
        for mode in [Mode::Device, Mode::Address] {
            assert_eq!(
                with_sign_in(unreachable(), mode, SignIn::NeedsLogin),
                unreachable()
            );
        }
        let wrong_host = ConnectError::new(ConnectErrorCode::WrongHost, "gateway: HTTP 421");
        assert_eq!(
            with_sign_in(wrong_host.clone(), Mode::Tailscale, SignIn::NeedsLogin),
            wrong_host
        );
    }

    #[test]
    fn error_codes_serialize_as_the_contract_spells_them() {
        let codes = [
            (ConnectErrorCode::InvalidAddress, "invalid_address"),
            (ConnectErrorCode::Unreachable, "unreachable"),
            (ConnectErrorCode::InvalidConfig, "invalid_config"),
            (ConnectErrorCode::RedirectRefused, "redirect_refused"),
            (ConnectErrorCode::WrongHost, "wrong_host"),
            (ConnectErrorCode::GatewayError, "gateway_error"),
            (ConnectErrorCode::RestartRequired, "restart_required"),
            (ConnectErrorCode::ShellError, "shell_error"),
            (ConnectErrorCode::NoIdentity, "no_identity"),
            (ConnectErrorCode::NotOperator, "not_operator"),
            (ConnectErrorCode::TailscaleSignIn, "tailscale_sign_in"),
        ];
        for (code, text) in codes {
            assert_eq!(serde_json::to_value(code).unwrap(), serde_json::json!(text));
        }
        let result = ConnectResult {
            origin: ORIGIN.into(),
            runtime_config: "{}".into(),
            mode: Mode::Tailscale,
            proxy_url: Some("http://127.0.0.1:49152".into()),
        };
        assert_eq!(
            serde_json::to_value(result).unwrap(),
            serde_json::json!({
                "origin": ORIGIN,
                "runtimeConfig": "{}",
                "mode": "tailscale",
                "proxyUrl": "http://127.0.0.1:49152"
            })
        );
        for (mode, text) in [
            (Mode::Tailscale, "tailscale"),
            (Mode::Device, "device"),
            (Mode::Address, "address"),
        ] {
            assert_eq!(serde_json::to_value(mode).unwrap(), serde_json::json!(text));
        }
    }

    #[test]
    fn the_gateway_refusing_the_identity_says_why() {
        let gateway_url = "https://gateway.example/api/v1/runtime";
        for (status_code, expected) in [
            (401, ConnectErrorCode::NoIdentity),
            (403, ConnectErrorCode::NotOperator),
        ] {
            let fetch = FakeFetch::healthy().with(gateway_url, Ok(status(status_code)));
            let host = FakeHost::default();
            assert_eq!(
                code(run(ORIGIN, &fetch, &host)),
                expected,
                "HTTP {status_code}"
            );
            host.assert_untouched();
        }
        // A 401 on the runtime config is no identity question: the web
        // server reads none.
        let fetch = FakeFetch::healthy().with(
            "https://gateway.example/runtime-config.json",
            Ok(status(401)),
        );
        assert_eq!(
            code(run(ORIGIN, &fetch, &FakeHost::default())),
            ConnectErrorCode::InvalidConfig
        );
    }

    const TAILNET: &str = "https://aos.tail1234.ts.net";

    fn tailnet_fetch() -> FakeFetch {
        FakeFetch::default()
            .with(
                "https://aos.tail1234.ts.net/runtime-config.json",
                Ok(ok(
                    r#"{"mode":"aos","mcpAppSandboxOrigin":"https://aos.tail1234.ts.net:8443"}"#,
                )),
            )
            .with(
                "https://aos.tail1234.ts.net/api/v1/runtime",
                Ok(ok(RUNTIME)),
            )
    }

    fn proxied_host() -> FakeHost {
        let host = FakeHost::default();
        host.state.lock().unwrap().proxied = true;
        host
    }

    #[test]
    fn a_tailscale_connect_validates_over_the_tailnet_then_routes_the_stored_gateway() {
        let host = proxied_host();
        let result = tauri::async_runtime::block_on(connect(
            TAILNET,
            Mode::Tailscale,
            &tailnet_fetch(),
            &host,
        ))
        .unwrap();
        assert_eq!(result.mode, Mode::Tailscale);
        assert_eq!(
            host.validations.lock().unwrap().as_slice(),
            [Some(TAILNET.to_string()), None],
            "validation was not routed over the tailnet, or not cleared"
        );
        assert_eq!(
            host.persisted_file(),
            Some((TAILNET.to_string(), Mode::Tailscale))
        );
        let state = host.state();
        assert_eq!(state.sandbox_port, Some(8443));
        assert_eq!(state.policy(), Policy::new(Some(TAILNET), Some(8443), None));
        assert!(state.uses_proxy());
    }

    #[test]
    fn a_failed_tailscale_validation_clears_the_route_and_stores_nothing() {
        let host = proxied_host();
        let fetch = tailnet_fetch().with(
            "https://aos.tail1234.ts.net/api/v1/runtime",
            Ok(status(403)),
        );
        let error =
            tauri::async_runtime::block_on(connect(TAILNET, Mode::Tailscale, &fetch, &host))
                .unwrap_err();
        assert_eq!(error.code, ConnectErrorCode::NotOperator);
        host.assert_untouched();
        assert_eq!(host.state().validating, None);
        assert_eq!(host.state().policy(), Policy::default());
    }

    #[test]
    fn plain_and_device_modes_route_nothing_over_the_tailnet() {
        for mode in [Mode::Address, Mode::Device] {
            let host = proxied_host();
            tauri::async_runtime::block_on(connect(TAILNET, mode, &tailnet_fetch(), &host))
                .unwrap();
            assert!(
                host.validations.lock().unwrap().iter().all(Option::is_none),
                "{mode:?}"
            );
            assert_eq!(host.state().policy(), Policy::default(), "{mode:?}");
            assert!(!host.state().uses_proxy());
        }
    }

    #[test]
    fn tailscale_mode_needs_a_window_opened_with_the_proxy() {
        let host = FakeHost::default();
        let fetch = tailnet_fetch();
        let error =
            tauri::async_runtime::block_on(connect(TAILNET, Mode::Tailscale, &fetch, &host))
                .unwrap_err();
        assert_eq!(error.code, ConnectErrorCode::RestartRequired);
        assert!(fetch.calls().is_empty());
        host.assert_untouched();
    }

    #[test]
    fn only_a_stored_tailscale_mode_or_none_opens_the_window_with_the_proxy() {
        assert!(main_window_proxied(None));
        assert!(main_window_proxied(Some(Mode::Tailscale)));
        assert!(!main_window_proxied(Some(Mode::Address)));
        assert!(!main_window_proxied(Some(Mode::Device)));
    }

    #[test]
    fn the_sandbox_port_counts_only_on_the_gateway_host() {
        let config =
            |sandbox: &str| format!(r#"{{"mode":"aos","mcpAppSandboxOrigin":"{sandbox}"}}"#);
        assert_eq!(
            sandbox_port(TAILNET, &config("https://aos.tail1234.ts.net:8443")),
            Some(8443)
        );
        assert_eq!(
            sandbox_port(TAILNET, &config("https://sandbox.example.com")),
            None
        );
        assert_eq!(
            sandbox_port(TAILNET, &config("http://aos.tail1234.ts.net:8443")),
            None
        );
        assert_eq!(sandbox_port(TAILNET, r#"{"mode":"aos"}"#), None);
    }
}
