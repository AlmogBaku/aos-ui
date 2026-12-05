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
/// refuses at once when it needs sign-in), so it runs off the async threads.
pub struct TailnetDialer(pub Arc<crate::tailscale::Tailnet>);

impl Dialer for TailnetDialer {
    fn dial(&self, host: String, port: u16) -> Dialing {
        let tailnet = self.0.clone();
        Box::pin(async move {
            let stream = tokio::task::spawn_blocking(move || tailnet.dial(&host, port))
                .await
                .map_err(io::Error::other)?
                .map_err(io::Error::other)?;
            stream.set_nonblocking(true)?;
            Ok(Box::new(tokio::net::UnixStream::from_std(stream)?) as Box<dyn Stream>)
        })
    }
}

/// Where the proxy reads its policy from, on each connection.
pub type PolicySource = Arc<dyn Fn() -> Policy + Send + Sync>;

/// The running proxy.
pub struct ConnectProxy {
    address: SocketAddr,
}

impl ConnectProxy {
    /// Binds `127.0.0.1` on a port the OS picks and serves until the process
    /// ends.
    pub async fn start(
        policy: PolicySource,
        tailnet: Arc<dyn Dialer>,
        plain: Arc<dyn Dialer>,
    ) -> io::Result<Self> {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await?;
        let address = listener.local_addr()?;
        tokio::spawn(async move {
            loop {
                let Ok((client, _)) = listener.accept().await else {
                    continue;
                };
                let (policy, tailnet, plain) = (policy.clone(), tailnet.clone(), plain.clone());
                tokio::spawn(async move {
                    let _ = serve(client, &policy(), tailnet.as_ref(), plain.as_ref()).await;
                });
            }
        });
        Ok(Self { address })
    }

    pub fn address(&self) -> SocketAddr {
        self.address
    }

    /// `http://127.0.0.1:<port>`, as the webviews and the http plugin take it.
    pub fn url(&self) -> String {
        format!("http://{}", self.address)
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
