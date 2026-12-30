use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpStream,
};

use super::*;

const HOME: IpAddr = IpAddr::V4(std::net::Ipv4Addr::LOCALHOST);

/// Agents whose person says yes when `yes`, and otherwise never answers.
fn agents(yes: bool) -> Arc<MacAgents> {
    MacAgents::new(Box::new(move |name| {
        MacAccess::new(
            name,
            || None,
            Box::new(|| Box::pin(async { true })),
            Box::new(move |_| {
                Box::pin(async move {
                    if !yes {
                        std::future::pending::<()>().await;
                    }
                    true
                })
            }),
        )
    }))
}

impl MacAgents {
    /// An agent that connected, for the tests of `mac_phones.rs`.
    pub async fn join_for_test(&self, name: &str) -> Arc<MacAccess> {
        self.join(name, name).await;
        self.inner().connected[0].access.clone()
    }

    async fn join(&self, id: &str, name: &str) -> String {
        let code = self.invite(id, name).unwrap();
        self.redeem(&code, HOME).await.unwrap()
    }

    fn lets_in(&self, key: &str, address: IpAddr) -> bool {
        let mut headers = HeaderMap::new();
        headers.insert(AUTHORIZATION, format!("Bearer {key}").parse().unwrap());
        self.admit(&headers, address).is_some()
    }

    fn state(&self, id: &str) -> Option<&'static str> {
        let list = self.list();
        list.iter().find(|agent| agent.id == id).map(|a| a.state)
    }
}

#[tokio::test(start_paused = true)]
async fn a_code_connects_one_agent_once_and_not_after_ten_minutes() {
    let agents = agents(true);
    let code = agents.invite("research", "Research").unwrap();
    assert_eq!(agents.state("research"), Some("connecting"));
    assert!(agents.redeem("guess", HOME).await.is_err());
    let key = agents.redeem(&code, HOME).await.unwrap();
    assert!(agents.lets_in(&key, HOME));
    assert!(!agents.lets_in(&code, HOME));
    assert_eq!(agents.state("research"), Some("connected"));
    assert_eq!(agents.redeem(&code, HOME).await, Err(StatusCode::FORBIDDEN));

    let first = agents.invite("coder", "Coder").unwrap();
    let late = agents.invite("coder", "Coder").unwrap();
    assert!(agents.redeem(&first, HOME).await.is_err(), "replaced");
    tokio::time::sleep(CODE).await;
    assert!(agents.redeem(&late, HOME).await.is_err(), "too late");
    assert_eq!(agents.state("coder"), None);
}

#[tokio::test]
async fn a_key_works_only_from_the_machine_that_connected() {
    let agents = agents(true);
    let key = agents.join("research", "Research").await;
    assert!(!agents.lets_in(&key, "100.64.0.9".parse().unwrap()));
}

#[tokio::test]
async fn disconnecting_an_agent_cancels_its_key_and_ends_its_access_alone() {
    let agents = agents(true);
    let research = agents.join("research", "Research").await;
    let coder = agents.join("coder", "Coder").await;
    for name in ["research", "coder"] {
        agents.command_line(&format!("allow {name}")).await;
    }
    let access = agents.inner().connected[0].access.clone();
    let code = agents.invite("research", "Research").unwrap();
    agents.disconnect("research").await.unwrap();
    assert!(!agents.lets_in(&research, HOME));
    assert_eq!(access.left(), None);
    assert!(agents.redeem(&code, HOME).await.is_err());
    assert!(agents.lets_in(&coder, HOME));
    assert_eq!(agents.state("coder"), Some("using"));
}

#[tokio::test]
async fn turning_it_off_ends_access_and_codes_and_keeps_the_agents() {
    let agents = agents(true);
    let key = agents.join("research", "Research").await;
    agents.command_line("allow research").await;
    let code = agents.invite("coder", "Coder").unwrap();
    agents.stop_all().await;
    assert!(!agents.in_use());
    assert!(agents.redeem(&code, HOME).await.is_err());
    assert!(agents.lets_in(&key, HOME));
    assert_eq!(agents.state("research"), Some("connected"));
}

#[tokio::test]
async fn connecting_again_replaces_the_key() {
    let agents = agents(true);
    let old = agents.join("research", "Research").await;
    let new = agents.join("research", "Research").await;
    assert!(!agents.lets_in(&old, HOME) && agents.lets_in(&new, HOME));
    assert_eq!(agents.list().len(), 1);
}

#[tokio::test]
async fn agents_are_kept_for_the_next_launch_without_their_keys() {
    let kept = Arc::new(Mutex::new(String::new()));
    let before = agents(true);
    let saved = kept.clone();
    before.load(
        Vec::new(),
        Box::new(move |agents| {
            *saved.lock().unwrap() = serde_json::to_string(agents).unwrap();
            Ok(())
        }),
    );
    let key = before.join("research", "Research").await;
    let text = kept.lock().unwrap().clone();
    assert!(!text.contains(&key));
    let after = agents(true);
    after.load(serde_json::from_str(&text).unwrap(), Box::new(|_| Ok(())));
    assert!(after.lets_in(&key, HOME));
}

#[tokio::test]
async fn an_agent_is_connected_once_it_comes_back_with_its_key() {
    let agents = agents(true);
    let key = agents.join("research", "Research").await;
    assert_eq!(agents.state("research"), Some("disconnected"));
    agents.lets_in("wrong", HOME);
    assert_eq!(agents.state("research"), Some("disconnected"));
    agents.lets_in(&key, HOME);
    assert_eq!(agents.state("research"), Some("connected"));
}

#[tokio::test]
async fn a_terminal_names_the_agent_when_it_has_to() {
    let agents = agents(true);
    assert!(agents
        .command_line("allow")
        .await
        .contains("No agent is connected"));
    agents.join("research", "Research").await;
    agents.join("coder", "Code Helper").await;
    assert!(agents.command_line("allow").await.contains("Which agent?"));
    assert!(agents
        .command_line("allow writer")
        .await
        .contains("No such agent"));
    assert!(agents
        .command_line("allow code helper")
        .await
        .contains("Allowed Code Helper"));
    let status = agents.command_line("status").await;
    assert!(status.contains("Code Helper can") && !status.contains("Research"));
    agents.command_line("stop").await;
    assert!(!agents.in_use());
}

#[test]
fn a_name_stays_one_short_line() {
    assert_eq!(plain(" Re\u{202e}search\n\nMac "), "Research Mac");
    assert_eq!(plain(&"x".repeat(500)).len(), NAME_MAX);
}

async fn serving(
    agents: &Arc<MacAgents>,
) -> (SocketAddr, tokio::task::JoinHandle<std::io::Result<()>>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    (
        address,
        tokio::spawn(serve(
            agents.clone(),
            MacPhones::new(agents.clone(), || false),
            listener,
        )),
    )
}

async fn send(address: SocketAddr, path: &str, headers: &str, body: &str) -> String {
    let mut stream = TcpStream::connect(address).await.unwrap();
    let request = format!(
        "POST {path} HTTP/1.1\r\nHost: mac\r\nConnection: close\r\nAccept: application/json, text/event-stream\r\nContent-Type: application/json\r\n{headers}Content-Length: {}\r\n\r\n{body}",
        body.len()
    );
    stream.write_all(request.as_bytes()).await.unwrap();
    let mut answer = String::new();
    stream.read_to_string(&mut answer).await.unwrap();
    answer
}

#[tokio::test]
async fn an_agent_swaps_its_code_for_a_key_and_only_the_key_opens_the_tools() {
    let agents = agents(true);
    let (address, _serving) = serving(&agents).await;
    let hello = r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"t","version":"1"}}}"#;
    let code = agents.invite("research", "Research").unwrap();
    let answer = send(address, "/connect", "", &format!("{code}\n")).await;
    let key = answer.rsplit("\r\n\r\n").next().unwrap();
    assert!(send(address, "/connect", "", &code)
        .await
        .contains("press Connect again"));
    for (header, status) in [
        (format!("Authorization: Bearer {code}\r\n"), "401"),
        (format!("Authorization: Bearer {key}\r\n"), "200"),
    ] {
        let answer = send(address, "/mcp", &header, hello).await;
        assert_eq!(&answer[9..12], status, "{header:?}");
    }
}

#[tokio::test]
async fn one_agent_cannot_use_the_session_of_another() {
    let agents = agents(true);
    let (address, _serving) = serving(&agents).await;
    let research = agents.join("research", "Research").await;
    let coder = agents.join("coder", "Coder").await;
    let hello = r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"t","version":"1"}}}"#;
    let answer = send(
        address,
        "/mcp",
        &format!("Authorization: Bearer {research}\r\n"),
        hello,
    )
    .await;
    let session = answer
        .lines()
        .find_map(|line| {
            line.to_lowercase()
                .strip_prefix("mcp-session-id: ")
                .map(str::to_owned)
        })
        .expect("a session");
    let ready = r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#;
    for (key, status) in [(&coder, "404"), (&research, "202")] {
        let headers = format!("Authorization: Bearer {key}\r\nMcp-Session-Id: {session}\r\n");
        let answer = send(address, "/mcp", &headers, ready).await;
        assert_eq!(&answer[9..12], status);
    }
}

#[tokio::test]
async fn an_open_connection_closes_when_serving_ends() {
    let agents = agents(true);
    let key = agents.join("research", "Research").await;
    let (address, serving) = serving(&agents).await;
    let mut open = TcpStream::connect(address).await.unwrap();
    let request =
        format!("GET /elsewhere HTTP/1.1\r\nHost: mac\r\nAuthorization: Bearer {key}\r\n\r\n");
    let mut answer = vec![0; 512];
    open.write_all(request.as_bytes()).await.unwrap();
    let length = open.read(&mut answer).await.unwrap();
    assert!(answer[..length].starts_with(b"HTTP/1.1 404"));

    serving.abort();
    let _ = serving.await;
    let _ = open.write_all(request.as_bytes()).await;
    assert_eq!(open.read(&mut answer).await.unwrap_or(0), 0);
}

#[tokio::test(start_paused = true)]
async fn the_terminal_answers_the_agent_that_asks() {
    let agents = agents(false);
    for name in ["Research", "Coder"] {
        agents.join(name, name).await;
    }
    let coder = agents.inner().connected[1].access.clone();
    let request = serde_json::from_value(serde_json::json!({ "name": "show_screen" })).unwrap();
    let answer = async {
        while !coder.is_asking() {
            tokio::task::yield_now().await;
        }
        agents.command_line("allow").await
    };
    let server = Server(coder.clone());
    let (_, answer) = tokio::join!(server.call(request), answer);
    assert!(answer.contains("Allowed Coder"), "{answer}");
    assert_ne!(agents.state("Research"), Some("using"));
    assert!(agents.list()[1].used_at.is_some());
}

#[test]
fn agents_get_the_tailscale_name_and_never_a_name_from_elsewhere() {
    let ip: IpAddr = "100.64.0.7".parse().unwrap();
    let host = |name: Option<&str>| host_from(name.map(str::to_owned), ip);
    assert_eq!(
        host(Some("danas-mac.tail1.ts.net")),
        "danas-mac.tail1.ts.net"
    );
    assert_eq!(host(Some("router.lan")), "100.64.0.7");
    assert_eq!(host(None), "100.64.0.7");
}

#[test]
fn a_name_is_read_from_the_answer_to_its_own_question_only() {
    let question = name_question("100.64.0.7".parse().unwrap());
    let mut answer = question.clone();
    answer[2..8].copy_from_slice(&[0x81, 0x80, 0, 1, 0, 1]);
    // Its name points back at the question's.
    answer.extend([0xc0, 12, 0, 12, 0, 1, 0, 0, 0, 60, 0, 24]);
    answer.extend(b"\x09danas-mac\x05tail1\x02ts\x03net\0");
    assert_eq!(
        name_answer(&question, &answer).as_deref(),
        Some("danas-mac.tail1.ts.net")
    );

    let other = name_question("100.64.0.8".parse().unwrap());
    assert_eq!(name_answer(&other, &answer), None);
    let mut unknown = answer.clone();
    unknown[3] = 0x83;
    assert_eq!(name_answer(&question, &unknown), None);
    let mut circular = answer.clone();
    let end = question.len();
    circular[end..end + 2].copy_from_slice(&[0xc0, end as u8]);
    assert_eq!(name_answer(&question, &circular), None);
    for cut in 0..answer.len() {
        assert_eq!(name_answer(&question, &answer[..cut]), None);
    }
}

#[tokio::test]
async fn without_a_key_only_the_view_works_and_only_with_its_secret() {
    let agents = agents(true);
    let (address, _serving) = serving(&agents).await;
    agents.join("research", "Research").await;
    agents.command_line("allow research").await;
    let access = agents.inner().connected[0].access.clone();
    let show = serde_json::from_value(serde_json::json!({ "name": "show_screen" })).unwrap();
    let shown = serde_json::to_value(Server(access.clone()).call(show).await).unwrap();
    let view = shown["structuredContent"]["shown"].as_str().unwrap();
    let call = |method: &str, params: serde_json::Value| {
        let body =
            serde_json::json!({ "jsonrpc": "2.0", "id": 1, "method": method, "params": params });
        async move { send(address, "/mcp", "", &body.to_string()).await }
    };
    let tool = |name: &str, shown: &str| {
        call(
            "tools/call",
            serde_json::json!({ "name": name, "arguments": { "shown": shown } }),
        )
    };

    let page = serde_json::json!({ "uri": "ui://aos-mac/screen.html" });
    assert!(call("resources/read", page).await.contains("<html"));
    for name in ["show_screen", "computer", "apps"] {
        assert!(tool(name, view).await.contains("without your key"));
    }
    assert!(tool("screen_frame", view).await.contains("open"));
    for guess in ["", "0", "1"] {
        assert!(tool("screen_stop", guess).await.contains("elsewhere"));
    }
    assert!(access.left().is_some());
    assert!(tool("screen_stop", view).await.contains("ended"));
    assert_eq!(access.left(), None);
}

#[tokio::test]
async fn too_many_wrong_codes_end_the_waiting_one() {
    let agents = agents(true);
    let code = agents.invite("research", "Research").unwrap();
    for _ in 1..GUESSES {
        assert!(agents.redeem("guess", HOME).await.is_err());
    }
    assert!(
        agents.redeem(&code, HOME).await.is_ok(),
        "one guess is left"
    );

    let code = agents.invite("research", "Research").unwrap();
    for _ in 0..GUESSES {
        assert!(agents.redeem("guess", HOME).await.is_err());
    }
    assert!(agents.redeem(&code, HOME).await.is_err());
}
