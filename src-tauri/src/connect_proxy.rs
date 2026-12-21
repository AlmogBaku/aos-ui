//! The shell's local HTTP CONNECT proxy, on `127.0.0.1` only.
//!
//! In the built-in Tailscale mode everything that talks to the deployment
//! goes through it: both webviews (`proxy_url`), the page's http plugin
//! (`proxy` on each request), the shell's own requests (`NativeFetch`) and
//! its socket (`socket.rs`). It sends exactly the stored gateway host, on the
//! stored port and on the MCP App sandbox port, over the tailnet
//! (`tailscale_dial`); while an address is being validated, only that
//! address. Every other host goes over the normal network, as it would
//! without the proxy.
//!
//! The gateway probe (`tailscale::find_gateways`) runs its own instance of
//! this proxy (`shell.rs`, `ProbeProxy`): it sends only the online peers being
//! probed, on port 443, over the tailnet, only while the probe runs, and
//! refuses every other host.
//!
//! The proxy takes no credential: any process on the device can use it, and
//! through it reach the gateway host as this device's Tailscale identity.
//! That is accepted on a personal device (`docs/native-app.md`).
//!
//! A webview's proxy is fixed when it is created, so the proxy keeps its port
//! for the life of the process. iOS can reclaim a listening socket while the
//! app is suspended, leaving it listening on nothing after it resumes (Apple
//! TN2277). So the listener is bound again on the same port when it fails,
//! with a growing pause between attempts, and when the app returns to the
//! foreground ([`ConnectProxy::rebind`]).

use std::{
    future::Future,
    io,
    net::{Ipv4Addr, SocketAddr},
    pin::Pin,
    sync::Arc,
    time::Duration,
};

use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt},
    net::{TcpListener, TcpStream},
};
use url::Url;

/// The longest request head the proxy reads.
const HEAD_LIMIT: usize = 8 * 1024;
const HEAD_TIMEOUT: Duration = Duration::from_secs(10);
const PLAIN_CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
/// The longest a tailnet dial may take, the wait for the node to run
/// included; past it the client gets a 502 and the page tries again.
pub(crate) const TAILNET_DIAL_TIMEOUT: Duration =
    Duration::from_secs(crate::tailscale::RUNNING_WAIT.as_secs() + 15);
/// The most tailnet dials in flight at once. A dial cannot be called off once
/// it is in libtailscale, so one that wedges keeps its thread until the
/// library returns; this keeps such dials from taking every blocking thread.
const TAILNET_DIALS_IN_FLIGHT: usize = 32;
/// The pause before binding a failed listener again, doubled after each
/// failure up to the maximum, and back to the minimum once a client is
/// accepted.
const REBIND_PAUSE_MIN: Duration = Duration::from_millis(100);
const REBIND_PAUSE_MAX: Duration = Duration::from_secs(5);

/// One `host:port` the proxy sends over the tailnet. `host` is lowercase
/// with no trailing dot.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Target {
    pub host: String,
    pub port: u16,
}

impl Target {
    pub fn new(host: &str, port: u16) -> Self {
        Self {
            host: normalize_host(host),
            port,
        }
    }

    /// The host and port of an `https://` origin.
    pub fn of_origin(origin: &str) -> Option<Self> {
        let url = Url::parse(origin).ok()?;
        Some(Self::new(url.host_str()?, url.port_or_known_default()?))
    }
}

fn normalize_host(host: &str) -> String {
    host.trim_start_matches('[')
        .trim_end_matches(']')
        .trim_end_matches('.')
        .to_ascii_lowercase()
}

/// Which connections go over the tailnet right now.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Policy {
    pub tailnet: Vec<Target>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Route {
    Tailnet,
    Plain,
}

impl Policy {
    /// While `validating` is set, only that address; otherwise the stored
    /// gateway on its own port and, on the same host, the sandbox port.
    pub fn new(stored: Option<&str>, sandbox_port: Option<u16>, validating: Option<&str>) -> Self {
        if let Some(validating) = validating {
            return Self {
                tailnet: Target::of_origin(validating).into_iter().collect(),
            };
        }
        let Some(gateway) = stored.and_then(Target::of_origin) else {
            return Self::default();
        };
        let mut tailnet = vec![gateway.clone()];
        if let Some(port) = sandbox_port.filter(|p| *p != gateway.port) {
            tailnet.push(Target::new(&gateway.host, port));
        }
        Self { tailnet }
    }

    pub fn route(&self, host: &str, port: u16) -> Route {
        let target = Target::new(host, port);
        if self.tailnet.contains(&target) {
            Route::Tailnet
        } else {
            Route::Plain
        }
    }
}

/// A connected byte stream.
pub trait Stream: AsyncRead + AsyncWrite + Unpin + Send {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send> Stream for T {}

pub type Dialing = Pin<Box<dyn Future<Output = io::Result<Box<dyn Stream>>> + Send>>;

/// Opens a TCP connection to `host:port`.
pub trait Dialer: Send + Sync {
    fn dial(&self, host: String, port: u16) -> Dialing;
}

/// The normal network.
pub struct PlainDialer;

impl Dialer for PlainDialer {
    fn dial(&self, host: String, port: u16) -> Dialing {
        Box::pin(async move {
            let stream = tokio::time::timeout(
                PLAIN_CONNECT_TIMEOUT,
                TcpStream::connect((host.as_str(), port)),
            )
            .await
            .map_err(|_| io::Error::new(io::ErrorKind::TimedOut, "connect timed out"))??;
            Ok(Box::new(stream) as Box<dyn Stream>)
        })
    }
}

/// No network: refuses every dial. The gateway probe's proxy routes every
/// host it was not told to probe here, so it is never an open proxy.
pub struct RefuseDialer;

impl Dialer for RefuseDialer {
    fn dial(&self, _host: String, _port: u16) -> Dialing {
        Box::pin(async {
            Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "not a probed peer",
            ))
        })
    }
}

/// The built-in Tailscale node. The dial blocks until the node runs (or
/// refuses at once when it needs sign-in), so it runs off the async threads,
/// and fails once it takes longer than its timeout.
pub struct TailnetDialer {
    tailnet: Arc<crate::tailscale::Tailnet>,
    timeout: Duration,
    in_flight: Arc<tokio::sync::Semaphore>,
}

impl TailnetDialer {
    pub fn new(tailnet: Arc<crate::tailscale::Tailnet>) -> Self {
        Self::with_timeout(tailnet, TAILNET_DIAL_TIMEOUT)
    }

    fn with_timeout(tailnet: Arc<crate::tailscale::Tailnet>, timeout: Duration) -> Self {
        Self {
            tailnet,
            timeout,
            in_flight: Arc::new(tokio::sync::Semaphore::new(TAILNET_DIALS_IN_FLIGHT)),
        }
    }
}

impl Dialer for TailnetDialer {
    fn dial(&self, host: String, port: u16) -> Dialing {
        let (tailnet, in_flight, timeout) =
            (self.tailnet.clone(), self.in_flight.clone(), self.timeout);
        Box::pin(async move {
            let dialing = async move {
                let permit = in_flight.acquire_owned().await.map_err(io::Error::other)?;
                // The permit stays with the thread, so a dial that outlives
                // the timeout still counts until libtailscale returns; its
                // connection, if one comes, is then dropped.
                tokio::task::spawn_blocking(move || {
                    let _permit = permit;
                    tailnet.dial(&host, port)
                })
                .await
                .map_err(io::Error::other)?
                .map_err(io::Error::other)
            };
            let stream = tokio::time::timeout(timeout, dialing)
                .await
                .map_err(|_| io::Error::new(io::ErrorKind::TimedOut, "tailnet dial timed out"))??;
            stream.set_nonblocking(true)?;
            Ok(Box::new(tokio::net::UnixStream::from_std(stream)?) as Box<dyn Stream>)
        })
    }
}

/// Where the proxy reads its policy from, on each connection.
pub type PolicySource = Arc<dyn Fn() -> Policy + Send + Sync>;

/// A request to bind the listener again; answered with the bind's outcome.
type Rebind = tokio::sync::oneshot::Sender<io::Result<()>>;

/// The running proxy.
pub struct ConnectProxy {
    address: SocketAddr,
    /// Rebind requests to the accept loop ([`Self::rebind`]), which only the
    /// app on iOS sends, when it returns to the foreground.
    #[cfg_attr(not(mobile), allow(dead_code))]
    rebind: tokio::sync::mpsc::UnboundedSender<Rebind>,
}

impl ConnectProxy {
    /// Binds `127.0.0.1` on a port the OS picks and serves until the process
    /// ends, on that port only.
    pub async fn start(
        policy: PolicySource,
        tailnet: Arc<dyn Dialer>,
        plain: Arc<dyn Dialer>,
    ) -> io::Result<Self> {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await?;
        let address = listener.local_addr()?;
        let (rebind, requests) = tokio::sync::mpsc::unbounded_channel();
        // The loop keeps a sender, so it serves on after this handle is gone.
        let keep = rebind.clone();
        tokio::spawn(accept_loop(
            listener,
            address,
            requests,
            keep,
            move |client| {
                let (policy, tailnet, plain) = (policy.clone(), tailnet.clone(), plain.clone());
                tokio::spawn(async move {
                    let _ = serve(client, &policy(), tailnet.as_ref(), plain.as_ref()).await;
                });
            },
        ));
        Ok(Self { address, rebind })
    }

    /// Drops the listener and binds the same address again, as the shell does
    /// when the app returns to the foreground. Connections already accepted
    /// are left as they are. When the bind fails, the proxy keeps trying.
    #[cfg_attr(not(mobile), allow(dead_code))]
    pub async fn rebind(&self) -> io::Result<()> {
        let (answer, answered) = tokio::sync::oneshot::channel();
        let stopped = || io::Error::other("the proxy has stopped");
        self.rebind.send(answer).map_err(|_| stopped())?;
        answered.await.map_err(|_| stopped())?
    }

    pub fn address(&self) -> SocketAddr {
        self.address
    }

    /// `http://127.0.0.1:<port>`, as the webviews and the http plugin take it.
    pub fn url(&self) -> String {
        format!("http://{}", self.address)
    }
}

/// What woke the accept loop.
enum Woken {
    Accepted(io::Result<TcpStream>),
    Rebind(Option<Rebind>),
}

/// Accepts clients on `address` for good. A listener whose accept fails is
/// dropped and `address` bound again after a pause that doubles while it
/// keeps failing (an error about one client costs no more than a fresh
/// bind); a rebind request drops the listener and binds `address` again at
/// once.
async fn accept_loop(
    listener: TcpListener,
    address: SocketAddr,
    mut requests: tokio::sync::mpsc::UnboundedReceiver<Rebind>,
    _keep: tokio::sync::mpsc::UnboundedSender<Rebind>,
    accepted: impl Fn(TcpStream),
) {
    let mut listener = Some(listener);
    let mut pause = REBIND_PAUSE_MIN;
    loop {
        let woken = match &listener {
            Some(current) => tokio::select! {
                result = current.accept() => Woken::Accepted(result.map(|(client, _)| client)),
                request = requests.recv() => Woken::Rebind(request),
            },
            None => {
                let woken = tokio::select! {
                    () = tokio::time::sleep(pause) => Woken::Rebind(None),
                    request = requests.recv() => Woken::Rebind(request),
                };
                pause = (pause * 2).min(REBIND_PAUSE_MAX);
                woken
            }
        };
        let request = match woken {
            Woken::Accepted(Ok(client)) => {
                pause = REBIND_PAUSE_MIN;
                accepted(client);
                continue;
            }
            Woken::Accepted(Err(error)) => {
                eprintln!("aos-ui shell: local proxy: {error}; binding {address} again");
                listener = None;
                continue;
            }
            Woken::Rebind(request) => request,
        };
        // The old listener goes first, so the new one can take its port.
        listener = None;
        let answer = match TcpListener::bind(address).await {
            Ok(bound) => {
                listener = Some(bound);
                Ok(())
            }
            Err(error) => Err(error),
        };
        if let Some(request) = request {
            let _ = request.send(answer);
        }
    }
}

/// Reads up to the end of the request head; returns the head and any bytes
/// the client sent after it.
async fn read_head<S: AsyncRead + Unpin>(stream: &mut S) -> io::Result<(String, Vec<u8>)> {
    let mut buffer = Vec::with_capacity(1024);
    let mut chunk = [0u8; 1024];
    loop {
        if let Some(end) = buffer.windows(4).position(|w| w == b"\r\n\r\n") {
            let rest = buffer.split_off(end + 4);
            let head = String::from_utf8(buffer)
                .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "head is not UTF-8"))?;
            return Ok((head, rest));
        }
        if buffer.len() > HEAD_LIMIT {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "head too long"));
        }
        let read = stream.read(&mut chunk).await?;
        if read == 0 {
            return Err(io::ErrorKind::UnexpectedEof.into());
        }
        buffer.extend_from_slice(&chunk[..read]);
    }
}

/// The `host` and `port` of `CONNECT host:port HTTP/1.x`; nothing for any
/// other request.
pub fn parse_connect(head: &str) -> Option<(String, u16)> {
    let line = head.lines().next()?;
    let mut parts = line.split(' ');
    let (method, authority, version) = (parts.next()?, parts.next()?, parts.next()?);
    if method != "CONNECT" || !version.starts_with("HTTP/1.") || parts.next().is_some() {
        return None;
    }
    let (host, port) = authority.rsplit_once(':')?;
    let host = normalize_host(host);
    if host.is_empty() || host.contains(['/', '@', ' ']) {
        return None;
    }
    Some((host, port.parse().ok().filter(|p| *p != 0)?))
}

async fn serve(
    mut client: TcpStream,
    policy: &Policy,
    tailnet: &dyn Dialer,
    plain: &dyn Dialer,
) -> io::Result<()> {
    let (head, early) = tokio::time::timeout(HEAD_TIMEOUT, read_head(&mut client))
        .await
        .map_err(|_| io::Error::new(io::ErrorKind::TimedOut, "no request head"))??;
    let Some((host, port)) = parse_connect(&head) else {
        client
            .write_all(b"HTTP/1.1 405 Method Not Allowed\r\nAllow: CONNECT\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
            .await?;
        return Ok(());
    };
    let dialer = match policy.route(&host, port) {
        Route::Tailnet => tailnet,
        Route::Plain => plain,
    };
    let mut upstream = match dialer.dial(host, port).await {
        Ok(upstream) => upstream,
        Err(_) => {
            client
                .write_all(
                    b"HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                )
                .await?;
            return Ok(());
        }
    };
    client
        .write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n")
        .await?;
    if !early.is_empty() {
        upstream.write_all(&early).await?;
    }
    tokio::io::copy_bidirectional(&mut client, &mut upstream).await?;
    Ok(())
}

/// A TCP connection to `host:port` through the proxy at `proxy`, after the
/// CONNECT was answered 200.
pub async fn tunnel(proxy: SocketAddr, host: &str, port: u16) -> io::Result<TcpStream> {
    let mut stream = TcpStream::connect(proxy).await?;
    let authority = if host.contains(':') {
        format!("[{host}]:{port}")
    } else {
        format!("{host}:{port}")
    };
    stream
        .write_all(format!("CONNECT {authority} HTTP/1.1\r\nHost: {authority}\r\n\r\n").as_bytes())
        .await?;
    let (head, early) = tokio::time::timeout(HEAD_TIMEOUT, read_head(&mut stream))
        .await
        .map_err(|_| io::Error::new(io::ErrorKind::TimedOut, "the proxy did not answer"))??;
    let status = head.split_whitespace().nth(1).unwrap_or_default();
    if status != "200" || !early.is_empty() {
        return Err(io::Error::other(format!(
            "the proxy refused the connection (HTTP {status})"
        )));
    }
    Ok(stream)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    #[test]
    fn the_stored_gateway_and_its_sandbox_port_go_over_the_tailnet_and_nothing_else() {
        let policy = Policy::new(Some("https://aos.tail1234.ts.net"), Some(8443), None);
        let cases = [
            ("aos.tail1234.ts.net", 443, Route::Tailnet),
            ("AOS.tail1234.ts.net.", 443, Route::Tailnet),
            ("aos.tail1234.ts.net", 8443, Route::Tailnet),
            ("aos.tail1234.ts.net", 10000, Route::Plain),
            ("aos.tail1234.ts.net", 80, Route::Plain),
            ("sandbox.example.com", 443, Route::Plain),
            ("fonts.googleapis.com", 443, Route::Plain),
            ("other.tail1234.ts.net", 443, Route::Plain),
            ("aos.tail1234.ts.net.example.com", 443, Route::Plain),
        ];
        for (host, port, expected) in cases {
            assert_eq!(policy.route(host, port), expected, "{host}:{port}");
        }

        // A stored origin with its own port, and no sandbox on that host.
        let policy = Policy::new(Some("https://aos.tail1234.ts.net:8444"), None, None);
        assert_eq!(policy.route("aos.tail1234.ts.net", 8444), Route::Tailnet);
        assert_eq!(policy.route("aos.tail1234.ts.net", 443), Route::Plain);
        assert_eq!(policy.route("aos.tail1234.ts.net", 8443), Route::Plain);
    }

    #[test]
    fn during_validation_only_the_address_under_validation_goes_over_the_tailnet() {
        let policy = Policy::new(
            Some("https://aos.tail1234.ts.net"),
            Some(8443),
            Some("https://agents.tail1234.ts.net"),
        );
        assert_eq!(policy.route("agents.tail1234.ts.net", 443), Route::Tailnet);
        assert_eq!(policy.route("aos.tail1234.ts.net", 443), Route::Plain);
        assert_eq!(policy.route("aos.tail1234.ts.net", 8443), Route::Plain);
        assert_eq!(policy.route("agents.tail1234.ts.net", 8443), Route::Plain);
    }

    #[test]
    fn with_nothing_stored_everything_goes_over_the_normal_network() {
        let policy = Policy::new(None, Some(8443), None);
        assert_eq!(policy, Policy::default());
        assert_eq!(policy.route("aos.tail1234.ts.net", 443), Route::Plain);
    }

    #[test]
    fn only_connect_requests_are_understood() {
        assert_eq!(
            parse_connect("CONNECT aos.tail1234.ts.net:443 HTTP/1.1\r\nHost: x\r\n\r\n"),
            Some(("aos.tail1234.ts.net".into(), 443))
        );
        assert_eq!(
            parse_connect("CONNECT [fd7a:115c:a1e0::1]:443 HTTP/1.1\r\n"),
            Some(("fd7a:115c:a1e0::1".into(), 443))
        );
        for bad in [
            "GET http://aos.tail1234.ts.net/ HTTP/1.1",
            "CONNECT aos.tail1234.ts.net HTTP/1.1",
            "CONNECT aos.tail1234.ts.net:0 HTTP/1.1",
            "CONNECT :443 HTTP/1.1",
            "CONNECT user@aos.tail1234.ts.net:443 HTTP/1.1",
            "CONNECT aos.tail1234.ts.net:443 SPDY/3",
            "CONNECT aos.tail1234.ts.net:443 HTTP/1.1 extra",
            "",
        ] {
            assert_eq!(parse_connect(bad), None, "{bad:?}");
        }
    }

    /// A dialer that records where it was asked to go and echoes what it
    /// receives, prefixed with its name.
    struct Echo {
        name: &'static str,
        dials: Arc<Mutex<Vec<String>>>,
    }

    impl Dialer for Echo {
        fn dial(&self, host: String, port: u16) -> Dialing {
            self.dials
                .lock()
                .unwrap()
                .push(format!("{}:{host}:{port}", self.name));
            let name = self.name;
            Box::pin(async move {
                let (near, mut far) = tokio::io::duplex(1024);
                tokio::spawn(async move {
                    let mut buf = [0u8; 64];
                    while let Ok(n) = far.read(&mut buf).await {
                        if n == 0
                            || far.write_all(name.as_bytes()).await.is_err()
                            || far.write_all(&buf[..n]).await.is_err()
                        {
                            break;
                        }
                    }
                });
                Ok(Box::new(near) as Box<dyn Stream>)
            })
        }
    }

    async fn through(proxy: SocketAddr, host: &str, port: u16) -> String {
        let mut stream = tunnel(proxy, host, port).await.expect("tunnel");
        stream.write_all(b"ping").await.unwrap();
        let mut buf = [0u8; 16];
        let n = stream.read(&mut buf).await.unwrap();
        String::from_utf8_lossy(&buf[..n]).into_owned()
    }

    #[test]
    fn the_proxy_listens_on_loopback_and_dials_each_host_by_the_policy() {
        tauri::async_runtime::block_on(async {
            let dials = Arc::new(Mutex::new(Vec::new()));
            let proxy = ConnectProxy::start(
                Arc::new(|| Policy::new(Some("https://aos.tail1234.ts.net"), Some(8443), None)),
                Arc::new(Echo {
                    name: "tailnet",
                    dials: dials.clone(),
                }),
                Arc::new(Echo {
                    name: "plain",
                    dials: dials.clone(),
                }),
            )
            .await
            .unwrap();
            assert!(proxy.address().ip().is_loopback());
            assert_eq!(
                proxy.url(),
                format!("http://127.0.0.1:{}", proxy.address().port())
            );

            assert_eq!(
                through(proxy.address(), "aos.tail1234.ts.net", 443).await,
                "tailnetping"
            );
            assert_eq!(
                through(proxy.address(), "aos.tail1234.ts.net", 8443).await,
                "tailnetping"
            );
            assert_eq!(
                through(proxy.address(), "fonts.googleapis.com", 443).await,
                "plainping"
            );
            assert_eq!(
                dials.lock().unwrap().as_slice(),
                [
                    "tailnet:aos.tail1234.ts.net:443",
                    "tailnet:aos.tail1234.ts.net:8443",
                    "plain:fonts.googleapis.com:443"
                ]
            );

            // Anything but CONNECT is refused and dials nothing.
            let mut stream = TcpStream::connect(proxy.address()).await.unwrap();
            stream
                .write_all(b"GET http://aos.tail1234.ts.net/ HTTP/1.1\r\nHost: aos.tail1234.ts.net\r\n\r\n")
                .await
                .unwrap();
            let mut answer = String::new();
            stream.read_to_string(&mut answer).await.unwrap();
            assert!(answer.starts_with("HTTP/1.1 405"), "{answer}");
            assert_eq!(dials.lock().unwrap().len(), 3);
        });
    }

    #[test]
    fn a_listener_bound_again_keeps_its_port_and_serves_on_it() {
        tauri::async_runtime::block_on(async {
            let dials = Arc::new(Mutex::new(Vec::new()));
            let echo = || {
                Arc::new(Echo {
                    name: "tailnet",
                    dials: dials.clone(),
                })
            };
            let proxy = ConnectProxy::start(
                Arc::new(|| Policy::new(Some("https://aos.tail1234.ts.net"), None, None)),
                echo(),
                echo(),
            )
            .await
            .unwrap();
            // The webview's proxy URL was fixed with this address.
            let address = proxy.address();
            for _ in 0..2 {
                proxy.rebind().await.expect("bound again");
                assert_eq!(
                    through(address, "aos.tail1234.ts.net", 443).await,
                    "tailnetping"
                );
            }
            assert_eq!(dials.lock().unwrap().len(), 2);
        });
    }

    /// A running node whose dial does not return until the test ends.
    struct Wedged(Mutex<std::sync::mpsc::Receiver<()>>);

    impl crate::tailscale::Node for Wedged {
        fn start(&self, _dir: &std::path::Path, _hostname: &str) -> Result<(), String> {
            Ok(())
        }
        fn started(&self) -> bool {
            true
        }
        fn status_json(&self) -> Result<String, String> {
            Ok(crate::tailscale::fakes::status_json("Running"))
        }
        fn dial(&self, _address: &str) -> Result<std::os::unix::net::UnixStream, String> {
            let _ = self.0.lock().unwrap().recv();
            Err("released".into())
        }
        fn local_api(&self) -> Result<crate::tailscale::LocalApi, String> {
            Err("no local API".into())
        }
        fn close(&self) {}
    }

    #[test]
    fn a_tailnet_dial_that_does_not_return_fails_after_its_timeout() {
        tauri::async_runtime::block_on(async {
            let (release, wedged) = std::sync::mpsc::channel();
            let tailnet = Arc::new(crate::tailscale::Tailnet::new(Box::new(Wedged(
                Mutex::new(wedged),
            ))));
            let dialer = TailnetDialer::with_timeout(tailnet, Duration::from_millis(50));
            let outcome = tokio::time::timeout(
                Duration::from_secs(5),
                dialer.dial("aos.tail1234.ts.net".into(), 443),
            )
            .await
            .expect("the dial gave up on its own");
            assert_eq!(
                outcome.err().map(|e| e.kind()),
                Some(io::ErrorKind::TimedOut)
            );
            drop(release);
        });
    }

    struct Refusing;

    impl Dialer for Refusing {
        fn dial(&self, _host: String, _port: u16) -> Dialing {
            Box::pin(async { Err(io::Error::other("Tailscale needs sign-in")) })
        }
    }

    #[test]
    fn a_failed_dial_answers_502() {
        tauri::async_runtime::block_on(async {
            let proxy = ConnectProxy::start(
                Arc::new(|| Policy::new(Some("https://aos.tail1234.ts.net"), None, None)),
                Arc::new(Refusing),
                Arc::new(Refusing),
            )
            .await
            .unwrap();
            let error = tunnel(proxy.address(), "aos.tail1234.ts.net", 443)
                .await
                .unwrap_err();
            assert!(error.to_string().contains("502"), "{error}");
        });
    }
}
