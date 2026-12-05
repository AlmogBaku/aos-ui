//! Tailscale in the app: the built-in node (libtailscale, linked by
//! `build.rs`), what the shell reads from its status, whether the device has
//! its own Tailscale connection, and on macOS the server list of the device's
//! Tailscale app.
//!
//! The node sits behind [`Node`], so everything above the C calls (status,
//! servers, sign-in state, waiting for the node to run) is tested with a fake.
//! Its state (machine and node keys) lives under the app data directory, in a
//! directory only this user can enter, its files 0600.

use std::{
    io::{Read, Write},
    net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, TcpStream},
    os::unix::net::UnixStream,
    path::{Path, PathBuf},
    sync::Mutex,
    time::{Duration, Instant},
};

use base64::Engine;
use serde::Serialize;

/// The tag a gateway's node carries (harness-gw's Tailscale setup).
pub const SERVER_TAG: &str = "tag:harness-gw";
/// The state directory's name under the app data directory.
pub const STATE_DIR: &str = "tailscale";
/// The built-in node's host name on the tailnet.
pub const HOSTNAME: &str = "aos-app";
/// How long a tailnet dial waits for a starting node.
pub const RUNNING_WAIT: Duration = Duration::from_secs(15);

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
    /// Carries [`SERVER_TAG`].
    pub tagged: bool,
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
    /// Online nodes: tagged servers first, then the others, each by name.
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
    let sign_in = sign_in_of(status.get("BackendState").and_then(|v| v.as_str()).unwrap_or(""));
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
                    let name = text(peer, "DNSName")?.trim_end_matches('.').to_ascii_lowercase();
                    if name.is_empty() {
                        return None;
                    }
                    let tagged = peer
                        .get("Tags")
                        .and_then(|t| t.as_array())
                        .is_some_and(|tags| tags.iter().any(|t| t.as_str() == Some(SERVER_TAG)));
                    Some(TailnetServer {
                        name,
                        host_name: text(peer, "HostName").unwrap_or_default(),
                        tagged,
                        os: text(peer, "OS").unwrap_or_default(),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    servers.sort_by(|a, b| b.tagged.cmp(&a.tagged).then_with(|| a.name.cmp(&b.name)));
    Ok(TailscaleStatus {
        sign_in,
        sign_in_url,
        login,
        servers,
    })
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
}

impl Tailnet {
    pub fn new(node: Box<dyn Node>) -> Self {
        Self {
            node,
            state_dir: Mutex::new(None),
        }
    }

    fn dir(&self) -> std::sync::MutexGuard<'_, Option<PathBuf>> {
        self.state_dir.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Starts the node with its state in `<app data>/tailscale`. Does
    /// nothing once started.
    pub fn start(&self, app_data: &Path) -> Result<(), String> {
        if self.node.started() {
            return Ok(());
        }
        let dir = app_data.join(STATE_DIR);
        create_private_dir(&dir)?;
        self.node.start(&dir, HOSTNAME)?;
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
        match self.node.status_json().and_then(|json| parse_status(&json)) {
            Ok(status) => status,
            Err(_) => TailscaleStatus {
                sign_in: SignIn::Starting,
                ..TailscaleStatus::off()
            },
        }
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
                SignIn::NeedsApproval => return Err("Tailscale is waiting for the device to be approved".into()),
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

    /// Signs the node out of its tailnet (best effort: the LocalAPI's
    /// logout), shuts it down, and deletes its state, so the next start asks
    /// for a sign-in again.
    pub fn sign_out(&self, app_data: &Path) -> Result<(), String> {
        if self.node.started() {
            if let Ok(api) = self.node.local_api() {
                let _ = local_api_request(&api.address, "POST", "/localapi/v0/logout", &api.credential, true);
            }
            self.node.close();
        }
        *self.dir() = None;
        match std::fs::remove_dir_all(app_data.join(STATE_DIR)) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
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

/// One LocalAPI request over plain HTTP/1.0 (no chunked answer), with the
/// credential as the basic-auth password. Returns the status and body.
fn local_api_request(
    address: &SocketAddr,
    method: &str,
    path: &str,
    credential: &str,
    tsnet: bool,
) -> Result<(u16, Vec<u8>), String> {
    const LIMIT: usize = 8 * 1024 * 1024;
    let mut stream = TcpStream::connect_timeout(address, Duration::from_secs(2)).map_err(|e| e.to_string())?;
    stream.set_read_timeout(Some(Duration::from_secs(10))).map_err(|e| e.to_string())?;
    let auth = base64::engine::general_purpose::STANDARD.encode(format!(":{credential}"));
    // tsnet's loopback server wants `Sec-Tailscale`; tailscaled's own
    // LocalAPI is reached by the name its client uses.
    let extra = if tsnet { "Sec-Tailscale: localapi\r\n" } else { "" };
    let request = format!(
        "{method} {path} HTTP/1.0\r\nHost: local-tailscaled.sock\r\nAuthorization: Basic {auth}\r\n{extra}Content-Length: 0\r\n\r\n"
    );
    stream.write_all(request.as_bytes()).map_err(|e| e.to_string())?;
    let mut answer = Vec::new();
    stream
        .take(LIMIT as u64 + 1)
        .read_to_end(&mut answer)
        .map_err(|e| e.to_string())?;
    if answer.len() > LIMIT {
        return Err("LocalAPI answer too large".into());
    }
    parse_http_answer(&answer)
}

/// The status and body of a raw HTTP/1.x answer.
fn parse_http_answer(answer: &[u8]) -> Result<(u16, Vec<u8>), String> {
    let end = answer
        .windows(4)
        .position(|w| w == b"\r\n\r\n")
        .ok_or("LocalAPI answer has no header end")?;
    let head = std::str::from_utf8(&answer[..end]).map_err(|_| "LocalAPI header is not text")?;
    let status = head
        .split_whitespace()
        .nth(1)
        .and_then(|s| s.parse::<u16>().ok())
        .ok_or("LocalAPI answer has no status")?;
    Ok((status, answer[end + 4..].to_vec()))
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

/// The servers on the tailnet of the device's own Tailscale app (macOS):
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
    let (status, body) = local_api_request(&address, "GET", "/localapi/v0/status", &token, false)?;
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
    let token = std::fs::read_to_string(dir.join(format!("sameuserproof-{port}"))).map_err(|e| e.to_string())?;
    let token = token.trim();
    if token.is_empty() {
        return Err("empty Tailscale token".into());
    }
    Ok((port.parse().map_err(|_| "ipnport is not a port")?, token.to_owned()))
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
        fn tailscale_dial(sd: c_int, network: *const c_char, addr: *const c_char, conn_out: *mut c_int) -> c_int;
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
        unsafe { CStr::from_ptr(buf.as_ptr()) }.to_string_lossy().into_owned()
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
                    .and_then(|()| check(sd, tailscale_set_logfd(sd, if cfg!(debug_assertions) { 2 } else { -1 })))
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
            self.handle.lock().unwrap_or_else(|e| e.into_inner()).is_some()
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
                check(sd, tailscale_dial(sd, network.as_ptr(), address.as_ptr(), &mut conn))?;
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
                    tailscale_loopback(sd, address.as_mut_ptr(), address.len(), proxy.as_mut_ptr(), local.as_mut_ptr()),
                )?;
                let address = CStr::from_ptr(address.as_ptr()).to_string_lossy().into_owned();
                Ok(LocalApi {
                    address: address.parse().map_err(|_| format!("loopback address {address:?}"))?,
                    credential: CStr::from_ptr(local.as_ptr()).to_string_lossy().into_owned(),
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
    }

    impl Node for FakeNode {
        fn start(&self, dir: &Path, _hostname: &str) -> Result<(), String> {
            std::fs::write(dir.join("tailscaled.state"), "{}").map_err(|e| e.to_string())?;
            *self.started_in.lock().unwrap() = Some(dir.to_owned());
            Ok(())
        }
        fn started(&self) -> bool {
            self.started_in.lock().unwrap().is_some()
        }
        fn status_json(&self) -> Result<String, String> {
            self.status.lock().unwrap().clone().ok_or_else(|| "no status".into())
        }
        fn dial(&self, address: &str) -> Result<UnixStream, String> {
            self.dials.lock().unwrap().push(address.to_owned());
            UnixStream::pair().map(|(a, _)| a).map_err(|e| e.to_string())
        }
        fn local_api(&self) -> Result<LocalApi, String> {
            Err("no loopback in tests".into())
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
    use std::{os::unix::fs::PermissionsExt, sync::Arc};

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

    #[test]
    fn servers_list_tagged_online_nodes_first_and_leave_offline_ones_out() {
        let status = parse_status(STATUS).unwrap();
        assert_eq!(status.sign_in, SignIn::Running);
        assert_eq!(status.login.as_deref(), Some("dana@example.com"));
        assert_eq!(status.sign_in_url, None);
        let listed: Vec<(&str, bool)> = status.servers.iter().map(|s| (s.name.as_str(), s.tagged)).collect();
        assert_eq!(
            listed,
            vec![
                ("agents.tail1234.ts.net", true),
                ("aos.tail1234.ts.net", true),
                ("build.tail1234.ts.net", false),
                ("laptop.tail1234.ts.net", false),
            ]
        );
        assert!(!status.servers.iter().any(|s| s.name.ends_with('.')), "trailing dot kept");
        assert!(!status.servers.iter().any(|s| s.name.starts_with("old-aos")), "offline node listed");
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
        for tailscale in ["100.64.0.1", "100.101.102.103", "100.127.255.254", "fd7a:115c:a1e0::1", "fd7a:115c:a1e0:ab12::42"] {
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
        let mixed: Vec<IpAddr> = vec!["192.168.1.20".parse().unwrap(), "100.100.1.2".parse().unwrap()];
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
    fn http_answers_are_split_into_status_and_body() {
        assert_eq!(
            parse_http_answer(b"HTTP/1.0 200 OK\r\nContent-Type: application/json\r\n\r\n{}"),
            Ok((200, b"{}".to_vec()))
        );
        assert!(parse_http_answer(b"HTTP/1.0 200 OK\r\n").is_err());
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
        tailnet.start(&app_data).unwrap();

        let dir = app_data.join(STATE_DIR);
        assert_eq!(started_in.lock().unwrap().as_deref(), Some(dir.as_path()));
        assert_eq!(mode(&dir), 0o700);
        assert_eq!(mode(&dir.join("tailscaled.state")), 0o600);

        // A file the library writes later with wider bits is narrowed.
        std::fs::write(dir.join("derpmap.cached.json"), "{}").unwrap();
        std::fs::set_permissions(dir.join("derpmap.cached.json"), std::fs::Permissions::from_mode(0o644)).unwrap();
        tailnet.status();
        assert_eq!(mode(&dir.join("derpmap.cached.json")), 0o600);

        tailnet.sign_out(&app_data).unwrap();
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

        assert!(tailnet.wait_running(Duration::ZERO, Duration::ZERO).is_err(), "dialed before start");
        tailnet.start(&app_data).unwrap();

        *status.lock().unwrap() = Some(status_json("NeedsLogin"));
        assert!(tailnet.dial("aos.tail1234.ts.net", 443).is_err());
        assert!(dials.lock().unwrap().is_empty(), "dialed a node that needs sign-in");

        *status.lock().unwrap() = Some(status_json("Starting"));
        let waiting = std::thread::spawn({
            let tailnet = tailnet.clone();
            move || tailnet.wait_running(Duration::from_secs(5), Duration::from_millis(5))
        });
        std::thread::sleep(Duration::from_millis(20));
        *status.lock().unwrap() = Some(status_json("Running"));
        assert!(waiting.join().unwrap().is_ok());

        tailnet.dial("aos.tail1234.ts.net", 8443).unwrap();
        assert_eq!(dials.lock().unwrap().as_slice(), ["aos.tail1234.ts.net:8443"]);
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
                tagged: true,
                os: "linux".into(),
            }],
        };
        assert_eq!(
            serde_json::to_value(status).unwrap(),
            serde_json::json!({
                "signIn": "needs_approval",
                "signInUrl": null,
                "login": "dana@example.com",
                "servers": [{ "name": "aos.tail1234.ts.net", "hostName": "aos", "tagged": true, "os": "linux" }]
            })
        );
        for (state, text) in [
            (SignIn::Off, "off"),
            (SignIn::Starting, "starting"),
            (SignIn::NeedsLogin, "needs_login"),
            (SignIn::Running, "running"),
            (SignIn::Stopped, "stopped"),
        ] {
            assert_eq!(serde_json::to_value(state).unwrap(), serde_json::json!(text));
        }
    }
}
