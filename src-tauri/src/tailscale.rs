//! Tailscale in the app: the built-in node (libtailscale, linked by
//! `build.rs`), what the shell reads from its status, which online peers are
//! Harness Gateways, whether the device has its own Tailscale connection, and
//! on macOS the server list of the device's Tailscale app.
//!
//! A gateway needs no tag: the app asks each online peer for
//! `/api/v1/healthz` ([`find_gateways`]), and a peer that answers as
//! harness-gw is one.
//!
//! The node sits behind [`Node`], so everything above the C calls (status,
//! servers, sign-in state, waiting for the node to run) is tested with a fake,
//! and the probe is generic over [`Fetch`].
//! Its state (machine and node keys) lives under the app data directory, in a
//! directory only this user can enter, its files 0600.

use std::{
    net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, TcpStream},
    os::unix::net::UnixStream,
    path::{Path, PathBuf},
    sync::Mutex,
    time::{Duration, Instant},
};

use base64::Engine;
use http_body_util::{BodyExt, Full, LengthLimitError, Limited};
use hyper::{
    body::Bytes,
    client::conn::http1,
    header::{AUTHORIZATION, CONTENT_LENGTH, CONTENT_TYPE, HOST},
    http::request,
    Request, Version,
};
use hyper_util::rt::TokioIo;
use serde::Serialize;
use tokio::io::{AsyncRead, AsyncWrite};
use url::Url;

use crate::connect::{Fetch, Response};

/// What the app asks each online peer to learn whether it is a gateway.
pub const HEALTH_PATH: &str = "/api/v1/healthz";
/// The `service` a gateway's health answer names.
pub const GATEWAY_SERVICE: &str = "harness-gw";
/// How long one peer has to answer the health probe.
pub const PROBE_TIMEOUT: Duration = Duration::from_secs(2);
/// The largest health answer read.
const HEALTH_LIMIT: usize = 64 * 1024;
/// The state directory's name under the app data directory.
pub const STATE_DIR: &str = "tailscale";
/// What every default node name ends with.
const NAME_SUFFIX: &str = "-aos-app";
/// The longest DNS label.
const LABEL_MAX: usize = 63;
/// The node's name when the device's host name leaves nothing to use.
pub const FALLBACK_NAME: &str = "aos-app";
/// How long a tailnet dial waits for a starting node.
pub const RUNNING_WAIT: Duration = Duration::from_secs(15);
/// How long one LocalAPI answer may take.
const LOCAL_API_TIMEOUT: Duration = Duration::from_secs(10);
/// How long a sign-out waits for the coordination server to take the logout.
const LOGOUT_TIMEOUT: Duration = Duration::from_secs(5);

/// `TailscaleSignIn` in `src/host/shell-contract.ts`: the built-in node's
/// state, from tsnet's `BackendState`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SignIn {
    /// Not started in this run, or signed out.
    Off,
    Starting,
    /// Waiting for someone to open `signInUrl`.
    NeedsLogin,
    /// Signed in; a tailnet admin must approve the device.
    NeedsApproval,
    Running,
    Stopped,
}

/// `TailnetServer` in `src/host/shell-contract.ts`: one online node.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TailnetServer {
    /// The MagicDNS name, without the trailing dot (`aos.tail1234.ts.net`).
    pub name: String,
    pub host_name: String,
    /// Answered the health probe as harness-gw ([`find_gateways`]).
    pub gateway: bool,
    pub os: String,
}

/// `TailscaleStatus` in `src/host/shell-contract.ts`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TailscaleStatus {
    pub sign_in: SignIn,
    /// The URL to open to sign in, while `sign_in` is `needs_login`.
    pub sign_in_url: Option<String>,
    /// The signed-in login (`dana@example.com`).
    pub login: Option<String>,
    /// Online nodes by name; after [`find_gateways`], gateways first, then
    /// the others, each by name.
    pub servers: Vec<TailnetServer>,
}

impl TailscaleStatus {
    pub fn off() -> Self {
        Self {
            sign_in: SignIn::Off,
            sign_in_url: None,
            login: None,
            servers: Vec::new(),
        }
    }
}

/// A name made into a node name by the gateway's rule (harness-gw
/// `defaultNodeName`) with this app's suffix: apostrophes (`'` and `’`)
/// dropped, so `Dana’s` is `danas`; then the first DNS label, lowercased,
/// every character outside `[a-z0-9-]` a `-`, cut short so the name with
/// `-aos-app` fits one DNS label, no `-` at either end. A name that leaves
/// nothing is `aos-app`.
pub fn default_node_name(device_name: &str) -> String {
    let device_name: String = device_name
        .chars()
        .filter(|c| !matches!(c, '\'' | '\u{2019}'))
        .collect();
    let first = device_name.split('.').next().unwrap_or("");
    let label: String = first
        .chars()
        .map(|c| match c.to_ascii_lowercase() {
            c @ ('a'..='z' | '0'..='9' | '-') => c,
            _ => '-',
        })
        .take(LABEL_MAX - NAME_SUFFIX.len())
        .collect();
    let label = label.trim_matches('-');
    if label.is_empty() {
        FALLBACK_NAME.to_owned()
    } else {
        format!("{label}{NAME_SUFFIX}")
    }
}

/// Whether `name` is a node name the operator may set: one DNS label, 1 to 63
/// of `[a-z0-9-]`, no `-` at either end.
pub fn valid_node_name(name: &str) -> bool {
    (1..=LABEL_MAX).contains(&name.len())
        && !name.starts_with('-')
        && !name.ends_with('-')
        && name
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

/// The operator's node name in the stored preferences (`{"nodeName": ...}`),
/// when the text holds a valid one.
pub fn stored_node_name(text: Option<&str>) -> Option<String> {
    let value: serde_json::Value = serde_json::from_str(text?).ok()?;
    let name = value.get("nodeName")?.as_str()?;
    valid_node_name(name).then(|| name.to_owned())
}

/// The stored preferences' text for the operator's node name, or none.
pub fn node_name_file_body(name: Option<&str>) -> String {
    serde_json::json!({ "nodeName": name }).to_string()
}

/// The host name a device name is made from: the system host name, except
/// where the system names no device (`localhost`, as iOS answers apps),
/// where `fallback` stands in.
pub fn device_host_name_or(system: &str, fallback: &str) -> String {
    let first = system.split('.').next().unwrap_or("").trim();
    if first.is_empty() || first.eq_ignore_ascii_case("localhost") {
        fallback.to_owned()
    } else {
        system.to_owned()
    }
}

/// The built-in node's name on the tailnet when the operator set none: the
/// device name the person gave it (`device_name`; the Mac's Computer Name),
/// or, when there is none or it leaves nothing, the host name, then
/// `aos-app` ([`default_node_name`]).
pub fn default_node_name_from(device_name: Option<&str>, host_name: &str) -> String {
    device_name
        .map(default_node_name)
        .filter(|name| name != FALLBACK_NAME)
        .unwrap_or_else(|| default_node_name(host_name))
}

/// This device's default node name ([`default_node_name_from`]).
pub fn device_default_node_name() -> String {
    default_node_name_from(device_name().as_deref(), &device_host_name())
}

/// The device name the person set: on macOS the Computer Name (System
/// Settings › General › About), from `SCDynamicStoreCopyComputerName`.
#[cfg(target_os = "macos")]
pub fn device_name() -> Option<String> {
    use std::ffi::{c_char, c_void, CStr};
    type CFStringRef = *const c_void;
    const UTF8: u32 = 0x0800_0100; // kCFStringEncodingUTF8
    #[link(name = "SystemConfiguration", kind = "framework")]
    extern "C" {
        fn SCDynamicStoreCopyComputerName(store: *const c_void, encoding: *mut u32) -> CFStringRef;
    }
    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFStringGetCString(
            string: CFStringRef,
            buffer: *mut c_char,
            size: isize,
            encoding: u32,
        ) -> u8;
        fn CFRelease(value: *const c_void);
    }
    // SAFETY: a null store asks the system store; the answer is null or a
    // CFString this function owns and releases. The buffer is writable for
    // its length and CFStringGetCString NUL-terminates on success.
    unsafe {
        let name = SCDynamicStoreCopyComputerName(std::ptr::null(), std::ptr::null_mut());
        if name.is_null() {
            return None;
        }
        let mut buf = [0 as c_char; 1024];
        let read = CFStringGetCString(name, buf.as_mut_ptr(), buf.len() as isize, UTF8);
        CFRelease(name);
        (read != 0)
            .then(|| CStr::from_ptr(buf.as_ptr()).to_string_lossy().into_owned())
            .filter(|name| !name.trim().is_empty())
    }
}

/// The device name the person set: on iOS `UIDevice.name`, read on the main
/// thread at launch ([`remember_device_name`]). Without Apple's
/// user-assigned-device-name entitlement iOS answers the model (`iPhone`).
#[cfg(target_os = "ios")]
pub fn device_name() -> Option<String> {
    DEVICE_NAME.get().cloned().flatten()
}

#[cfg(target_os = "ios")]
static DEVICE_NAME: std::sync::OnceLock<Option<String>> = std::sync::OnceLock::new();

/// Keeps the device name for [`device_name`]; UIKit answers it only on the
/// main thread, so the shell reads it there at launch.
#[cfg(target_os = "ios")]
pub fn remember_device_name(name: Option<String>) {
    let _ = DEVICE_NAME.set(name.filter(|n| !n.trim().is_empty()));
}

/// This device's host name (`gethostname`): the Mac's local host name
/// (`Danas-MacBook-Pro.local`); iOS answers apps no device name, so an
/// iPhone is `iphone`.
pub fn device_host_name() -> String {
    let mut buf = [0u8; 256];
    // SAFETY: buf is writable for its length; gethostname NUL-terminates
    // within it on success (the last byte is kept for that below).
    let system = if unsafe { libc::gethostname(buf.as_mut_ptr().cast(), buf.len() - 1) } == 0 {
        let end = buf.iter().position(|&b| b == 0).unwrap_or(buf.len());
        String::from_utf8_lossy(&buf[..end]).into_owned()
    } else {
        String::new()
    };
    device_host_name_or(
        &system,
        if cfg!(target_os = "ios") {
            "iphone"
        } else {
            "mac"
        },
    )
}

/// Whether a running node took a new name, or takes it when it next starts.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum NameApplied {
    /// In effect: the running node took it, or the node is not started and
    /// starts with it.
    Now,
    /// The running node could not take it; it does when the app restarts.
    AfterRestart,
}

fn sign_in_of(backend_state: &str) -> SignIn {
    match backend_state {
        "Running" => SignIn::Running,
        "NeedsLogin" => SignIn::NeedsLogin,
        "NeedsMachineAuth" => SignIn::NeedsApproval,
        "Stopped" => SignIn::Stopped,
        // "NoState", "Starting", "InUseOtherUser" and anything newer.
        _ => SignIn::Starting,
    }
}

fn text(value: &serde_json::Value, key: &str) -> Option<String> {
    value
        .get(key)
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
}

/// Reads the JSON of `ipnstate.Status` (`tailscale_status_json`, and the
/// LocalAPI's `/localapi/v0/status`).
pub fn parse_status(json: &str) -> Result<TailscaleStatus, String> {
    let status: serde_json::Value =
        serde_json::from_str(json).map_err(|e| format!("tailscale status is not JSON: {e}"))?;
    let sign_in = sign_in_of(
        status
            .get("BackendState")
            .and_then(|v| v.as_str())
            .unwrap_or(""),
    );
    let sign_in_url = match sign_in {
        SignIn::NeedsLogin => text(&status, "AuthURL"),
        _ => None,
    };
    let login = status
        .get("Self")
        .and_then(|me| me.get("UserID"))
        .and_then(|id| id.as_i64())
        .and_then(|id| status.get("User")?.get(id.to_string()))
        .and_then(|user| text(user, "LoginName"));
    let mut servers: Vec<TailnetServer> = status
        .get("Peer")
        .and_then(|p| p.as_object())
        .map(|peers| {
            peers
                .values()
                .filter(|peer| peer.get("Online").and_then(|v| v.as_bool()) == Some(true))
                .filter_map(|peer| {
                    let name = text(peer, "DNSName")?
                        .trim_end_matches('.')
                        .to_ascii_lowercase();
                    if name.is_empty() {
                        return None;
                    }
                    Some(TailnetServer {
                        name,
                        host_name: text(peer, "HostName").unwrap_or_default(),
                        gateway: false,
                        os: text(peer, "OS").unwrap_or_default(),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    servers.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(TailscaleStatus {
        sign_in,
        sign_in_url,
        login,
        servers,
    })
}

/// Whether a health answer is a gateway's: 200 with a JSON object whose
/// `service` is [`GATEWAY_SERVICE`].
pub fn is_gateway_health(response: &Response) -> bool {
    response.status == 200
        && serde_json::from_slice::<serde_json::Value>(&response.body)
            .ok()
            .and_then(|v| {
                v.get("service")
                    .and_then(|s| s.as_str())
                    .map(|s| s == GATEWAY_SERVICE)
            })
            .unwrap_or(false)
}

/// Asks `https://<name>/api/v1/healthz`, waiting at most `timeout`. A refusal,
/// a timeout, a TLS failure (no certificate) or any other answer is no
/// gateway.
pub async fn probe_gateway<F: Fetch>(fetch: &F, name: &str, timeout: Duration) -> bool {
    let Ok(url) = Url::parse(&format!("https://{name}{HEALTH_PATH}")) else {
        return false;
    };
    matches!(
        tokio::time::timeout(timeout, fetch.get(&url, HEALTH_LIMIT)).await,
        Ok(Ok(response)) if is_gateway_health(&response)
    )
}

/// Probes every listed (online) node at once, each for at most `timeout`,
/// marks the gateways, and orders them first, each group by name.
pub async fn find_gateways<F: Fetch>(
    fetch: &F,
    mut status: TailscaleStatus,
    timeout: Duration,
) -> TailscaleStatus {
    let answers = futures_util::future::join_all(
        status
            .servers
            .iter()
            .map(|server| probe_gateway(fetch, &server.name, timeout)),
    )
    .await;
    for (server, gateway) in status.servers.iter_mut().zip(answers) {
        server.gateway = gateway;
    }
    status
        .servers
        .sort_by(|a, b| b.gateway.cmp(&a.gateway).then_with(|| a.name.cmp(&b.name)));
    status
}

/// Whether `ip` is a Tailscale address: `100.64.0.0/10` (CGNAT, which
/// Tailscale assigns from) or `fd7a:115c:a1e0::/48`.
pub fn is_tailscale_address(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let [a, b, ..] = v4.octets();
            a == 100 && (64..128).contains(&b)
        }
        IpAddr::V6(v6) => {
            let s = v6.segments();
            s[0] == 0xfd7a && s[1] == 0x115c && s[2] == 0xa1e0
        }
    }
}

/// Whether the device has its own Tailscale connection: one of its
/// addresses is a Tailscale address.
pub fn device_has_tailscale(addresses: impl IntoIterator<Item = IpAddr>) -> bool {
    addresses.into_iter().any(is_tailscale_address)
}

/// The device's interface addresses (`getifaddrs`).
pub fn local_addresses() -> Vec<IpAddr> {
    let mut found = Vec::new();
    let mut list: *mut libc::ifaddrs = std::ptr::null_mut();
    // SAFETY: getifaddrs fills `list` with a linked list that freeifaddrs
    // releases; each `ifa_addr` is null or points at a sockaddr of the
    // family it names.
    unsafe {
        if libc::getifaddrs(&mut list) != 0 {
            return found;
        }
        let mut entry = list;
        while !entry.is_null() {
            let address = (*entry).ifa_addr;
            if !address.is_null() {
                match i32::from((*address).sa_family) {
                    libc::AF_INET => {
                        let v4 = &*(address as *const libc::sockaddr_in);
                        found.push(IpAddr::V4(Ipv4Addr::from(u32::from_be(v4.sin_addr.s_addr))));
                    }
                    libc::AF_INET6 => {
                        let v6 = &*(address as *const libc::sockaddr_in6);
                        found.push(IpAddr::V6(Ipv6Addr::from(v6.sin6_addr.s6_addr)));
                    }
                    _ => {}
                }
            }
            entry = (*entry).ifa_next;
        }
        libc::freeifaddrs(list);
    }
    found
}

/// The address and credential of a node's local HTTP server
/// (`tailscale_loopback`), which serves its LocalAPI.
#[derive(Clone, Debug)]
pub struct LocalApi {
    pub address: SocketAddr,
    pub credential: String,
}

/// The built-in node, as the C library offers it.
pub trait Node: Send + Sync {
    /// Creates the node with its state in `dir` and starts it; returns at
    /// once, before it is signed in.
    fn start(&self, dir: &Path, hostname: &str) -> Result<(), String>;
    fn started(&self) -> bool;
    /// `ipnstate.Status` as JSON.
    fn status_json(&self) -> Result<String, String>;
    /// A TCP connection to `host:port` over the tailnet. Blocks.
    fn dial(&self, address: &str) -> Result<UnixStream, String>;
    fn local_api(&self) -> Result<LocalApi, String>;
    /// Shuts the node down; it can be started again.
    fn close(&self);
}

/// The built-in node and its state directory.
pub struct Tailnet {
    node: Box<dyn Node>,
    state_dir: Mutex<Option<PathBuf>>,
    /// A fresh sign-in URL was asked for in this episode of `NeedsLogin`
    /// ([`Self::status`]); cleared once the node leaves it.
    login_requested: Mutex<bool>,
}

impl Tailnet {
    pub fn new(node: Box<dyn Node>) -> Self {
        Self {
            node,
            state_dir: Mutex::new(None),
            login_requested: Mutex::new(false),
        }
    }

    fn dir(&self) -> std::sync::MutexGuard<'_, Option<PathBuf>> {
        self.state_dir.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Starts the node with its state in `<app data>/tailscale`, named
    /// `name` on the tailnet. Does nothing once started.
    pub fn start(&self, app_data: &Path, name: &str) -> Result<(), String> {
        if self.node.started() {
            return Ok(());
        }
        let dir = app_data.join(STATE_DIR);
        create_private_dir(&dir)?;
        self.node.start(&dir, name)?;
        restrict_state(&dir)?;
        *self.dir() = Some(dir);
        Ok(())
    }

    pub fn status(&self) -> TailscaleStatus {
        if !self.node.started() {
            return TailscaleStatus::off();
        }
        if let Some(dir) = self.dir().as_deref() {
            let _ = restrict_state(dir);
        }
        let status = match self.node.status_json().and_then(|json| parse_status(&json)) {
            Ok(status) => status,
            Err(_) => TailscaleStatus {
                sign_in: SignIn::Starting,
                ..TailscaleStatus::off()
            },
        };
        self.ask_for_sign_in_url(&status);
        status
    }

    /// tsnet asks the coordination server for a sign-in URL only when it
    /// starts (`tsnet.Server.start` calls `StartLoginInteractive`), so a node
    /// that falls to `NeedsLogin` later (removed from the tailnet, its key
    /// expired) reports no URL. Once per such episode this asks for one, as
    /// `tailscale login` does (the LocalAPI's `login-interactive`); the URL
    /// shows in a later status. A request that fails is asked again on the
    /// next status read; one that another read is already making is not.
    fn ask_for_sign_in_url(&self, status: &TailscaleStatus) {
        let mut requested = match self.login_requested.try_lock() {
            Ok(guard) => guard,
            Err(std::sync::TryLockError::Poisoned(e)) => e.into_inner(),
            Err(std::sync::TryLockError::WouldBlock) => return,
        };
        if status.sign_in != SignIn::NeedsLogin {
            *requested = false;
            return;
        }
        if *requested || status.sign_in_url.is_some() {
            return;
        }
        let asked = self.node.local_api().and_then(|api| {
            local_api_request(
                &api.address,
                "POST",
                "/localapi/v0/login-interactive",
                &api.credential,
                true,
                &[],
                LOCAL_API_TIMEOUT,
            )
        });
        *requested = matches!(asked, Ok((200..=299, _)));
    }

    /// Waits until the node runs, up to `wait`; refuses at once when it is
    /// not started or needs a person (sign-in, approval).
    pub fn wait_running(&self, wait: Duration, poll: Duration) -> Result<(), String> {
        let deadline = Instant::now() + wait;
        loop {
            match self.status().sign_in {
                SignIn::Running => return Ok(()),
                SignIn::Off => return Err("Tailscale is not started".into()),
                SignIn::NeedsLogin => return Err("Tailscale needs sign-in".into()),
                SignIn::NeedsApproval => {
                    return Err("Tailscale is waiting for the device to be approved".into())
                }
                SignIn::Stopped => return Err("Tailscale is stopped".into()),
                SignIn::Starting if Instant::now() >= deadline => {
                    return Err("Tailscale did not start in time".into())
                }
                SignIn::Starting => std::thread::sleep(poll),
            }
        }
    }

    /// `host:port` over the tailnet, once the node runs. Blocks.
    pub fn dial(&self, host: &str, port: u16) -> Result<UnixStream, String> {
        self.wait_running(RUNNING_WAIT, Duration::from_millis(250))?;
        self.node.dial(&format!("{host}:{port}"))
    }

    /// Renames the running node on its tailnet: the LocalAPI's prefs edit
    /// (`Hostname`, as `tailscale set --hostname` sends it), which the node
    /// reports to the coordination server at once. A node that is not
    /// started takes `name` when it starts ([`Self::start`]). Never signs the
    /// node out.
    pub fn rename(&self, name: &str) -> NameApplied {
        if !self.node.started() {
            return NameApplied::Now;
        }
        let body = serde_json::json!({ "Hostname": name, "HostnameSet": true }).to_string();
        let renamed = self.node.local_api().and_then(|api| {
            local_api_request(
                &api.address,
                "PATCH",
                "/localapi/v0/prefs",
                &api.credential,
                true,
                body.as_bytes(),
                LOCAL_API_TIMEOUT,
            )
        });
        match renamed {
            Ok((200, _)) => NameApplied::Now,
            _ => NameApplied::AfterRestart,
        }
    }

    /// Signs the node out of its tailnet, shuts it down, and deletes its
    /// state, so the next start asks for a sign-in again. The sign-out is the
    /// LocalAPI's logout (as `tailscale logout`), which expires the node's key
    /// at the coordination server; it is waited for at most
    /// [`LOGOUT_TIMEOUT`], so a sign-out without a network still completes
    /// here. The device stays in the tailnet's machine list, expired, until
    /// an admin removes it. Answers whether the coordination server took the
    /// logout.
    pub fn sign_out(&self, app_data: &Path) -> Result<bool, String> {
        let mut logged_out = false;
        if self.node.started() {
            if let Ok(api) = self.node.local_api() {
                logged_out = matches!(
                    local_api_request(
                        &api.address,
                        "POST",
                        "/localapi/v0/logout",
                        &api.credential,
                        true,
                        &[],
                        LOGOUT_TIMEOUT,
                    ),
                    Ok((200..=299, _))
                );
            }
            self.node.close();
        }
        *self.dir() = None;
        match std::fs::remove_dir_all(app_data.join(STATE_DIR)) {
            Ok(()) => Ok(logged_out),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(logged_out),
            Err(e) => Err(format!("could not delete the Tailscale state: {e}")),
        }
    }
}

/// Creates `dir` (and its parents) and makes it 0700.
pub fn create_private_dir(dir: &Path) -> Result<(), String> {
    use std::os::unix::fs::PermissionsExt;
    std::fs::create_dir_all(dir).map_err(|e| format!("create {}: {e}", dir.display()))?;
    std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))
        .map_err(|e| format!("restrict {}: {e}", dir.display()))
}

/// Makes the state directory 0700 and every file in it 0600.
pub fn restrict_state(dir: &Path) -> Result<(), String> {
    use std::os::unix::fs::PermissionsExt;
    create_private_dir(dir)?;
    let entries = std::fs::read_dir(dir).map_err(|e| format!("read {}: {e}", dir.display()))?;
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = std::fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.is_file() && meta.permissions().mode() & 0o777 != 0o600 {
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600))
                .map_err(|e| format!("restrict {}: {e}", path.display()))?;
        } else if meta.is_dir() {
            restrict_state(&path)?;
        }
    }
    Ok(())
}

/// One LocalAPI request, with the credential as the basic-auth password and
/// `body` as JSON. The answer may take at most `timeout`. Returns the status
/// and body. Blocks, so it must not run on an async thread.
fn local_api_request(
    address: &SocketAddr,
    method: &str,
    path: &str,
    credential: &str,
    tsnet: bool,
    body: &[u8],
    timeout: Duration,
) -> Result<(u16, Vec<u8>), String> {
    const LIMIT: usize = 8 * 1024 * 1024;
    let stream =
        TcpStream::connect_timeout(address, Duration::from_secs(2)).map_err(|e| e.to_string())?;
    stream.set_nonblocking(true).map_err(|e| e.to_string())?;
    let auth = base64::engine::general_purpose::STANDARD.encode(format!(":{credential}"));
    let mut request = Request::builder()
        .method(method)
        .uri(path)
        .header(HOST, "local-tailscaled.sock")
        .header(AUTHORIZATION, format!("Basic {auth}"));
    // tsnet's loopback server wants `Sec-Tailscale`; tailscaled's own
    // LocalAPI is reached by the name its client uses.
    if tsnet {
        request = request.header("Sec-Tailscale", "localapi");
    }
    if !body.is_empty() {
        request = request.header(CONTENT_TYPE, "application/json");
    }
    let exchange = async {
        let stream = tokio::net::TcpStream::from_std(stream)?;
        http_exchange(stream, request, body.to_vec(), LIMIT).await
    };
    tauri::async_runtime::block_on(async { tokio::time::timeout(timeout, exchange).await })
        .map_err(|_| "the LocalAPI did not answer")?
        .map_err(|e| {
            if e.is::<LengthLimitError>() {
                "LocalAPI answer too large".into()
            } else {
                e.to_string()
            }
        })
}

/// Sends one HTTP/1.0 request over `stream` and returns the answer's status
/// and body. A body over `limit`, or cut off before its length, is an error.
pub(crate) async fn http_exchange(
    stream: impl AsyncRead + AsyncWrite + Unpin,
    request: request::Builder,
    body: Vec<u8>,
    limit: usize,
) -> Result<(u16, Vec<u8>), Box<dyn std::error::Error + Send + Sync>> {
    let request = request
        .version(Version::HTTP_10)
        .header(CONTENT_LENGTH, body.len())
        .body(Full::<Bytes>::from(body))?;
    let (mut sender, connection) = http1::Builder::new()
        .title_case_headers(true)
        .handshake(TokioIo::new(stream))
        .await?;
    let asked = async move {
        let answer = sender.send_request(request).await?;
        let status = answer.status().as_u16();
        let body = Limited::new(answer.into_body(), limit).collect().await?;
        Ok((status, body.to_bytes().to_vec()))
    };
    // The connection's own errors reach `asked` too.
    tokio::join!(asked, connection).0
}

/// The port and token of the macOS Tailscale app's LocalAPI, from `lsof`
/// output (`-F`): the App Store app holds open a file named
/// `sameuserproof-<port>-<token>` in its group container.
pub fn parse_lsof_proof(output: &str) -> Option<(u16, String)> {
    const MARKER: &str = ".tailscale.ipn.macos/sameuserproof-";
    output.lines().find_map(|line| {
        let (_, after) = line.split_once(MARKER)?;
        let (port, token) = after.split_once('-')?;
        let token = token.trim();
        if token.is_empty() || !token.chars().all(|c| c.is_ascii_alphanumeric()) {
            return None;
        }
        Some((port.parse().ok()?, token.to_owned()))
    })
}

/// The online nodes on the tailnet of the device's own Tailscale app (macOS),
/// not yet probed ([`find_gateways`]):
/// its LocalAPI's status, found the way the `tailscale` CLI finds it. The
/// standalone app publishes `/Library/Tailscale/ipnport` and a token file
/// beside it; the App Store app's token is in the name of a file it holds
/// open, which `lsof` shows. Nothing is read from another app's container.
///
/// Not yet run against a real Tailscale app: the S0 device spike checks it,
/// including whether macOS asks the person first.
#[cfg(target_os = "macos")]
pub fn device_servers() -> Result<TailscaleStatus, String> {
    let (port, token) = macsys_proof().or_else(|_| app_store_proof())?;
    let address = SocketAddr::from(([127, 0, 0, 1], port));
    let (status, body) = local_api_request(
        &address,
        "GET",
        "/localapi/v0/status",
        &token,
        false,
        &[],
        LOCAL_API_TIMEOUT,
    )?;
    if status != 200 {
        return Err(format!("the Tailscale app answered HTTP {status}"));
    }
    parse_status(std::str::from_utf8(&body).map_err(|_| "status is not UTF-8")?)
}

#[cfg(target_os = "macos")]
fn macsys_proof() -> Result<(u16, String), String> {
    let dir = Path::new("/Library/Tailscale");
    let port = std::fs::read_link(dir.join("ipnport")).map_err(|e| e.to_string())?;
    let port = port.to_str().ok_or("ipnport is not text")?.to_owned();
    let token = std::fs::read_to_string(dir.join(format!("sameuserproof-{port}")))
        .map_err(|e| e.to_string())?;
    let token = token.trim();
    if token.is_empty() {
        return Err("empty Tailscale token".into());
    }
    Ok((
        port.parse().map_err(|_| "ipnport is not a port")?,
        token.to_owned(),
    ))
}

#[cfg(target_os = "macos")]
fn app_store_proof() -> Result<(u16, String), String> {
    // SAFETY: getuid has no preconditions.
    let uid = unsafe { libc::getuid() };
    let output = std::process::Command::new("/usr/sbin/lsof")
        .args(["-n", "-a", &format!("-u{uid}"), "-c", "IPNExtension", "-F"])
        .output()
        .map_err(|e| format!("lsof: {e}"))?;
    parse_lsof_proof(&String::from_utf8_lossy(&output.stdout))
        .ok_or_else(|| "the Tailscale app is not running".to_string())
}

/// libtailscale, through its C API (`libtailscale/tailscale.h`).
pub mod ffi {
    use super::*;
    use std::{
        ffi::{c_char, c_int, CStr, CString},
        os::fd::FromRawFd,
    };

    extern "C" {
        fn tailscale_new() -> c_int;
        fn tailscale_start(sd: c_int) -> c_int;
        fn tailscale_close(sd: c_int) -> c_int;
        fn tailscale_set_dir(sd: c_int, dir: *const c_char) -> c_int;
        fn tailscale_set_hostname(sd: c_int, hostname: *const c_char) -> c_int;
        fn tailscale_set_logfd(sd: c_int, fd: c_int) -> c_int;
        fn tailscale_dial(
            sd: c_int,
            network: *const c_char,
            addr: *const c_char,
            conn_out: *mut c_int,
        ) -> c_int;
        fn tailscale_loopback(
            sd: c_int,
            addr_out: *mut c_char,
            addrlen: usize,
            proxy_cred_out: *mut c_char,
            local_api_cred_out: *mut c_char,
        ) -> c_int;
        fn tailscale_status_json(sd: c_int, json_out: *mut *mut c_char) -> c_int;
        fn tailscale_errmsg(sd: c_int, buf: *mut c_char, buflen: usize) -> c_int;
    }

    /// The real node. One handle at a time; `close` drops it.
    #[derive(Default)]
    pub struct Libtailscale {
        handle: Mutex<Option<c_int>>,
    }

    fn c_string(value: &str) -> Result<CString, String> {
        CString::new(value).map_err(|_| "a NUL in a Tailscale argument".to_string())
    }

    fn error(sd: c_int, code: c_int) -> String {
        let mut buf = [0 as c_char; 512];
        // SAFETY: buf is writable for its length; errmsg NUL-terminates.
        let read = unsafe { tailscale_errmsg(sd, buf.as_mut_ptr(), buf.len()) };
        if read != 0 {
            return format!("libtailscale error {code}");
        }
        // SAFETY: NUL-terminated above.
        unsafe { CStr::from_ptr(buf.as_ptr()) }
            .to_string_lossy()
            .into_owned()
    }

    fn check(sd: c_int, code: c_int) -> Result<(), String> {
        if code == 0 {
            Ok(())
        } else {
            Err(error(sd, code))
        }
    }

    impl Libtailscale {
        fn sd(&self) -> Result<c_int, String> {
            self.handle
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .ok_or_else(|| "Tailscale is not started".to_string())
        }
    }

    impl Node for Libtailscale {
        fn start(&self, dir: &Path, hostname: &str) -> Result<(), String> {
            let mut handle = self.handle.lock().unwrap_or_else(|e| e.into_inner());
            if handle.is_some() {
                return Ok(());
            }
            let dir = c_string(dir.to_str().ok_or("the state directory is not UTF-8")?)?;
            let hostname = c_string(hostname)?;
            // SAFETY: every pointer is a live NUL-terminated string for the
            // call; the library copies what it keeps.
            unsafe {
                let sd = tailscale_new();
                let started = check(sd, tailscale_set_dir(sd, dir.as_ptr()))
                    .and_then(|()| check(sd, tailscale_set_hostname(sd, hostname.as_ptr())))
                    // Debug builds log to stderr; release builds discard.
                    .and_then(|()| {
                        check(
                            sd,
                            tailscale_set_logfd(sd, if cfg!(debug_assertions) { 2 } else { -1 }),
                        )
                    })
                    .and_then(|()| check(sd, tailscale_start(sd)));
                if let Err(e) = started {
                    tailscale_close(sd);
                    return Err(e);
                }
                *handle = Some(sd);
            }
            Ok(())
        }

        fn started(&self) -> bool {
            self.handle
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .is_some()
        }

        fn status_json(&self) -> Result<String, String> {
            let sd = self.sd()?;
            let mut out: *mut c_char = std::ptr::null_mut();
            // SAFETY: on success `out` is a malloc'd NUL-terminated string
            // that this function frees.
            unsafe {
                check(sd, tailscale_status_json(sd, &mut out))?;
                if out.is_null() {
                    return Err("libtailscale returned no status".into());
                }
                let json = CStr::from_ptr(out).to_string_lossy().into_owned();
                libc::free(out.cast());
                Ok(json)
            }
        }

        fn dial(&self, address: &str) -> Result<UnixStream, String> {
            let sd = self.sd()?;
            let network = c_string("tcp")?;
            let address = c_string(address)?;
            let mut conn: c_int = -1;
            // SAFETY: on success `conn` is a socket descriptor this process
            // now owns (one end of a socketpair).
            unsafe {
                check(
                    sd,
                    tailscale_dial(sd, network.as_ptr(), address.as_ptr(), &mut conn),
                )?;
                Ok(UnixStream::from_raw_fd(conn))
            }
        }

        fn local_api(&self) -> Result<LocalApi, String> {
            let sd = self.sd()?;
            let mut address = [0 as c_char; 64];
            let mut proxy = [0 as c_char; 33];
            let mut local = [0 as c_char; 33];
            // SAFETY: the buffers are as long as the header requires and the
            // library NUL-terminates each.
            unsafe {
                check(
                    sd,
                    tailscale_loopback(
                        sd,
                        address.as_mut_ptr(),
                        address.len(),
                        proxy.as_mut_ptr(),
                        local.as_mut_ptr(),
                    ),
                )?;
                let address = CStr::from_ptr(address.as_ptr())
                    .to_string_lossy()
                    .into_owned();
                Ok(LocalApi {
                    address: address
                        .parse()
                        .map_err(|_| format!("loopback address {address:?}"))?,
                    credential: CStr::from_ptr(local.as_ptr())
                        .to_string_lossy()
                        .into_owned(),
                })
            }
        }

        fn close(&self) {
            if let Some(sd) = self.handle.lock().unwrap_or_else(|e| e.into_inner()).take() {
                // SAFETY: sd came from tailscale_new and is closed once.
                unsafe {
                    tailscale_close(sd);
                }
            }
        }
    }
}

#[cfg(test)]
pub(crate) mod fakes {
    use super::*;
    use std::sync::Arc;

    /// A node whose status is whatever the test last set.
    #[derive(Default)]
    pub(crate) struct FakeNode {
        pub(crate) status: Arc<Mutex<Option<String>>>,
        pub(crate) started_in: Arc<Mutex<Option<PathBuf>>>,
        pub(crate) dials: Arc<Mutex<Vec<String>>>,
        pub(crate) named: Arc<Mutex<Option<String>>>,
        pub(crate) local_api: Arc<Mutex<Option<LocalApi>>>,
    }

    impl Node for FakeNode {
        fn start(&self, dir: &Path, hostname: &str) -> Result<(), String> {
            *self.named.lock().unwrap() = Some(hostname.to_owned());
            std::fs::write(dir.join("tailscaled.state"), "{}").map_err(|e| e.to_string())?;
            *self.started_in.lock().unwrap() = Some(dir.to_owned());
            Ok(())
        }
        fn started(&self) -> bool {
            self.started_in.lock().unwrap().is_some()
        }
        fn status_json(&self) -> Result<String, String> {
            self.status
                .lock()
                .unwrap()
                .clone()
                .ok_or_else(|| "no status".into())
        }
        fn dial(&self, address: &str) -> Result<UnixStream, String> {
            self.dials.lock().unwrap().push(address.to_owned());
            UnixStream::pair()
                .map(|(a, _)| a)
                .map_err(|e| e.to_string())
        }
        fn local_api(&self) -> Result<LocalApi, String> {
            self.local_api
                .lock()
                .unwrap()
                .clone()
                .ok_or_else(|| "no loopback in tests".into())
        }
        fn close(&self) {
            *self.started_in.lock().unwrap() = None;
        }
    }

    pub(crate) fn status_json(state: &str) -> String {
        serde_json::json!({ "BackendState": state, "AuthURL": "", "Peer": {} }).to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::fakes::*;
    use super::*;
    use crate::connect::fakes::{ok, status as answer, FakeFetch};
    use std::{
        io::{Read, Write},
        os::unix::fs::PermissionsExt,
        sync::Arc,
    };

    const STATUS: &str = r#"{
        "BackendState": "Running",
        "AuthURL": "",
        "Self": { "DNSName": "aos-app.tail1234.ts.net.", "UserID": 7, "Online": true },
        "User": { "7": { "ID": 7, "LoginName": "dana@example.com" } },
        "Peer": {
            "nodekey:a": { "DNSName": "laptop.tail1234.ts.net.", "HostName": "laptop", "OS": "macOS", "Online": true },
            "nodekey:b": { "DNSName": "aos.tail1234.ts.net.", "HostName": "aos", "OS": "linux", "Online": true, "Tags": ["tag:harness-gw"] },
            "nodekey:c": { "DNSName": "old-aos.tail1234.ts.net.", "HostName": "old-aos", "OS": "linux", "Online": false, "Tags": ["tag:harness-gw"] },
            "nodekey:d": { "DNSName": "build.tail1234.ts.net.", "HostName": "build", "OS": "linux", "Online": true, "Tags": ["tag:ci"] },
            "nodekey:e": { "DNSName": "agents.tail1234.ts.net.", "HostName": "agents", "OS": "linux", "Online": true, "Tags": ["tag:ci", "tag:harness-gw"] }
        }
    }"#;

    const GATEWAY: &str = r#"{"service":"harness-gw","version":"0.4.0","status":"ok"}"#;

    fn health(name: &str) -> String {
        format!("https://{name}/api/v1/healthz")
    }

    fn listed(status: &TailscaleStatus) -> Vec<(&str, bool)> {
        status
            .servers
            .iter()
            .map(|s| (s.name.as_str(), s.gateway))
            .collect()
    }

    #[test]
    fn servers_list_online_nodes_by_name_and_leave_offline_ones_out() {
        let status = parse_status(STATUS).unwrap();
        assert_eq!(status.sign_in, SignIn::Running);
        assert_eq!(status.login.as_deref(), Some("dana@example.com"));
        assert_eq!(status.sign_in_url, None);
        // A tag makes no node a gateway; only the probe does.
        assert_eq!(
            listed(&status),
            vec![
                ("agents.tail1234.ts.net", false),
                ("aos.tail1234.ts.net", false),
                ("build.tail1234.ts.net", false),
                ("laptop.tail1234.ts.net", false),
            ]
        );
        assert!(
            !status.servers.iter().any(|s| s.name.ends_with('.')),
            "trailing dot kept"
        );
        assert!(
            !status.servers.iter().any(|s| s.name.starts_with("old-aos")),
            "offline node listed"
        );
    }

    #[test]
    fn a_peer_is_a_gateway_only_when_its_health_names_harness_gw() {
        let fetch = FakeFetch::default()
            .with(&health("aos.tail1234.ts.net"), Ok(ok(GATEWAY)))
            .with(
                &health("agents.tail1234.ts.net"),
                Ok(ok(r#"{"service":"other","status":"ok"}"#)),
            )
            .with(&health("build.tail1234.ts.net"), Ok(ok("<html>ok</html>")))
            .with(&health("laptop.tail1234.ts.net"), Ok(answer(404)));
        let found = tauri::async_runtime::block_on(find_gateways(
            &fetch,
            parse_status(STATUS).unwrap(),
            Duration::from_secs(5),
        ));
        assert_eq!(
            listed(&found),
            vec![
                ("aos.tail1234.ts.net", true),
                ("agents.tail1234.ts.net", false),
                ("build.tail1234.ts.net", false),
                ("laptop.tail1234.ts.net", false),
            ]
        );
        let mut asked = fetch.calls();
        asked.sort();
        assert_eq!(
            asked,
            ["agents", "aos", "build", "laptop"].map(|n| health(&format!("{n}.tail1234.ts.net"))),
            "an offline peer was probed, or an online one was not"
        );
    }

    #[test]
    fn gateways_lead_by_name_and_a_silent_or_refusing_peer_is_an_ordinary_device() {
        let fetch = FakeFetch::default()
            .with(&health("laptop.tail1234.ts.net"), Ok(ok(GATEWAY)))
            .with(&health("agents.tail1234.ts.net"), Ok(ok(GATEWAY)))
            .with(
                &health("build.tail1234.ts.net"),
                Err(crate::connect::FetchFailure::Unreachable(
                    "connection refused".into(),
                )),
            )
            .hang(&health("aos.tail1234.ts.net"));
        let found = tauri::async_runtime::block_on(find_gateways(
            &fetch,
            parse_status(STATUS).unwrap(),
            Duration::from_millis(20),
        ));
        assert_eq!(
            listed(&found),
            vec![
                ("agents.tail1234.ts.net", true),
                ("laptop.tail1234.ts.net", true),
                ("aos.tail1234.ts.net", false),
                ("build.tail1234.ts.net", false),
            ]
        );
    }

    #[test]
    fn needs_login_yields_the_sign_in_url_and_other_states_do_not() {
        let url = "https://login.tailscale.com/a/0123abcd";
        let needs = serde_json::json!({ "BackendState": "NeedsLogin", "AuthURL": url }).to_string();
        let status = parse_status(&needs).unwrap();
        assert_eq!(status.sign_in, SignIn::NeedsLogin);
        assert_eq!(status.sign_in_url.as_deref(), Some(url));
        assert_eq!(status.login, None);

        for (state, expected) in [
            ("Running", SignIn::Running),
            ("NeedsMachineAuth", SignIn::NeedsApproval),
            ("Starting", SignIn::Starting),
            ("NoState", SignIn::Starting),
            ("Stopped", SignIn::Stopped),
        ] {
            let json = serde_json::json!({ "BackendState": state, "AuthURL": url }).to_string();
            let status = parse_status(&json).unwrap();
            assert_eq!(status.sign_in, expected, "{state}");
            assert_eq!(status.sign_in_url, None, "{state} gave a sign-in URL");
        }
        assert!(parse_status("not json").is_err());
    }

    #[test]
    fn device_tailscale_is_detected_for_each_tailscale_range_only() {
        for tailscale in [
            "100.64.0.1",
            "100.101.102.103",
            "100.127.255.254",
            "fd7a:115c:a1e0::1",
            "fd7a:115c:a1e0:ab12::42",
        ] {
            let ip: IpAddr = tailscale.parse().unwrap();
            assert!(device_has_tailscale([ip]), "{tailscale}");
        }
        for other in [
            "100.63.255.255",
            "100.128.0.1",
            "10.0.0.5",
            "192.168.1.20",
            "127.0.0.1",
            "fd7a:115c:a1e1::1",
            "fe80::1",
            "::1",
        ] {
            let ip: IpAddr = other.parse().unwrap();
            assert!(!device_has_tailscale([ip]), "{other}");
        }
        assert!(!device_has_tailscale([]));
        let mixed: Vec<IpAddr> = vec![
            "192.168.1.20".parse().unwrap(),
            "100.100.1.2".parse().unwrap(),
        ];
        assert!(device_has_tailscale(mixed));
    }

    #[test]
    fn the_app_store_apps_token_is_read_from_lsof() {
        let output = "p123\nfcwd\nn/\nf5\nn/Users/dana/Library/Group Containers/io.tailscale.ipn.macos/sameuserproof-49152-0a1b2c3d4e\n";
        assert_eq!(parse_lsof_proof(output), Some((49152, "0a1b2c3d4e".into())));
        for bad in [
            "",
            "n/tmp/sameuserproof-49152-0a1b2c3d4e",
            "n/x/io.tailscale.ipn.macos/sameuserproof-port-0a1b",
            "n/x/io.tailscale.ipn.macos/sameuserproof-49152-",
            "n/x/io.tailscale.ipn.macos/sameuserproof-49152-ab/../c",
        ] {
            assert_eq!(parse_lsof_proof(bad), None, "{bad:?}");
        }
    }

    #[test]
    fn the_default_node_name_is_the_device_host_name_as_one_dns_label() {
        let long = "a".repeat(80);
        let cut = format!("{}-aos-app", "a".repeat(55));
        for (host_name, expected) in [
            ("Danas-MacBook-Pro.local", "danas-macbook-pro-aos-app"),
            ("danas-mbp", "danas-mbp-aos-app"),
            ("Dana's MacBook Pro", "danas-macbook-pro-aos-app"),
            (
                "Dana\u{2019}s MacBook Pro 21",
                "danas-macbook-pro-21-aos-app",
            ),
            ("’'’", "aos-app"),
            ("iphone", "iphone-aos-app"),
            ("_build_box_.lan", "build-box-aos-app"),
            ("--x--", "x-aos-app"),
            ("מק.local", "aos-app"),
            ("", "aos-app"),
            (".local", "aos-app"),
            ("---", "aos-app"),
            (long.as_str(), cut.as_str()),
        ] {
            let name = default_node_name(host_name);
            assert_eq!(name, expected, "{host_name:?}");
            assert!(valid_node_name(&name), "{name:?} is no DNS label");
        }
        // Cut before the ends are trimmed, as the gateway does: a `-` at the
        // cut leaves the label.
        let dash_at_cut = format!("{}-zzz", "b".repeat(54));
        assert_eq!(
            default_node_name(&dash_at_cut),
            format!("{}-aos-app", "b".repeat(54))
        );
    }

    #[test]
    fn the_device_name_the_person_set_leads_then_the_host_name_then_aos_app() {
        for (device_name, host_name, expected) in [
            (
                Some("Dana’s MacBook Pro 21"),
                "Danas-MacBook-Pro-89.local",
                "danas-macbook-pro-21-aos-app",
            ),
            (Some("iPhone"), "iphone", "iphone-aos-app"),
            (
                None,
                "Danas-MacBook-Pro-89.local",
                "danas-macbook-pro-89-aos-app",
            ),
            (Some(""), "danas-mbp.local", "danas-mbp-aos-app"),
            (Some("מק של דנה"), "danas-mbp.local", "danas-mbp-aos-app"),
            (None, "", "aos-app"),
            (Some("’"), "---", "aos-app"),
        ] {
            assert_eq!(
                default_node_name_from(device_name, host_name),
                expected,
                "{device_name:?} {host_name:?}"
            );
        }
    }

    #[test]
    fn a_system_that_names_no_device_gets_the_platform_name() {
        for (system, expected) in [
            ("localhost", "iphone"),
            ("LOCALHOST.localdomain", "iphone"),
            ("", "iphone"),
            ("Danas-iPhone.local", "Danas-iPhone.local"),
        ] {
            assert_eq!(
                device_host_name_or(system, "iphone"),
                expected,
                "{system:?}"
            );
        }
    }

    #[test]
    fn only_a_dns_label_is_a_node_name_and_only_a_valid_stored_one_is_read() {
        for name in ["a", "dana-mac", "x1", &"a".repeat(63)] {
            assert!(valid_node_name(name), "{name:?}");
            assert_eq!(
                stored_node_name(Some(&node_name_file_body(Some(name)))).as_deref(),
                Some(name)
            );
        }
        for name in [
            "",
            "-dana",
            "dana-",
            "Dana",
            "dana mac",
            "dana.mac",
            "dana_mac",
            "דנה",
            &"a".repeat(64),
        ] {
            assert!(!valid_node_name(name), "{name:?}");
            assert_eq!(
                stored_node_name(Some(&node_name_file_body(Some(name)))),
                None,
                "{name:?}"
            );
        }
        assert_eq!(stored_node_name(Some(&node_name_file_body(None))), None);
        assert_eq!(stored_node_name(Some("not json")), None);
        assert_eq!(stored_node_name(None), None);
    }

    #[test]
    fn a_node_starts_with_its_name_and_a_rename_never_signs_it_out() {
        let app_data = temporary_dir("rename");
        let node = FakeNode::default();
        let named = node.named.clone();
        let started_in = node.started_in.clone();
        let tailnet = Tailnet::new(Box::new(node));
        // Not started: it takes the name when it starts.
        assert_eq!(tailnet.rename("first-aos-app"), NameApplied::Now);
        tailnet.start(&app_data, "first-aos-app").unwrap();
        assert_eq!(named.lock().unwrap().as_deref(), Some("first-aos-app"));
        // Started, and its LocalAPI cannot take the edit: next start.
        assert_eq!(tailnet.rename("second-aos-app"), NameApplied::AfterRestart);
        assert!(
            started_in.lock().unwrap().is_some(),
            "a rename stopped the node"
        );
        assert!(
            app_data.join(STATE_DIR).join("tailscaled.state").exists(),
            "a rename deleted the state"
        );
        let _ = std::fs::remove_dir_all(&app_data);
    }

    /// A LocalAPI that answers each request with `answer`, and the requests
    /// it got.
    fn fake_local_api(answer: &'static str) -> (LocalApi, std::sync::mpsc::Receiver<String>) {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let (sent, got) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let mut stream = stream;
                stream
                    .set_read_timeout(Some(Duration::from_millis(200)))
                    .unwrap();
                let mut request = Vec::new();
                let mut buf = [0u8; 4096];
                while let Ok(n) = stream.read(&mut buf) {
                    if n == 0 {
                        break;
                    }
                    request.extend_from_slice(&buf[..n]);
                    let text = String::from_utf8_lossy(&request);
                    let Some((head, body)) = text.split_once("\r\n\r\n") else {
                        continue;
                    };
                    let length = head
                        .lines()
                        .find_map(|l| l.strip_prefix("Content-Length: "))
                        .and_then(|v| v.parse::<usize>().ok())
                        .unwrap_or(0);
                    if body.len() >= length {
                        break;
                    }
                }
                let _ = sent.send(String::from_utf8_lossy(&request).into_owned());
                let _ = stream.write_all(answer.as_bytes());
            }
        });
        (
            LocalApi {
                address,
                credential: "synthetic".into(),
            },
            got,
        )
    }

    #[test]
    fn a_running_node_is_renamed_through_its_local_api() {
        let app_data = temporary_dir("rename-live");
        let node = FakeNode::default();
        let (api, got) =
            fake_local_api("HTTP/1.0 200 OK\r\nContent-Type: application/json\r\n\r\n{}");
        *node.local_api.lock().unwrap() = Some(api);
        let tailnet = Tailnet::new(Box::new(node));
        tailnet.start(&app_data, "old-aos-app").unwrap();
        assert_eq!(tailnet.rename("dana-aos-app"), NameApplied::Now);
        let request = got.recv_timeout(Duration::from_secs(2)).unwrap();
        assert!(
            request.starts_with("PATCH /localapi/v0/prefs HTTP/1.0\r\n"),
            "{request}"
        );
        assert!(request.contains("Sec-Tailscale: localapi\r\n"));
        let body: serde_json::Value =
            serde_json::from_str(request.split_once("\r\n\r\n").unwrap().1).unwrap();
        assert_eq!(
            body,
            serde_json::json!({ "Hostname": "dana-aos-app", "HostnameSet": true })
        );
        let _ = std::fs::remove_dir_all(&app_data);
    }

    #[test]
    fn sign_out_logs_out_at_the_coordination_server_before_deleting_the_state() {
        let app_data = temporary_dir("logout");
        let node = FakeNode::default();
        let (api, got) = fake_local_api("HTTP/1.0 204 No Content\r\n\r\n");
        *node.local_api.lock().unwrap() = Some(api);
        let tailnet = Tailnet::new(Box::new(node));
        tailnet.start(&app_data, "dana-aos-app").unwrap();
        assert!(
            tailnet.sign_out(&app_data).unwrap(),
            "the logout was not taken"
        );
        assert!(got
            .recv_timeout(Duration::from_secs(2))
            .unwrap()
            .starts_with("POST /localapi/v0/logout "));
        assert!(!app_data.join(STATE_DIR).exists());
        let _ = std::fs::remove_dir_all(&app_data);
    }

    #[test]
    fn a_node_that_falls_to_needs_login_asks_for_a_sign_in_url_once_per_episode() {
        let app_data = temporary_dir("relogin");
        let node = FakeNode::default();
        let status = node.status.clone();
        let (api, got) = fake_local_api("HTTP/1.0 204 No Content\r\n\r\n");
        *node.local_api.lock().unwrap() = Some(api);
        let tailnet = Tailnet::new(Box::new(node));
        tailnet.start(&app_data, "dana-aos-app").unwrap();
        let asked = || got.try_iter().collect::<Vec<_>>();

        *status.lock().unwrap() = Some(status_json("Running"));
        tailnet.status();
        assert!(asked().is_empty(), "a running node asked to sign in");

        // Removed from the tailnet: NeedsLogin, and tsnet gives no URL.
        *status.lock().unwrap() = Some(status_json("NeedsLogin"));
        tailnet.status();
        let requests = asked();
        assert_eq!(requests.len(), 1, "{requests:?}");
        assert!(requests[0].starts_with("POST /localapi/v0/login-interactive HTTP/1.0\r\n"));
        assert!(requests[0].contains("Sec-Tailscale: localapi\r\n"));
        tailnet.status();
        assert!(asked().is_empty(), "asked again in the same episode");

        // The URL arrives and shows.
        let url = "https://login.tailscale.com/a/synthetic";
        *status.lock().unwrap() =
            Some(serde_json::json!({ "BackendState": "NeedsLogin", "AuthURL": url }).to_string());
        assert_eq!(tailnet.status().sign_in_url.as_deref(), Some(url));
        assert!(asked().is_empty());

        // Signed in, then signed out again: a new episode asks again.
        *status.lock().unwrap() = Some(status_json("Running"));
        tailnet.status();
        *status.lock().unwrap() = Some(status_json("NeedsLogin"));
        tailnet.status();
        assert_eq!(asked().len(), 1, "a new episode did not ask");
        let _ = std::fs::remove_dir_all(&app_data);
    }

    #[test]
    fn an_answer_cut_off_before_its_end_is_an_error() {
        let ask = |answer| {
            let (api, _got) = fake_local_api(answer);
            local_api_request(
                &api.address,
                "GET",
                "/localapi/v0/status",
                &api.credential,
                true,
                &[],
                LOCAL_API_TIMEOUT,
            )
        };
        assert_eq!(
            ask("HTTP/1.0 200 OK\r\nContent-Length: 2\r\n\r\n{}"),
            Ok((200, b"{}".to_vec()))
        );
        assert!(ask("HTTP/1.0 200 OK\r\nContent-Length: 3\r\n\r\n{}").is_err());
        assert!(ask("HTTP/1.0 200 OK\r\n").is_err());
    }

    fn temporary_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("aos-ui-shell-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    fn mode(path: &Path) -> u32 {
        std::fs::metadata(path).unwrap().permissions().mode() & 0o777
    }

    #[test]
    fn the_state_lives_under_app_data_readable_by_this_user_only() {
        let app_data = temporary_dir("state");
        let node = FakeNode::default();
        let started_in = node.started_in.clone();
        let tailnet = Tailnet::new(Box::new(node));
        tailnet.start(&app_data, FALLBACK_NAME).unwrap();

        let dir = app_data.join(STATE_DIR);
        assert_eq!(started_in.lock().unwrap().as_deref(), Some(dir.as_path()));
        assert_eq!(mode(&dir), 0o700);
        assert_eq!(mode(&dir.join("tailscaled.state")), 0o600);

        // A file the library writes later with wider bits is narrowed.
        std::fs::write(dir.join("derpmap.cached.json"), "{}").unwrap();
        std::fs::set_permissions(
            dir.join("derpmap.cached.json"),
            std::fs::Permissions::from_mode(0o644),
        )
        .unwrap();
        tailnet.status();
        assert_eq!(mode(&dir.join("derpmap.cached.json")), 0o600);

        assert!(
            !tailnet.sign_out(&app_data).unwrap(),
            "a node without a LocalAPI logged out"
        );
        assert!(!dir.exists(), "sign out left the state behind");
        assert_eq!(tailnet.status(), TailscaleStatus::off());
        let _ = std::fs::remove_dir_all(&app_data);
    }

    #[test]
    fn a_dial_waits_for_a_starting_node_and_refuses_one_that_needs_a_person() {
        let app_data = temporary_dir("dial");
        let node = FakeNode::default();
        let status = node.status.clone();
        let dials = node.dials.clone();
        let tailnet = Arc::new(Tailnet::new(Box::new(node)));

        assert!(
            tailnet
                .wait_running(Duration::ZERO, Duration::ZERO)
                .is_err(),
            "dialed before start"
        );
        tailnet.start(&app_data, FALLBACK_NAME).unwrap();

        *status.lock().unwrap() = Some(status_json("NeedsLogin"));
        assert!(tailnet.dial("aos.tail1234.ts.net", 443).is_err());
        assert!(
            dials.lock().unwrap().is_empty(),
            "dialed a node that needs sign-in"
        );

        *status.lock().unwrap() = Some(status_json("Starting"));
        let waiting = std::thread::spawn({
            let tailnet = tailnet.clone();
            move || tailnet.wait_running(Duration::from_secs(5), Duration::from_millis(5))
        });
        std::thread::sleep(Duration::from_millis(20));
        *status.lock().unwrap() = Some(status_json("Running"));
        assert!(waiting.join().unwrap().is_ok());

        tailnet.dial("aos.tail1234.ts.net", 8443).unwrap();
        assert_eq!(
            dials.lock().unwrap().as_slice(),
            ["aos.tail1234.ts.net:8443"]
        );
        let _ = std::fs::remove_dir_all(&app_data);
    }

    #[test]
    fn status_serializes_as_the_contract_spells_it() {
        let status = TailscaleStatus {
            sign_in: SignIn::NeedsApproval,
            sign_in_url: None,
            login: Some("dana@example.com".into()),
            servers: vec![TailnetServer {
                name: "aos.tail1234.ts.net".into(),
                host_name: "aos".into(),
                gateway: true,
                os: "linux".into(),
            }],
        };
        assert_eq!(
            serde_json::to_value(status).unwrap(),
            serde_json::json!({
                "signIn": "needs_approval",
                "signInUrl": null,
                "login": "dana@example.com",
                "servers": [{ "name": "aos.tail1234.ts.net", "hostName": "aos", "gateway": true, "os": "linux" }]
            })
        );
        for (state, text) in [
            (SignIn::Off, "off"),
            (SignIn::Starting, "starting"),
            (SignIn::NeedsLogin, "needs_login"),
            (SignIn::Running, "running"),
            (SignIn::Stopped, "stopped"),
        ] {
            assert_eq!(
                serde_json::to_value(state).unwrap(),
                serde_json::json!(text)
            );
        }
    }
}
