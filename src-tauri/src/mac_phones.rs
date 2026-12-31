//! The iPhones that may answer when an agent asks to use this Mac.
//!
//! Settings shows a code that pairs one phone, once, for ten minutes. The
//! phone brings the public half of a key it made in its Secure Enclave, which
//! it uses only after Face ID, and gets a key of its own to read questions
//! with. A yes counts only when it is signed for the one question that waits,
//! so nothing between the phone and this Mac can make, change or repeat one.
//!
//! No phone is paired while an agent may use the Mac: it could pair itself.

use std::sync::{Arc, Mutex, MutexGuard};

use axum::{
    extract::{DefaultBodyLimit, State},
    http::{header::AUTHORIZATION, HeaderMap, StatusCode},
    routing::{get, post},
    Router,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use ring::signature::{UnparsedPublicKey, ECDSA_P256_SHA256_ASN1};
use serde::{Deserialize, Serialize};
use serde_json::json;
use tokio::time::Instant;

use crate::{
    mac_access::{secret, Question},
    mac_agents::{hash, now, plain, short_code, MacAgents, CODE, GUESSES},
};

/// A P-256 public key as iOS exports it: 0x04, then x and y.
const PUBLIC_KEY: usize = 65;

/// A paired phone, as the app config directory keeps it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Phone {
    id: String,
    name: String,
    /// SHA-256 of the key it reads questions with.
    key: String,
    /// Checks its yes; base64.
    public_key: String,
    /// Unix seconds.
    paired: u64,
}

/// `ShellMacPhone` in `src/host/shell-contract.ts`.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct PhoneStatus {
    pub id: String,
    pub name: String,
    /// Unix seconds.
    pub paired: u64,
}

pub type Save = Box<dyn Fn(&[Phone]) -> Result<(), String> + Send + Sync>;

struct Invite {
    code: String,
    until: Instant,
    wrong: u32,
}

#[derive(Default)]
struct Inner {
    phones: Vec<Phone>,
    invite: Option<Invite>,
    save: Option<Save>,
}

impl Inner {
    fn save(&self) -> Result<(), String> {
        self.save.as_ref().map_or(Ok(()), |save| save(&self.phones))
    }
}

pub struct MacPhones {
    inner: Mutex<Inner>,
    agents: Arc<MacAgents>,
    /// Whether the Mac's screen is locked, where no agent can work.
    locked: fn() -> bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Pair {
    code: String,
    name: String,
    public_key: String,
}

#[derive(Deserialize)]
struct Answer {
    question: String,
    yes: bool,
    /// Over [`statement`], base64; a no needs none.
    #[serde(default)]
    signature: String,
}

/// What a phone signs to say yes: this question, for this agent and time.
fn statement(agent: &str, question: &Question) -> String {
    format!(
        "aos-mac-allow\n{}\n{agent}\n{}",
        question.id, question.hours
    )
}

impl MacPhones {
    pub fn new(agents: Arc<MacAgents>, locked: fn() -> bool) -> Arc<Self> {
        Arc::new(Self {
            inner: Mutex::default(),
            agents,
            locked,
        })
    }

    fn inner(&self) -> MutexGuard<'_, Inner> {
        self.inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// The phones of an earlier run, and how to keep changes to them.
    pub fn load(&self, phones: Vec<Phone>, save: Save) {
        let mut inner = self.inner();
        inner.phones = phones;
        inner.save = Some(save);
    }

    /// A code that pairs one phone. An earlier one ends.
    pub fn invite(&self) -> Result<String, String> {
        if self.agents.in_use() {
            return Err("an agent is using this Mac".into());
        }
        let code = short_code()?;
        self.inner().invite = Some(Invite {
            code: hash(&code),
            until: Instant::now() + CODE,
            wrong: 0,
        });
        Ok(code)
    }

    /// Ends a waiting code.
    pub fn cancel(&self) {
        self.inner().invite = None;
    }

    pub fn list(&self) -> Vec<PhoneStatus> {
        let status = |phone: &Phone| PhoneStatus {
            id: phone.id.clone(),
            name: phone.name.clone(),
            paired: phone.paired,
        };
        self.inner().phones.iter().map(status).collect()
    }

    pub fn remove(&self, id: &str) -> Result<(), String> {
        let mut inner = self.inner();
        inner.phones.retain(|phone| phone.id != id);
        inner.save()
    }

    /// Pairs the phone that brought the code, and answers its key.
    fn pair(&self, asked: Pair) -> Result<String, StatusCode> {
        let public = STANDARD.decode(&asked.public_key).unwrap_or_default();
        let name = plain(&asked.name);
        if public.len() != PUBLIC_KEY || public[0] != 4 || name.is_empty() {
            return Err(StatusCode::BAD_REQUEST);
        }
        if self.agents.in_use() {
            return Err(StatusCode::CONFLICT);
        }
        let failed = |_| StatusCode::INTERNAL_SERVER_ERROR;
        let (id, key) = (secret().map_err(failed)?, secret().map_err(failed)?);
        let mut inner = self.inner();
        let invite = inner.invite.as_mut().ok_or(StatusCode::FORBIDDEN)?;
        if invite.code != hash(&asked.code.trim().to_uppercase()) {
            invite.wrong += 1;
            if invite.wrong >= GUESSES {
                inner.invite = None;
            }
            return Err(StatusCode::FORBIDDEN);
        }
        let late = invite.until <= Instant::now();
        inner.invite = None;
        if late {
            return Err(StatusCode::FORBIDDEN);
        }
        inner.phones.push(Phone {
            id,
            name,
            key: hash(&key),
            public_key: asked.public_key,
            paired: now(),
        });
        inner.save().map_err(failed)?;
        Ok(key)
    }

    fn admit(&self, headers: &HeaderMap) -> Result<Phone, StatusCode> {
        let key = headers
            .get(AUTHORIZATION)
            .and_then(|value| value.to_str().ok()?.strip_prefix("Bearer "))
            .map(hash)
            .ok_or(StatusCode::UNAUTHORIZED)?;
        let inner = self.inner();
        let phone = inner.phones.iter().find(|phone| phone.key == key);
        phone.cloned().ok_or(StatusCode::UNAUTHORIZED)
    }

    /// What waits for an answer, and whether a yes would help now.
    fn questions(&self) -> String {
        let waiting: Vec<_> = self
            .agents
            .questions()
            .into_iter()
            .map(|(access, question)| {
                json!({ "id": question.id, "agent": access.name(), "hours": question.hours })
            })
            .collect();
        json!({ "locked": (self.locked)(), "questions": waiting }).to_string()
    }

    fn answer(&self, phone: &Phone, answer: Answer) -> Result<(), StatusCode> {
        let (access, question) = self
            .agents
            .questions()
            .into_iter()
            .find(|(_, question)| question.id == answer.question)
            .ok_or(StatusCode::GONE)?;
        if answer.yes {
            if (self.locked)() {
                return Err(StatusCode::CONFLICT);
            }
            let read = |text: &str| STANDARD.decode(text).map_err(|_| StatusCode::FORBIDDEN);
            UnparsedPublicKey::new(&ECDSA_P256_SHA256_ASN1, read(&phone.public_key)?)
                .verify(
                    statement(access.name(), &question).as_bytes(),
                    &read(&answer.signature)?,
                )
                .map_err(|_| StatusCode::FORBIDDEN)?;
        }
        access
            .settle(&question.id, answer.yes)
            .then_some(())
            .ok_or(StatusCode::GONE)
    }

    /// `/phone/…`, beside the agents' own paths.
    pub fn routes(self: &Arc<Self>) -> Router {
        Router::new()
            .route("/phone/pair", post(pair))
            .route("/phone/questions", get(questions))
            .route("/phone/answer", post(answer))
            .layer(DefaultBodyLimit::max(2048))
            .with_state(self.clone())
    }
}

type Phones = State<Arc<MacPhones>>;

async fn pair(State(phones): Phones, body: String) -> Result<String, StatusCode> {
    phones.pair(serde_json::from_str(&body).map_err(|_| StatusCode::BAD_REQUEST)?)
}

async fn questions(State(phones): Phones, headers: HeaderMap) -> Result<String, StatusCode> {
    phones.admit(&headers)?;
    Ok(phones.questions())
}

async fn answer(
    State(phones): Phones,
    headers: HeaderMap,
    body: String,
) -> Result<StatusCode, StatusCode> {
    let phone = phones.admit(&headers)?;
    let answer = serde_json::from_str(&body).map_err(|_| StatusCode::BAD_REQUEST)?;
    phones.answer(&phone, answer)?;
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
#[path = "mac_phones_tests.rs"]
mod tests;
