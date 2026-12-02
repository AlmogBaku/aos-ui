//! The page's only way to a socket: `socket_open` dials `wss://` on exactly
//! the stored host and port (`connect::AddressState::socket_url`).
//!
//! The websocket plugin exposes no Rust API to wrap (its `connect` command and
//! connection manager are private, tauri-plugin-websocket-2.5.0/src/lib.rs),
//! so the shell uses the same library and TLS setup: tokio-tungstenite 0.29,
//! rustls with ring, webpki roots. The upgrade request carries only Host,
//! Connection, Upgrade, Sec-WebSocket-Version and Sec-WebSocket-Key, so no
//! `Origin` header (tungstenite-0.29.0/src/handshake/client.rs,
//! `generate_request`); the probe measured that on the Mac.

use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicBool, AtomicU32, Ordering},
        Arc,
    },
    time::Duration,
};

use base64::Engine;
use futures_util::{stream::SplitSink, SinkExt, StreamExt};
use serde::Serialize;
use tauri::{async_runtime::JoinHandle, ipc::Channel, AppHandle, Manager, Runtime, State};
use tokio_tungstenite::{
    tungstenite::{
        client::IntoClientRequest,
        protocol::{frame::coding::CloseCode, CloseFrame},
        Message,
    },
    MaybeTlsStream, WebSocketStream,
};

use crate::shell::Shell;

const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(20);
/// How long a close waits for the peer's answer before the socket is ended
/// anyway, as a browser does.
const CLOSE_TIMEOUT: Duration = Duration::from_secs(5);
/// The close code a browser reports for a close that had no answer.
const ABNORMAL_CLOSURE: u16 = 1006;

type WsSink = SplitSink<WebSocketStream<MaybeTlsStream<tokio::net::TcpStream>>, Message>;

/// `ShellSocketEvent` in `src/host/shell-contract.ts`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum SocketEvent {
    Text { data: String },
    /// Base64 of the frame's bytes.
    Binary { data: String },
    Close { code: Option<u16>, reason: Option<String> },
    Error { message: String },
    /// The stream ended without a close frame.
    Ended,
}

struct OpenSocket {
    sink: tokio::sync::Mutex<WsSink>,
    reader: JoinHandle<()>,
    on_event: Channel<SocketEvent>,
    /// Set by whichever sends the socket's last event: the reader, or a close
    /// that ran out of time. The page gets exactly one.
    ended: Arc<AtomicBool>,
}

/// Claims the socket's last event; true only for the first caller.
fn claim_end(ended: &AtomicBool) -> bool {
    !ended.swap(true, Ordering::SeqCst)
}

#[derive(Default)]
pub struct Sockets {
    open: tokio::sync::Mutex<HashMap<u32, Arc<OpenSocket>>>,
    next: AtomicU32,
}

impl Sockets {
    /// Ends every socket without a close handshake (address forgotten).
    pub async fn drop_all(&self) {
        for (_, socket) in self.open.lock().await.drain() {
            socket.reader.abort();
        }
    }

    async fn get(&self, id: u32) -> Result<Arc<OpenSocket>, String> {
        self.open
            .lock()
            .await
            .get(&id)
            .cloned()
            .ok_or_else(|| "no such socket".to_string())
    }
}

/// What one incoming message becomes, and whether the stream is over.
fn event_of(message: Result<Message, tokio_tungstenite::tungstenite::Error>) -> Option<(SocketEvent, bool)> {
    match message {
        Ok(Message::Text(text)) => Some((
            SocketEvent::Text {
                data: text.as_str().to_owned(),
            },
            false,
        )),
        Ok(Message::Binary(bytes)) => Some((
            SocketEvent::Binary {
                data: base64::engine::general_purpose::STANDARD.encode(&bytes),
            },
            false,
        )),
        // Pings are answered by tungstenite itself.
        Ok(Message::Ping(_)) | Ok(Message::Pong(_)) | Ok(Message::Frame(_)) => None,
        Ok(Message::Close(frame)) => Some((
            SocketEvent::Close {
                code: frame.as_ref().map(|f| u16::from(f.code)),
                reason: frame.as_ref().map(|f| f.reason.as_str().to_owned()),
            },
            true,
        )),
        Err(e) => Some((
            SocketEvent::Error {
                message: e.to_string(),
            },
            true,
        )),
    }
}

/// `socket_open({ url, onEvent })`: resolves with the socket id once the
/// upgrade completed.
#[tauri::command]
pub async fn socket_open<R: Runtime>(
    app: AppHandle<R>,
    shell: State<'_, Shell>,
    url: String,
    on_event: Channel<SocketEvent>,
) -> Result<u32, String> {
    let target = shell.address_state().socket_url(&url)?;
    let request = target
        .as_str()
        .into_client_request()
        .map_err(|e| e.to_string())?;
    let (stream, _response) = tokio::time::timeout(
        HANDSHAKE_TIMEOUT,
        tokio_tungstenite::connect_async_tls_with_config(request, None, false, None),
    )
    .await
    .map_err(|_| "socket connect timed out".to_string())?
    .map_err(|e| format!("socket connect failed: {e}"))?;

    // The address may have been forgotten while the upgrade ran.
    shell.address_state().socket_url(&url)?;

    let sockets = &shell.sockets;
    let id = sockets.next.fetch_add(1, Ordering::Relaxed) + 1;
    let (sink, mut source) = stream.split();
    let ended = Arc::new(AtomicBool::new(false));
    let mut open = sockets.open.lock().await;
    let reader = tauri::async_runtime::spawn({
        let on_event = on_event.clone();
        let ended = ended.clone();
        async move {
            let mut last_event = SocketEvent::Ended;
            while let Some(message) = source.next().await {
                let Some((event, last)) = event_of(message) else {
                    continue;
                };
                if last {
                    last_event = event;
                    break;
                }
                let _ = on_event.send(event);
            }
            if claim_end(&ended) {
                let _ = on_event.send(last_event);
            }
            app.state::<Shell>().sockets.open.lock().await.remove(&id);
        }
    });
    open.insert(
        id,
        Arc::new(OpenSocket {
            sink: tokio::sync::Mutex::new(sink),
            reader,
            on_event,
            ended,
        }),
    );
    Ok(id)
}

/// `socket_send({ id, text })`.
#[tauri::command]
pub async fn socket_send(shell: State<'_, Shell>, id: u32, text: String) -> Result<(), String> {
    let socket = shell.sockets.get(id).await?;
    let mut sink = socket.sink.lock().await;
    sink.send(Message::text(text)).await.map_err(|e| e.to_string())
}

/// `socket_close({ id, code, reason })`: sends a close frame; the peer's
/// answer arrives as a `close` event. A peer that does not answer within
/// [`CLOSE_TIMEOUT`] is cut off, and the page gets `close` with code 1006.
#[tauri::command]
pub async fn socket_close<R: Runtime>(
    app: AppHandle<R>,
    shell: State<'_, Shell>,
    id: u32,
    code: Option<u16>,
    reason: Option<String>,
) -> Result<(), String> {
    let socket = shell.sockets.get(id).await?;
    let frame = code.map(|code| CloseFrame {
        code: CloseCode::from(code),
        reason: reason.unwrap_or_default().into(),
    });
    // Started first: a send the peer never reads must not hold the close up.
    tauri::async_runtime::spawn({
        let socket = socket.clone();
        async move {
            tokio::time::sleep(CLOSE_TIMEOUT).await;
            if give_up(&socket.ended, &socket.reader, &socket.on_event) {
                app.state::<Shell>().sockets.open.lock().await.remove(&id);
            }
        }
    });
    let mut sink = socket.sink.lock().await;
    sink.send(Message::Close(frame)).await.map_err(|e| e.to_string())
}

/// Ends a socket whose close was not answered: the reader stops, and the page
/// gets the close a browser reports. Nothing, if the socket already ended.
fn give_up(ended: &AtomicBool, reader: &JoinHandle<()>, on_event: &Channel<SocketEvent>) -> bool {
    if !claim_end(ended) {
        return false;
    }
    reader.abort();
    let _ = on_event.send(SocketEvent::Close {
        code: Some(ABNORMAL_CLOSURE),
        reason: None,
    });
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio_tungstenite::tungstenite::Bytes;

    #[test]
    fn events_serialize_as_the_contract_spells_them() {
        let cases = [
            (
                SocketEvent::Text { data: "{}".into() },
                serde_json::json!({ "kind": "text", "data": "{}" }),
            ),
            (
                SocketEvent::Binary { data: "AAE=".into() },
                serde_json::json!({ "kind": "binary", "data": "AAE=" }),
            ),
            (
                SocketEvent::Close {
                    code: Some(4001),
                    reason: Some("bye".into()),
                },
                serde_json::json!({ "kind": "close", "code": 4001, "reason": "bye" }),
            ),
            (
                SocketEvent::Close {
                    code: None,
                    reason: None,
                },
                serde_json::json!({ "kind": "close", "code": null, "reason": null }),
            ),
            (
                SocketEvent::Error { message: "x".into() },
                serde_json::json!({ "kind": "error", "message": "x" }),
            ),
            (SocketEvent::Ended, serde_json::json!({ "kind": "ended" })),
        ];
        for (event, expected) in cases {
            assert_eq!(serde_json::to_value(&event).unwrap(), expected);
        }
    }

    #[test]
    fn close_code_reaches_the_page_unchanged() {
        let (event, last) = event_of(Ok(Message::Close(Some(CloseFrame {
            code: CloseCode::from(4409),
            reason: "version".into(),
        }))))
        .unwrap();
        assert!(last);
        assert_eq!(
            event,
            SocketEvent::Close {
                code: Some(4409),
                reason: Some("version".into())
            }
        );
    }

    #[test]
    fn an_unanswered_close_ends_the_socket_once() {
        let sent = Arc::new(std::sync::Mutex::new(Vec::new()));
        let on_event = Channel::new({
            let sent = sent.clone();
            move |body| {
                if let tauri::ipc::InvokeResponseBody::Json(json) = body {
                    sent.lock().unwrap().push(json);
                }
                Ok(())
            }
        });
        // A reader still waiting on a peer that never answers.
        let reader = tauri::async_runtime::spawn(std::future::pending::<()>());
        let ended = AtomicBool::new(false);

        assert!(give_up(&ended, &reader, &on_event));
        assert!(!give_up(&ended, &reader, &on_event), "a second end sends nothing");
        let sent = sent.lock().unwrap();
        assert_eq!(sent.len(), 1);
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&sent[0]).unwrap(),
            serde_json::json!({ "kind": "close", "code": 1006, "reason": null })
        );
    }

    #[test]
    fn a_socket_whose_reader_ended_is_not_ended_again() {
        let ended = AtomicBool::new(false);
        assert!(claim_end(&ended), "the reader's last event");
        assert!(!claim_end(&ended), "the close timeout then sends nothing");
    }

    #[test]
    fn binary_frames_are_not_dropped() {
        let (event, last) = event_of(Ok(Message::Binary(Bytes::from_static(&[0, 1])))).unwrap();
        assert!(!last);
        assert_eq!(event, SocketEvent::Binary { data: "AAE=".into() });
        assert!(event_of(Ok(Message::Ping(Bytes::new()))).is_none());
    }
}
