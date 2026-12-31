use std::sync::atomic::{AtomicBool, Ordering};

use ring::{
    rand::SystemRandom,
    signature::{EcdsaKeyPair, KeyPair, ECDSA_P256_SHA256_ASN1_SIGNING},
};

use super::*;
use crate::mac_access::{MacAccess, Server};

/// An agent called Research, whose person answers only from a phone.
struct Mac {
    phones: Arc<MacPhones>,
    agents: Arc<MacAgents>,
    access: Arc<MacAccess>,
}

/// An iPhone: its private key, and the one the Mac gave it.
struct IPhone {
    signs: EcdsaKeyPair,
    key: String,
}

async fn mac(locked: fn() -> bool) -> Mac {
    let agents = MacAgents::new(Box::new(|name| {
        MacAccess::new(
            name,
            || None,
            Box::new(|| Box::pin(async { true })),
            Box::new(|_| Box::pin(std::future::pending())),
        )
    }));
    let access = agents.join_for_test("Research").await;
    Mac {
        phones: MacPhones::new(agents.clone(), locked),
        agents,
        access,
    }
}

fn pair_key() -> EcdsaKeyPair {
    let random = SystemRandom::new();
    let algorithm = &ECDSA_P256_SHA256_ASN1_SIGNING;
    let made = EcdsaKeyPair::generate_pkcs8(algorithm, &random).unwrap();
    EcdsaKeyPair::from_pkcs8(algorithm, made.as_ref(), &random).unwrap()
}

impl Mac {
    fn pair(&self, code: &str) -> Result<IPhone, StatusCode> {
        let signs = pair_key();
        let key = self.phones.pair(Pair {
            code: code.into(),
            name: "Dana's iPhone".into(),
            public_key: STANDARD.encode(signs.public_key()),
        })?;
        Ok(IPhone { signs, key })
    }

    fn paired(&self) -> IPhone {
        self.pair(&self.phones.invite().unwrap()).unwrap()
    }

    /// The agent asks, and its question reaches the phones.
    async fn asks(&self) -> Question {
        let access = self.access.clone();
        tokio::spawn(async move {
            let request = rmcp::model::CallToolRequestParams::new("list_apps");
            Server(access).call(request).await
        });
        loop {
            if let Some(question) = self.access.question() {
                return question;
            }
            tokio::task::yield_now().await;
        }
    }

    fn admitted(&self, phone: &IPhone) -> Result<Phone, StatusCode> {
        let mut headers = HeaderMap::new();
        let bearer = format!("Bearer {}", phone.key);
        headers.insert(AUTHORIZATION, bearer.parse().unwrap());
        self.phones.admit(&headers)
    }

    /// The phone says yes to `question` with a signature over `signed`.
    fn yes(&self, phone: &IPhone, question: &Question, signed: &str) -> Result<(), StatusCode> {
        let signature = phone.signs.sign(&SystemRandom::new(), signed.as_bytes());
        let answer = Answer {
            question: question.id.clone(),
            yes: true,
            signature: STANDARD.encode(signature.unwrap()),
        };
        self.phones.answer(&self.admitted(phone)?, answer)
    }
}

#[tokio::test(start_paused = true)]
async fn a_code_pairs_one_phone_once_and_not_after_ten_minutes() {
    let mac = mac(|| false).await;
    let code = mac.phones.invite().unwrap();
    assert_eq!(mac.pair("guess").err(), Some(StatusCode::FORBIDDEN));
    let phone = mac.pair(&code).unwrap();
    assert!(mac.admitted(&phone).is_ok());
    assert_eq!(mac.pair(&code).err(), Some(StatusCode::FORBIDDEN));
    let late = mac.phones.invite().unwrap();
    tokio::time::sleep(CODE).await;
    assert_eq!(mac.pair(&late).err(), Some(StatusCode::FORBIDDEN));
    let guessed = mac.phones.invite().unwrap();
    for _ in 0..GUESSES {
        assert!(mac.pair("guess").is_err());
    }
    assert_eq!(mac.pair(&guessed).err(), Some(StatusCode::FORBIDDEN));
}

#[tokio::test]
async fn an_agent_that_uses_the_mac_cannot_pair_a_phone() {
    let mac = mac(|| false).await;
    let code = mac.phones.invite().unwrap();
    mac.access.allow();
    assert!(mac.phones.invite().is_err());
    assert_eq!(mac.pair(&code).err(), Some(StatusCode::CONFLICT));
}

#[tokio::test]
async fn a_signed_yes_lets_the_agent_in() {
    let mac = mac(|| false).await;
    let phone = mac.paired();
    let question = mac.asks().await;
    // What the iPhone app signs; the two must agree to the letter.
    let signed = format!("aos-mac-allow\n{}\nResearch\n4", question.id);
    assert_eq!(mac.yes(&phone, &question, &signed), Ok(()));
    assert!(mac.agents.in_use());
}

#[tokio::test]
async fn a_yes_counts_only_for_its_own_question_from_a_paired_phone() {
    let mac = mac(|| false).await;
    let phone = mac.paired();
    let earlier = mac.asks().await;
    let old = statement("Research", &earlier);
    mac.access.stop().await;
    let question = mac.asks().await;
    let right = statement("Research", &question);
    let longer = statement(
        "Research",
        &Question {
            hours: 8,
            ..question.clone()
        },
    );
    for signed in [old, statement("Coder", &question), longer] {
        assert_eq!(
            mac.yes(&phone, &question, &signed),
            Err(StatusCode::FORBIDDEN)
        );
    }
    let stranger = IPhone {
        signs: pair_key(),
        key: phone.key.clone(),
    };
    assert_eq!(
        mac.yes(&stranger, &question, &right),
        Err(StatusCode::FORBIDDEN)
    );
    assert_eq!(
        mac.yes(&phone, &earlier, &right),
        Err(StatusCode::GONE),
        "no longer waits"
    );
    let id = mac.phones.list()[0].id.clone();
    mac.phones.remove(&id).unwrap();
    assert_eq!(
        mac.yes(&phone, &question, &right),
        Err(StatusCode::UNAUTHORIZED)
    );
    assert!(!mac.agents.in_use());
}

#[tokio::test]
async fn a_phone_says_no_at_any_time_and_yes_only_while_the_mac_is_unlocked() {
    static LOCKED: AtomicBool = AtomicBool::new(true);
    let mac = mac(|| LOCKED.load(Ordering::Relaxed)).await;
    let phone = mac.paired();
    let question = mac.asks().await;
    let signed = statement("Research", &question);
    let conflict = Err(StatusCode::CONFLICT);
    assert_eq!(mac.yes(&phone, &question, &signed), conflict);
    let no = Answer {
        question: question.id.clone(),
        yes: false,
        signature: String::new(),
    };
    let known = mac.admitted(&phone).unwrap();
    assert_eq!(mac.phones.answer(&known, no), Ok(()));
    assert!(mac.access.question().is_none() && !mac.agents.in_use());
}

#[tokio::test]
async fn phones_are_kept_for_the_next_launch_without_their_keys() {
    let kept = Arc::new(Mutex::new(String::new()));
    let before = mac(|| false).await;
    let saved = kept.clone();
    before.phones.load(
        Vec::new(),
        Box::new(move |phones| {
            *saved.lock().unwrap() = serde_json::to_string(phones).unwrap();
            Ok(())
        }),
    );
    let phone = before.paired();
    let text = kept.lock().unwrap().clone();
    assert!(!text.contains(&phone.key));
    let after = mac(|| false).await;
    after
        .phones
        .load(serde_json::from_str(&text).unwrap(), Box::new(|_| Ok(())));
    assert!(after.admitted(&phone).is_ok());
}

/// The iPhone app's own requests against this Mac's own server.
#[tokio::test]
async fn the_iphone_app_pairs_reads_the_question_and_says_yes() {
    use crate::{approvals, connect_proxy::PlainDialer};

    let mac = mac(|| false).await;
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let routes = mac.phones.routes();
    tokio::spawn(async move { axum::serve(listener, routes).await });
    // The tailnet's part: the Mac's name leads to this server.
    struct Here(u16);
    impl crate::connect_proxy::Dialer for Here {
        fn dial(&self, _host: String, _port: u16) -> crate::connect_proxy::Dialing {
            PlainDialer.dial("127.0.0.1".into(), self.0)
        }
    }
    let here = Here(port);

    let code = mac.phones.invite().unwrap();
    let link = |code: &str| {
        let url = "http://mac.tail1.ts.net:4180";
        approvals::read_link(&format!("aos://pair-mac/?name=Mac&url={url}&code={code}")).unwrap()
    };
    let signs = pair_key();
    let public = signs.public_key().as_ref();
    let old = approvals::pair(&here, link("OLD"), "key".into(), "iPhone", public).await;
    assert_eq!(old, Err("code".into()));
    let paired = approvals::pair(&here, link(&code), "key".into(), "iPhone", public).await;
    let paired = paired.unwrap();
    assert_eq!(approvals::questions(&here, &paired).await, Ok(vec![]));

    mac.asks().await;
    let asked = approvals::questions(&here, &paired).await.unwrap();
    let signed = approvals::statement(&asked[0]);
    let signature = signs.sign(&SystemRandom::new(), signed.as_bytes()).unwrap();
    let signature = Some(signature.as_ref().to_vec());
    let sent = approvals::answer(&here, &paired, asked[0].id(), signature).await;
    assert_eq!(sent, Ok(()));
    assert!(mac.agents.in_use());

    let looked = approvals::questions(&here, &paired).await;
    assert_eq!(approvals::state_after(&looked), approvals::MacState::Ready);
    mac.phones.remove(&mac.phones.list()[0].id).unwrap();
    let looked = approvals::questions(&here, &paired).await;
    assert_eq!(
        approvals::state_after(&looked),
        approvals::MacState::Removed
    );
}
