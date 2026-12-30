//! The agents that may ask to use this Mac, each with a key of its own.
//!
//! Connect in Settings makes a code that works once, for ten minutes. The
//! agent's machine swaps it for the key at `/connect`; from then on the key
//! works from that machine only. The Mac keeps a hash of it.
//!
//! Each agent has its own [`MacAccess`], so a yes is for one agent, and its
//! own MCP sessions, so none can use another's.

use std::{
    net::{IpAddr, Ipv4Addr, SocketAddr},
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex, MutexGuard,
    },
    time::Duration,
};

use axum::{
    body::Body,
    extract::{ConnectInfo, DefaultBodyLimit, Request, State},
    http::{header::AUTHORIZATION, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::post,
    Extension, Router,
};
use rmcp::transport::streamable_http_server::{
    session::{local::LocalSessionManager, never::NeverSessionManager},
    StreamableHttpServerConfig, StreamableHttpService,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    net::{TcpListener, UdpSocket, UnixListener},
    time::Instant,
};

use crate::{
    mac_access::{secret, FindView, MacAccess, Question, Server, ViewServer, LIMIT, USAGE},
    mac_phones::MacPhones,
};

/// How long a code from Settings works.
pub const CODE: Duration = Duration::from_secs(10 * 60);
/// Wrong codes that end every waiting one. A person starts again with Connect.
pub const GUESSES: u32 = 20;
const NAME_MAX: usize = 60;

/// A connected agent, as the app config directory keeps it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Agent {
    id: String,
    name: String,
    /// SHA-256 of its key.
    key: String,
    /// The one address the key works from, and that machine's name.
    address: IpAddr,
    machine: String,
    /// Unix seconds; `used` is 0 until it first uses the Mac.
    connected: u64,
    used: u64,
    /// Whether it ever reached the Mac with its key.
    #[serde(default)]
    reached: bool,
}

/// `ShellMacAgent` in `src/host/shell-contract.ts`.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentStatus {
    pub id: String,
    pub name: String,
    /// `connecting` while its code waits, `disconnected` until it reaches the
    /// Mac with its key, `using` while it may use the Mac.
    pub state: &'static str,
    pub machine: Option<String>,
    pub used_at: Option<u64>,
}

/// Makes the access of the agent with this name.
pub type Open = Box<dyn Fn(&str) -> Arc<MacAccess> + Send + Sync>;
pub type Save = Box<dyn Fn(&[Agent]) -> Result<(), String> + Send + Sync>;

struct Connected {
    agent: Agent,
    access: Arc<MacAccess>,
    mcp: StreamableHttpService<Server, LocalSessionManager>,
}

struct Invite {
    id: String,
    name: String,
    code: String,
    until: Instant,
}

#[derive(Default)]
struct Inner {
    connected: Vec<Connected>,
    invites: Vec<Invite>,
    /// Wrong codes since the last new one.
    wrong: u32,
    save: Option<Save>,
}

impl Inner {
    fn save(&mut self) -> Result<(), String> {
        for each in &mut self.connected {
            each.agent.used = each.agent.used.max(each.access.used());
        }
        let agents: Vec<Agent> = self.connected.iter().map(|c| c.agent.clone()).collect();
        self.save.as_ref().map_or(Ok(()), |save| save(&agents))
    }
}

pub struct MacAgents {
    inner: Mutex<Inner>,
    open: Open,
    hours: AtomicU64,
}

pub fn hash(secret: &str) -> String {
    Sha256::digest(secret.as_bytes())
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/// A code to read and paste, `K7QM-3XRD`: 40 random bits, too many to guess
/// in its ten minutes.
pub fn short_code() -> Result<String, String> {
    const LETTERS: &[u8; 32] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let random = secret()?;
    let mut code: String = random
        .as_bytes()
        .chunks(2)
        .take(8)
        .filter_map(|pair| u8::from_str_radix(std::str::from_utf8(pair).ok()?, 16).ok())
        .map(|byte| char::from(LETTERS[usize::from(byte % 32)]))
        .collect();
    code.insert(4, '-');
    Ok(code)
}

pub fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |since| since.as_secs())
}

/// An agent's or a phone's name in one short line: it stands in the question.
pub fn plain(name: &str) -> String {
    let words: Vec<&str> = name.split_whitespace().collect();
    let line: String = words
        .join(" ")
        .chars()
        .filter(|c| !c.is_control() && !matches!(c, '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}'))
        .take(NAME_MAX)
        .collect();
    line.trim().to_owned()
}

impl MacAgents {
    pub fn new(open: Open) -> Arc<Self> {
        Arc::new(Self {
            inner: Mutex::default(),
            open,
            hours: AtomicU64::new(LIMIT),
        })
    }

    fn inner(&self) -> MutexGuard<'_, Inner> {
        self.inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn connected(&self, agent: Agent) -> Connected {
        let access = (self.open)(&agent.name);
        access.set_hours(self.hours.load(Ordering::Relaxed));
        // The key is what admits a caller, so the Host header decides nothing.
        let config = StreamableHttpServerConfig::default().disable_allowed_hosts();
        let served = access.clone();
        let mcp = StreamableHttpService::new(
            move || Ok(Server(served.clone())),
            Arc::new(LocalSessionManager::default()),
            config,
        );
        Connected { agent, access, mcp }
    }

    /// The agents of an earlier run, and how to keep changes to them.
    pub fn load(&self, agents: Vec<Agent>, save: Save) {
        let connected = agents.into_iter().map(|a| self.connected(a)).collect();
        let mut inner = self.inner();
        inner.connected = connected;
        inner.save = Some(save);
    }

    /// A code that connects the agent `id`, once. An earlier one ends.
    pub fn invite(&self, id: &str, name: &str) -> Result<String, String> {
        let name = plain(name);
        if id.is_empty() || name.is_empty() {
            return Err("an agent needs an id and a name".into());
        }
        let code = short_code()?;
        let mut inner = self.inner();
        inner.invites.retain(|invite| invite.id != id);
        inner.wrong = 0;
        inner.invites.push(Invite {
            id: id.into(),
            name,
            code: hash(&code),
            until: Instant::now() + CODE,
        });
        Ok(code)
    }

    /// The key for a code, for the machine that brought it.
    async fn redeem(&self, code: &str, address: IpAddr) -> Result<String, StatusCode> {
        let code = hash(&code.to_uppercase());
        let invite = {
            let mut inner = self.inner();
            inner.invites.retain(|i| i.until > Instant::now());
            let found = inner.invites.iter().position(|i| i.code == code);
            let Some(found) = found else {
                inner.wrong += 1;
                if inner.wrong >= GUESSES {
                    inner.invites.clear();
                }
                return Err(StatusCode::FORBIDDEN);
            };
            inner.invites.remove(found)
        };
        let key = secret().map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
        let agent = Agent {
            id: invite.id,
            name: invite.name,
            key: hash(&key),
            address,
            machine: machine(address).await,
            connected: now(),
            used: 0,
            reached: false,
        };
        let new = self.connected(agent);
        let (replaced, saved) = {
            let mut inner = self.inner();
            let (replaced, kept) = std::mem::take(&mut inner.connected)
                .into_iter()
                .partition::<Vec<_>, _>(|c| c.agent.id == new.agent.id);
            inner.connected = kept;
            inner.connected.push(new);
            (replaced, inner.save())
        };
        for old in replaced {
            old.access.stop().await;
        }
        // Without it the agent would be gone at the next launch.
        saved.map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
        Ok(key)
    }

    /// Cancels an agent's key and its code, and ends what it is doing.
    pub async fn disconnect(&self, id: &str) -> Result<(), String> {
        let (dropped, saved) = {
            let mut inner = self.inner();
            inner.invites.retain(|invite| invite.id != id);
            let (dropped, kept) = std::mem::take(&mut inner.connected)
                .into_iter()
                .partition::<Vec<_>, _>(|c| c.agent.id == id);
            inner.connected = kept;
            (dropped, inner.save())
        };
        for each in dropped {
            each.access.stop().await;
        }
        saved
    }

    /// Ends what every agent is doing and every waiting code. The agents stay,
    /// and their keys work again once the Mac answers again.
    pub async fn stop_all(&self) {
        let open: Vec<_> = {
            let mut inner = self.inner();
            inner.invites.clear();
            inner.connected.iter().map(|c| c.access.clone()).collect()
        };
        for access in open {
            access.stop().await;
        }
    }

    pub fn list(&self) -> Vec<AgentStatus> {
        let inner = self.inner();
        let waiting = |id: &str| {
            let now = Instant::now();
            inner.invites.iter().any(|i| i.id == id && i.until > now)
        };
        let mut list: Vec<AgentStatus> = inner
            .connected
            .iter()
            .map(|Connected { agent, access, .. }| AgentStatus {
                id: agent.id.clone(),
                name: agent.name.clone(),
                state: if access.left().is_some() {
                    "using"
                } else if waiting(&agent.id) {
                    "connecting"
                } else if agent.reached {
                    "connected"
                } else {
                    "disconnected"
                },
                machine: Some(agent.machine.clone()),
                used_at: Some(agent.used.max(access.used())).filter(|used| *used > 0),
            })
            .collect();
        for invite in &inner.invites {
            if waiting(&invite.id) && list.iter().all(|agent| agent.id != invite.id) {
                list.push(AgentStatus {
                    id: invite.id.clone(),
                    name: invite.name.clone(),
                    state: "connecting",
                    machine: None,
                    used_at: None,
                });
            }
        }
        list
    }

    pub fn set_hours(&self, hours: u64) {
        self.hours.store(hours, Ordering::Relaxed);
        for each in &self.inner().connected {
            each.access.set_hours(hours);
        }
    }

    /// Whether any agent may use the Mac now. Keeps when each last did.
    pub fn in_use(&self) -> bool {
        let mut inner = self.inner();
        if inner
            .connected
            .iter()
            .any(|c| c.access.used() > c.agent.used)
        {
            let _ = inner.save();
        }
        inner.connected.iter().any(|c| c.access.left().is_some())
    }

    /// The questions that wait, each with the agent that asks.
    pub fn questions(&self) -> Vec<(Arc<MacAccess>, Question)> {
        let inner = self.inner();
        let waiting = |c: &Connected| Some((c.access.clone(), c.access.question()?));
        inner.connected.iter().filter_map(waiting).collect()
    }

    fn with_view(&self, view: &str) -> Option<Arc<MacAccess>> {
        let inner = self.inner();
        let found = inner.connected.iter().find(|c| c.access.shows(view))?;
        Some(found.access.clone())
    }

    fn admit(
        &self,
        headers: &HeaderMap,
        address: IpAddr,
    ) -> Option<StreamableHttpService<Server, LocalSessionManager>> {
        // Hashes are compared, so the time tells nothing about a key.
        let key = hash(
            headers
                .get(AUTHORIZATION)?
                .to_str()
                .ok()?
                .strip_prefix("Bearer ")?,
        );
        let mut inner = self.inner();
        let caller = inner
            .connected
            .iter_mut()
            .find(|c| c.agent.key == key && c.agent.address == address)?;
        let mcp = caller.mcp.clone();
        if !std::mem::replace(&mut caller.agent.reached, true) {
            // Only what Settings says depends on it, so the call goes on.
            let _ = inner.save();
        }
        Some(mcp)
    }

    /// One line from `mac` in a terminal, and its answer. `allow` and `deny`
    /// take an agent's name; without one they answer whoever is asking.
    async fn command_line(&self, line: &str) -> String {
        let (word, name) = line.trim().split_once(' ').unwrap_or((line.trim(), ""));
        let all: Vec<Arc<MacAccess>> = self
            .inner()
            .connected
            .iter()
            .map(|c| c.access.clone())
            .collect();
        let names = || {
            let names: Vec<&str> = all.iter().map(|access| access.name()).collect();
            names.join(", ")
        };
        let named = |access: &&Arc<MacAccess>| {
            name.is_empty() || access.name().to_lowercase() == name.trim().to_lowercase()
        };
        match word {
            "allow" | "deny" => {
                let mut chosen: Vec<_> = all.iter().filter(named).collect();
                if name.is_empty() && chosen.iter().any(|access| access.is_asking()) {
                    chosen.retain(|access| access.is_asking());
                }
                match chosen[..] {
                    [] if all.is_empty() => {
                        "No agent is connected. Connect one in AOS, Settings, Computer use.".into()
                    }
                    [] => format!("No such agent. Connected: {}", names()),
                    [one] => one.command_line(word).await,
                    _ if word == "deny" && name.is_empty() => {
                        let mut answers = Vec::new();
                        for access in chosen {
                            answers.push(access.command_line(word).await);
                        }
                        answers.join("\n")
                    }
                    _ => format!(
                        "Which agent? Add its name: mac {word} <name>. Connected: {}",
                        names()
                    ),
                }
            }
            "stop" => {
                for access in &all {
                    access.stop().await;
                }
                "Stopped. No agent can use this Mac.".into()
            }
            "status" => {
                let mut answers = Vec::new();
                for access in &all {
                    answers.extend(access.status());
                }
                if answers.is_empty() {
                    answers.push("No agent can use this Mac.".into());
                }
                answers.join("\n")
            }
            _ => USAGE.into(),
        }
    }
}

/// A machine's short name on the tailnet, or its address.
async fn machine(address: IpAddr) -> String {
    match full_name(address).await {
        Some(name) => name.split('.').next().unwrap_or(&name).to_owned(),
        None => address.to_string(),
    }
}

/// Where other machines reach this one: its Tailscale name, which outlives a
/// change of address, or the address while Tailscale gives no name.
pub async fn host(address: IpAddr) -> String {
    host_from(full_name(address).await, address)
}

fn host_from(name: Option<String>, address: IpAddr) -> String {
    name.filter(|name| name.ends_with(".ts.net"))
        .unwrap_or_else(|| address.to_string())
}

/// Asks Tailscale's own resolver, which every machine on a tailnet has at this
/// address. The system's lookup also asks the local network, and macOS then
/// asks the person to allow that.
const MAGIC_DNS: (Ipv4Addr, u16) = (Ipv4Addr::new(100, 100, 100, 100), 53);

async fn full_name(address: IpAddr) -> Option<String> {
    let IpAddr::V4(v4) = address else { return None };
    let ask = async {
        let socket = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)).await.ok()?;
        socket.connect(MAGIC_DNS).await.ok()?;
        let question = name_question(v4);
        socket.send(&question).await.ok()?;
        let mut answer = [0u8; 512];
        let length = socket.recv(&mut answer).await.ok()?;
        name_answer(&question, &answer[..length])
    };
    tokio::time::timeout(Duration::from_secs(1), ask)
        .await
        .ok()?
}

const PTR_IN: [u8; 4] = [0, 12, 0, 1];

/// A DNS query for the name of `address` (RFC 1035, PTR in `in-addr.arpa`).
fn name_question(address: Ipv4Addr) -> Vec<u8> {
    let mut query = vec![0x41, 0x4f, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0];
    let [a, b, c, d] = address.octets();
    for label in [d, c, b, a].map(|n| n.to_string()) {
        query.push(label.len() as u8);
        query.extend(label.as_bytes());
    }
    query.extend(b"\x07in-addr\x04arpa\0");
    query.extend(PTR_IN);
    query
}

/// The first name in the answer to `question`, which a server repeats after
/// its own header.
fn name_answer(question: &[u8], answer: &[u8]) -> Option<String> {
    let ok = answer.get(..2)? == &question[..2] && answer.get(3)? & 0x0f == 0;
    let count = u16::from_be_bytes([*answer.get(6)?, *answer.get(7)?]);
    if !ok || count == 0 || answer.get(12..question.len())? != &question[12..] {
        return None;
    }
    let (_, record) = read_name(answer, question.len())?;
    if answer.get(record..record + 4)? != PTR_IN {
        return None;
    }
    // The type and class, how long it may be kept, and the data's length.
    let (name, _) = read_name(answer, record + 10)?;
    (!name.is_empty()).then_some(name)
}

/// The name at `at`, and where what follows it starts. A name may end in a
/// pointer to an earlier one.
fn read_name(message: &[u8], mut at: usize) -> Option<(String, usize)> {
    let mut labels = Vec::new();
    let mut after = None;
    // A name has at most 127 labels, so a loop of pointers ends here.
    for _ in 0..128 {
        let length = usize::from(*message.get(at)?);
        if length == 0 {
            return Some((labels.join("."), after.unwrap_or(at + 1)));
        }
        if length & 0xc0 == 0xc0 {
            after.get_or_insert(at + 2);
            at = (length & 0x3f) << 8 | usize::from(*message.get(at + 1)?);
        } else {
            let label = message.get(at + 1..at + 1 + length)?;
            labels.push(std::str::from_utf8(label).ok()?);
            at += 1 + length;
        }
    }
    None
}

/// Serves each agent its tools at `/mcp`, and swaps codes for keys at
/// `/connect`, and phones the questions at `/phone`. Dropping it closes the
/// open connections too.
pub async fn serve(
    agents: Arc<MacAgents>,
    phones: Arc<MacPhones>,
    listener: TcpListener,
) -> std::io::Result<()> {
    let all = agents.clone();
    let find: FindView = Arc::new(move |view| all.with_view(view));
    // It keeps no sessions, so callers without a key leave nothing behind.
    let view = StreamableHttpService::new(
        move || Ok(ViewServer(find.clone())),
        Arc::new(NeverSessionManager::default()),
        StreamableHttpServerConfig::default()
            .disable_allowed_hosts()
            .with_legacy_session_mode(false)
            .with_json_response(true),
    );
    let app = Router::new()
        .route("/connect", post(connect).layer(DefaultBodyLimit::max(1024)))
        .fallback(mcp)
        .layer(Extension(view))
        .with_state(agents)
        .merge(phones.routes())
        .into_make_service_with_connect_info::<SocketAddr>();
    axum::serve(listener, app).await
}

async fn connect(
    State(agents): State<Arc<MacAgents>>,
    ConnectInfo(from): ConnectInfo<SocketAddr>,
    code: String,
) -> Response {
    match agents.redeem(code.trim(), from.ip()).await {
        Ok(key) => key.into_response(),
        Err(StatusCode::FORBIDDEN) => (
            StatusCode::FORBIDDEN,
            "This code was used already or is over ten minutes old. Ask the person to press Connect again in AOS on their Mac.",
        )
            .into_response(),
        Err(status) => status.into_response(),
    }
}

async fn mcp(
    State(agents): State<Arc<MacAgents>>,
    Extension(view): Extension<StreamableHttpService<ViewServer, NeverSessionManager>>,
    ConnectInfo(from): ConnectInfo<SocketAddr>,
    request: Request,
) -> Response {
    if request.uri().path() != "/mcp" {
        return StatusCode::NOT_FOUND.into_response();
    }
    if !request.headers().contains_key(AUTHORIZATION) {
        return view.handle(request).await.map(Body::new);
    }
    let Some(service) = agents.admit(request.headers(), from.ip()) else {
        return (
            StatusCode::UNAUTHORIZED,
            "This key is not valid here. It works only from the machine that sent the code, until the person disconnects you or connects you again. Ask them to press Fix beside your name in AOS Settings.",
        )
            .into_response();
    };
    service.handle(request).await.map(Body::new)
}

/// Answers `mac …` from a terminal on this Mac. Only this user can open the
/// socket: its folder and the socket are theirs alone.
pub async fn serve_terminal(agents: Arc<MacAgents>, socket: UnixListener) {
    while let Ok((stream, _)) = socket.accept().await {
        let agents = agents.clone();
        tokio::spawn(async move {
            let (read, mut write) = stream.into_split();
            let mut line = String::new();
            if BufReader::new(read).read_line(&mut line).await.is_ok() {
                let answer = agents.command_line(&line).await;
                let _ = write.write_all(answer.as_bytes()).await;
            }
        });
    }
}

#[cfg(test)]
#[path = "mac_agents_tests.rs"]
mod tests;
