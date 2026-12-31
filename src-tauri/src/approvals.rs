//! iOS: this iPhone answers when an agent asks to use a Mac it was paired
//! with (`mac_phones.rs` is the Mac's half).
//!
//! It talks to each Mac directly over Tailscale, never through the gateway.
//! The page shows a question and passes the answer on, but a yes is signed
//! here, for the question this phone itself read, with a key that iOS uses
//! only after Face ID (`ios_key.rs`). Each Mac has a key of its own, so none
//! can pass on another's question as its own.

use std::time::Duration;

use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use serde_json::json;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use url::{Host, Url};

use crate::{
    connect_proxy::{Dialer, TAILNET_DIAL_TIMEOUT},
    tailscale::{is_tailscale_address, parse_http_answer},
};

const TIMEOUT: Duration = Duration::from_secs(10);
/// The Camera starts AOS, whose Tailscale node then has to come up first.
const PAIR_TIMEOUT: Duration = Duration::from_secs(TAILNET_DIAL_TIMEOUT.as_secs() + 10);
const ANSWER_MAX: u64 = 64 * 1024;

/// A paired Mac, as the app config directory keeps it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Mac {
    /// Also the name of the key this iPhone signs with for it.
    id: String,
    name: String,
    url: Url,
    /// Reads its questions.
    key: String,
}

/// What the Mac's QR code holds.
#[derive(Debug, PartialEq)]
pub struct Link {
    name: String,
    url: Url,
    code: String,
}

/// `ShellMacQuestion` in `src/host/shell-contract.ts`.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Question {
    mac_id: String,
    mac: String,
    id: String,
    agent: String,
    hours: u64,
    /// The Mac is locked, so it takes no yes now.
    locked: bool,
}

#[cfg(test)]
impl Question {
    pub fn id(&self) -> &str {
        &self.id
    }
}

#[derive(Deserialize)]
struct Waiting {
    locked: bool,
    questions: Vec<Asked>,
}

#[derive(Deserialize)]
struct Asked {
    id: String,
    agent: String,
    hours: u64,
}

/// Reads `aos://pair-mac/?name=…&url=…&code=…`. Only a machine on a tailnet
/// can be paired: nothing else encrypts what is sent to it.
pub fn read_link(link: &str) -> Option<Link> {
    let link = Url::parse(link).ok()?;
    if link.scheme() != "aos" || link.host_str() != Some("pair-mac") {
        return None;
    }
    let value = |key: &str| {
        let found = link.query_pairs().find(|(name, _)| name == key)?;
        Some(found.1.into_owned()).filter(|value| !value.is_empty())
    };
    let url = Url::parse(&value("url")?).ok()?;
    let on_tailnet = match url.host()? {
        Host::Domain(name) => name.ends_with(".ts.net"),
        Host::Ipv4(ip) => is_tailscale_address(ip.into()),
        Host::Ipv6(ip) => is_tailscale_address(ip.into()),
    };
    (url.scheme() == "http" && on_tailnet).then_some(Link {
        name: value("name")?,
        url,
        code: value("code")?,
    })
}

/// What a yes signs, which the Mac makes again to check it.
pub fn statement(question: &Question) -> String {
    let Question {
        id, agent, hours, ..
    } = question;
    format!("aos-mac-allow\n{id}\n{agent}\n{hours}")
}

/// Why a request to a Mac failed.
#[derive(Debug, PartialEq)]
pub enum Failure {
    /// The Mac refused, with this HTTP status.
    Refused(u16),
    Unreached(String),
}

impl From<String> for Failure {
    fn from(why: String) -> Self {
        Self::Unreached(why)
    }
}

impl From<Failure> for String {
    fn from(failure: Failure) -> Self {
        match failure {
            Failure::Refused(status) => format!("the Mac answered {status}"),
            Failure::Unreached(why) => why,
        }
    }
}

/// One request to a Mac. HTTP/1.0, so the answer ends with the connection.
async fn request(
    dialer: &dyn Dialer,
    url: &Url,
    path: &str,
    key: &str,
    body: Option<String>,
    timeout: Duration,
) -> Result<String, Failure> {
    let host = url.host_str().ok_or("no host".to_owned())?.to_owned();
    let port = url.port_or_known_default().ok_or("no port".to_owned())?;
    let method = if body.is_some() { "POST" } else { "GET" };
    let body = body.unwrap_or_default();
    let head = format!(
        "{method} {path} HTTP/1.0\r\nHost: {host}:{port}\r\nAuthorization: Bearer {key}\r\nContent-Length: {}\r\n\r\n",
        body.len()
    );
    let exchange = async {
        let mut stream = dialer.dial(host, port).await?;
        stream.write_all((head + &body).as_bytes()).await?;
        let mut answer = Vec::new();
        stream.take(ANSWER_MAX).read_to_end(&mut answer).await?;
        Ok::<_, std::io::Error>(answer)
    };
    let answer = tokio::time::timeout(timeout, exchange)
        .await
        .map_err(|_| "the Mac did not answer".to_owned())?
        .map_err(|e| e.to_string())?;
    let (status, body) = parse_http_answer(&answer)?;
    if !(200..300).contains(&status) {
        return Err(Failure::Refused(status));
    }
    Ok(String::from_utf8(body).map_err(|e| e.to_string())?)
}

/// Swaps the link's code for the key that reads the Mac's questions. Fails
/// with `code` when the Mac no longer takes the code, and with `in-use` while
/// an agent may use it (`PAIR_REFUSED` in `src/host/shell-contract.ts`).
pub async fn pair(
    dialer: &dyn Dialer,
    link: Link,
    id: String,
    phone: &str,
    public_key: &[u8],
) -> Result<Mac, String> {
    let body = json!({
        "code": link.code,
        "name": phone,
        "publicKey": STANDARD.encode(public_key),
    });
    let body = Some(body.to_string());
    let key = request(dialer, &link.url, "/phone/pair", "", body, PAIR_TIMEOUT)
        .await
        .map_err(|failure| match failure {
            Failure::Refused(403) => "code".to_owned(),
            Failure::Refused(409) => "in-use".to_owned(),
            other => {
                let why = String::from(other);
                eprintln!("aos-ui shell: pairing with a Mac: {why}");
                why
            }
        })?;
    Ok(Mac {
        id,
        name: link.name,
        url: link.url,
        key,
    })
}

/// What waits on one Mac.
pub async fn questions(dialer: &dyn Dialer, mac: &Mac) -> Result<Vec<Question>, Failure> {
    let answer = request(
        dialer,
        &mac.url,
        "/phone/questions",
        &mac.key,
        None,
        TIMEOUT,
    )
    .await?;
    let waiting: Waiting = serde_json::from_str(&answer).map_err(|e| e.to_string())?;
    let shown = |asked: Asked| Question {
        mac_id: mac.id.clone(),
        mac: mac.name.clone(),
        id: asked.id,
        agent: asked.agent,
        hours: asked.hours,
        locked: waiting.locked,
    };
    Ok(waiting.questions.into_iter().map(shown).collect())
}

/// How a paired Mac took the last look for questions.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum MacState {
    Ready,
    Away,
    /// The Mac no longer knows this iPhone's key.
    Removed,
}

pub fn state_after(looked: &Result<Vec<Question>, Failure>) -> MacState {
    match looked {
        Ok(_) => MacState::Ready,
        Err(Failure::Refused(401)) => MacState::Removed,
        Err(_) => MacState::Away,
    }
}

/// Sends a yes with its signature, or a no without one.
pub async fn answer(
    dialer: &dyn Dialer,
    mac: &Mac,
    question: &str,
    signature: Option<Vec<u8>>,
) -> Result<(), String> {
    let body = json!({
        "question": question,
        "yes": signature.is_some(),
        "signature": STANDARD.encode(signature.unwrap_or_default()),
    });
    let body = Some(body.to_string());
    request(dialer, &mac.url, "/phone/answer", &mac.key, body, TIMEOUT).await?;
    Ok(())
}

#[cfg(target_os = "ios")]
pub use commands::*;

#[cfg(target_os = "ios")]
mod commands {
    use std::{collections::HashMap, path::PathBuf, sync::Mutex};

    use tauri::{AppHandle, Manager, Runtime, State};

    use super::*;
    use crate::{
        connect_proxy::{PlainDialer, TailnetDialer},
        ios_key,
        shell::{write_private, Shell},
        tailscale::device_name,
    };

    const FILE: &str = "macs.json";

    /// The questions the page was last told of: a yes signs what is here.
    #[derive(Default)]
    pub struct Approvals {
        seen: Mutex<Vec<Question>>,
        /// By the Mac's id; none before the first look.
        states: Mutex<HashMap<String, MacState>>,
        /// One change to the file at a time.
        store: tokio::sync::Mutex<()>,
    }

    /// `ShellPairedMac` in `src/host/shell-contract.ts`.
    #[derive(Serialize)]
    pub struct PairedMac {
        id: String,
        name: String,
        state: Option<MacState>,
    }

    impl Approvals {
        fn states(&self) -> std::sync::MutexGuard<'_, HashMap<String, MacState>> {
            self.states.lock().unwrap_or_else(|e| e.into_inner())
        }

        fn told(&self, macs: &[Mac]) -> Vec<PairedMac> {
            let states = self.states();
            macs.iter()
                .map(|mac| PairedMac {
                    id: mac.id.clone(),
                    name: mac.name.clone(),
                    state: states.get(&mac.id).copied(),
                })
                .collect()
        }
    }

    fn file<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
        let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        Ok(dir.join(FILE))
    }

    fn stored<R: Runtime>(app: &AppHandle<R>) -> Vec<Mac> {
        file(app)
            .ok()
            .and_then(|file| std::fs::read_to_string(file).ok())
            .and_then(|text| serde_json::from_str(&text).ok())
            .unwrap_or_default()
    }

    /// Through the app's own Tailscale node when the server is reached that
    /// way, else through the iPhone's.
    fn dialer(shell: &Shell) -> Box<dyn Dialer> {
        if shell.address_state().uses_proxy() {
            Box::new(TailnetDialer::new(shell.tailnet.clone()))
        } else {
            Box::new(PlainDialer)
        }
    }

    /// `approvals_macs()`.
    #[tauri::command]
    pub async fn approvals_macs<R: Runtime>(
        app: AppHandle<R>,
        approvals: State<'_, Approvals>,
    ) -> Result<Vec<PairedMac>, String> {
        Ok(approvals.told(&stored(&app)))
    }

    /// `approvals_pair({ link })`: the link of a Mac's QR code.
    #[tauri::command]
    pub async fn approvals_pair<R: Runtime>(
        app: AppHandle<R>,
        shell: State<'_, Shell>,
        approvals: State<'_, Approvals>,
        link: String,
    ) -> Result<Vec<PairedMac>, String> {
        let link = read_link(&link).ok_or("not a Mac's code")?;
        let _one = approvals.store.lock().await;
        let id = ios_key::name();
        let public = ios_key::make(&id)?;
        let phone = device_name().unwrap_or_else(|| "iPhone".into());
        let paired = pair(&*dialer(&shell), link, id.clone(), &phone, &public).await;
        let mac = paired.inspect_err(|_| ios_key::delete(&id))?;
        let (replaced, mut macs): (Vec<Mac>, Vec<Mac>) =
            stored(&app).into_iter().partition(|m| m.url == mac.url);
        macs.push(mac);
        write_private(&file(&app)?, &json!(macs).to_string())?;
        for old in replaced {
            ios_key::delete(&old.id);
        }
        approvals.states().insert(id, MacState::Ready);
        Ok(approvals.told(&macs))
    }

    /// `approvals_remove({ id })`: this iPhone forgets a Mac and its key.
    #[tauri::command]
    pub async fn approvals_remove<R: Runtime>(
        app: AppHandle<R>,
        approvals: State<'_, Approvals>,
        id: String,
    ) -> Result<Vec<PairedMac>, String> {
        let _one = approvals.store.lock().await;
        let mut macs = stored(&app);
        macs.retain(|mac| mac.id != id);
        write_private(&file(&app)?, &json!(macs).to_string())?;
        ios_key::delete(&id);
        Ok(approvals.told(&macs))
    }

    /// `approvals_questions()`: what waits on every Mac that answers.
    #[tauri::command]
    pub async fn approvals_questions<R: Runtime>(
        app: AppHandle<R>,
        shell: State<'_, Shell>,
        approvals: State<'_, Approvals>,
    ) -> Result<Vec<Question>, String> {
        let (macs, dialer) = (stored(&app), dialer(&shell));
        let asked = macs.iter().map(|mac| questions(&*dialer, mac));
        let looked = futures_util::future::join_all(asked).await;
        *approvals.states() = macs
            .iter()
            .zip(&looked)
            .map(|(mac, looked)| (mac.id.clone(), state_after(looked)))
            .collect();
        let found: Vec<Question> = looked.into_iter().flatten().flatten().collect();
        *approvals.seen.lock().unwrap_or_else(|e| e.into_inner()) = found.clone();
        Ok(found)
    }

    /// `approvals_answer({ question, yes })`: a yes asks for Face ID first.
    #[tauri::command]
    pub async fn approvals_answer<R: Runtime>(
        app: AppHandle<R>,
        shell: State<'_, Shell>,
        approvals: State<'_, Approvals>,
        question: String,
        yes: bool,
    ) -> Result<(), String> {
        let seen = {
            let seen = approvals.seen.lock().unwrap_or_else(|e| e.into_inner());
            seen.iter().find(|q| q.id == question).cloned()
        }
        .ok_or("no such question")?;
        let mac = stored(&app)
            .into_iter()
            .find(|mac| mac.id == seen.mac_id)
            .ok_or("no such Mac")?;
        let signature = if yes {
            let (name, signed) = (mac.id.clone(), statement(&seen));
            let reason = ios_key::localized("phone.reason")
                .replace("{mac}", &seen.mac)
                .replace("{agent}", &seen.agent);
            let sign = move || ios_key::sign(&name, &signed, &reason);
            let signing = tauri::async_runtime::spawn_blocking(sign);
            Some(signing.await.map_err(|e| e.to_string())??)
        } else {
            None
        };
        answer(&*dialer(&shell), &mac, &seen.id, signature).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_code_pairs_only_a_machine_on_a_tailnet() {
        let link = |url: &str| read_link(&format!("aos://pair-mac/?name=Mac&code=A&url={url}"));
        for url in ["http://mac.tail1.ts.net:4180", "http://100.101.1.2:4180"] {
            assert!(link(url).is_some(), "{url}");
        }
        for url in [
            "http://example.com:4180",
            "http://ts.net.example.com",
            "http://192.168.1.2:4180",
            "https://mac.tail1.ts.net",
        ] {
            assert_eq!(link(url), None, "{url}");
        }
        assert_eq!(
            read_link("aos://other/?name=Mac&code=A&url=http://100.101.1.2"),
            None
        );
    }
}
