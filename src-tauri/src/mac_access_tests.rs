use std::sync::atomic::{AtomicUsize, Ordering::SeqCst};

use tokio::{io::AsyncReadExt, net::TcpStream};

use super::*;

/// What the person does with the dialog.
#[derive(Clone, Copy)]
enum Person {
    Yes,
    No,
    Away,
}

struct Mac {
    access: Arc<MacAccess>,
    asked: Arc<AtomicUsize>,
    /// How often anything looked for the driver, the only way to the Mac.
    reached: Arc<AtomicUsize>,
}

fn mac(person: Person) -> Mac {
    mac_that_is(true, person)
}

/// `ready`: whether macOS lets AOS use the apps.
fn mac_that_is(ready: bool, person: Person) -> Mac {
    let (asked, reached) = (Arc::new(AtomicUsize::new(0)), Arc::new(AtomicUsize::new(0)));
    let (count, looks) = (asked.clone(), reached.clone());
    let access = MacAccess::new(
        move || {
            looks.fetch_add(1, SeqCst);
            None
        },
        Box::new(move || Box::pin(async move { ready })),
        Box::new(move |_| {
            count.fetch_add(1, SeqCst);
            Box::pin(async move {
                match person {
                    Person::Yes => true,
                    Person::No => false,
                    Person::Away => std::future::pending().await,
                }
            })
        }),
    );
    Mac {
        access,
        asked,
        reached,
    }
}

impl Mac {
    async fn call(&self, tool: &str) -> String {
        self.call_with(tool, json!({})).await.to_string()
    }

    async fn call_with(&self, tool: &str, arguments: Value) -> Value {
        let request = serde_json::from_value(json!({ "name": tool, "arguments": arguments }));
        let answer = Server(self.access.clone()).call(request.unwrap()).await;
        serde_json::to_value(answer).unwrap()
    }
}

#[tokio::test(start_paused = true)]
async fn a_no_keeps_the_agent_out_and_is_not_asked_again_at_once() {
    let mac = mac(Person::No);
    for tool in ["computer", "apps", "browser", "show_screen"] {
        assert!(mac.call(tool).await.contains(DENIED));
    }
    assert_eq!((mac.asked.load(SeqCst), mac.reached.load(SeqCst)), (1, 0));
    tokio::time::sleep(QUIET).await;
    mac.call("computer").await;
    assert_eq!(mac.asked.load(SeqCst), 2);
}

#[tokio::test(start_paused = true)]
async fn calls_that_wait_together_share_one_question() {
    let mac = mac(Person::Yes);
    let (one, two) = tokio::join!(mac.call("computer"), mac.call("apps"));
    assert!(one.contains("incomplete") && two.contains("incomplete"));
    assert_eq!(mac.asked.load(SeqCst), 1);
}

#[tokio::test(start_paused = true)]
async fn the_person_is_not_asked_before_macos_allows_it() {
    let mac = mac_that_is(false, Person::Yes);
    assert!(mac.call("computer").await.contains("Agents on this Mac"));
    mac.access.command_line("allow").await;
    assert_eq!(mac.access.left(), None);
    assert_eq!((mac.asked.load(SeqCst), mac.reached.load(SeqCst)), (0, 0));
}

#[tokio::test(start_paused = true)]
async fn no_answer_is_not_a_yes() {
    let mac = mac(Person::Away);
    assert!(mac.call("computer").await.contains(NO_ANSWER));
    assert_eq!(mac.reached.load(SeqCst), 0);
    assert_eq!(mac.access.left(), None);
}

#[tokio::test(start_paused = true)]
async fn the_terminal_answers_a_waiting_question() {
    for (line, allowed) in [("allow", true), ("deny", false)] {
        let mac = mac(Person::Away);
        let answer = async {
            while !mac.access.is_asking() {
                tokio::task::yield_now().await;
            }
            mac.access.command_line(line).await
        };
        let (call, _) = tokio::join!(mac.call("show_screen"), answer);
        assert_eq!(call.contains("can watch"), allowed, "{line}: {call}");
        assert_eq!(mac.access.left().is_some(), allowed);
    }
}

#[tokio::test(start_paused = true)]
async fn access_lasts_while_the_agent_works_and_watching_does_not_renew_it() {
    let mac = mac(Person::Away);
    mac.access.allow();
    for _ in 0..3 {
        tokio::time::sleep(IDLE - Duration::from_secs(1)).await;
        mac.call("computer").await;
        assert_eq!(mac.access.left(), Some(IDLE));
    }
    tokio::time::sleep(IDLE - Duration::from_secs(1)).await;
    mac.call_with("screen_frame", json!({ "shown": 0 })).await;
    assert_eq!(mac.access.left(), Some(Duration::from_secs(1)));
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert_eq!(mac.access.left(), None);
    assert!(mac.call("computer").await.contains(NO_ANSWER));
}

#[tokio::test(start_paused = true)]
async fn access_ends_at_the_limit_however_busy_the_agent_is() {
    let mac = mac(Person::Away);
    let minute = Duration::from_secs(60);
    let work = |minutes: u32| {
        let mac = &mac;
        async move {
            for _ in 0..minutes / 10 {
                tokio::time::sleep(10 * minute).await;
                mac.call("computer").await;
            }
        }
    };
    mac.access.allow();
    work(230).await;
    assert_eq!(mac.access.left(), Some(10 * minute));
    // The person can start the time again; the agent cannot.
    mac.access.allow();
    work(230).await;
    assert_eq!(mac.access.left(), Some(10 * minute));
    tokio::time::sleep(10 * minute).await;
    assert_eq!(mac.access.left(), None);
}

#[tokio::test(start_paused = true)]
async fn a_new_limit_shortens_open_access_and_lengthens_only_the_next() {
    let mac = mac(Person::Away);
    let minute = Duration::from_secs(60);
    mac.access.set_hours(2);
    mac.access.allow();
    for _ in 0..5 {
        tokio::time::sleep(10 * minute).await;
        mac.call("computer").await;
    }
    mac.access.set_hours(8);
    mac.access.set_hours(1);
    assert_eq!(mac.access.left(), Some(10 * minute));
    mac.access.set_hours(8);
    mac.call("computer").await;
    assert_eq!(mac.access.left(), Some(10 * minute));
    tokio::time::sleep(10 * minute).await;
    assert_eq!(mac.access.left(), None);
}

#[tokio::test(start_paused = true)]
async fn an_earlier_grant_does_not_end_a_later_one() {
    let mac = mac(Person::Away);
    mac.access.allow();
    tokio::time::sleep(IDLE / 2).await;
    mac.access.stop().await;
    mac.access.allow();
    tokio::time::sleep(IDLE / 2 + Duration::from_secs(1)).await;
    assert!(mac.access.left().is_some());
}

#[tokio::test(start_paused = true)]
async fn only_the_newest_view_gets_pictures_and_none_after_stop() {
    let mac = mac(Person::Yes);
    for _ in 0..2 {
        mac.call("show_screen").await;
    }
    let state = |answer: Value| answer["structuredContent"]["state"].clone();
    let frame = |shown| mac.call_with("screen_frame", json!({ "shown": shown }));
    assert_eq!(state(frame(1).await), "elsewhere");
    assert_eq!(state(frame(2).await), "open");
    mac.call("screen_stop").await;
    assert_eq!(state(frame(2).await), "ended");
    assert_eq!(mac.asked.load(SeqCst), 1, "a view never asks the person");
}

#[tokio::test]
async fn a_caller_without_the_key_is_turned_away() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    tokio::spawn(serve(mac(Person::Yes).access, listener, "right".into()));
    let body = r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"t","version":"1"}}}"#;
    for (header, status) in [
        ("", "401"),
        ("Authorization: Bearer wrong\r\n", "401"),
        ("Authorization: Bearer righ\r\n", "401"),
        ("Authorization: Bearer right\r\n", "200"),
    ] {
        let mut stream = TcpStream::connect(address).await.unwrap();
        let request = format!(
            "POST /mcp HTTP/1.1\r\nHost: mac\r\nAccept: application/json, text/event-stream\r\nContent-Type: application/json\r\n{header}Content-Length: {}\r\n\r\n{body}",
            body.len()
        );
        stream.write_all(request.as_bytes()).await.unwrap();
        let mut answer = [0; 12];
        stream.read_exact(&mut answer).await.unwrap();
        assert_eq!(&answer[9..], status.as_bytes(), "{header:?}");
    }
}

#[tokio::test]
async fn an_open_connection_closes_when_serving_ends() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let serving = tokio::spawn(serve(mac(Person::Yes).access, listener, "right".into()));
    let mut open = TcpStream::connect(address).await.unwrap();
    let request = b"GET /elsewhere HTTP/1.1\r\nHost: mac\r\nAuthorization: Bearer right\r\n\r\n";
    let mut answer = vec![0; 512];
    open.write_all(request).await.unwrap();
    let length = open.read(&mut answer).await.unwrap();
    assert!(answer[..length].starts_with(b"HTTP/1.1 404"));

    serving.abort();
    let _ = serving.await;
    let _ = open.write_all(request).await;
    assert_eq!(open.read(&mut answer).await.unwrap_or(0), 0);
}

#[test]
fn the_picture_follows_an_app_the_agent_selected_or_opened() {
    let answer = |text: &str, failed: bool| {
        let result = json!({ "content": [{ "type": "text", "text": text }], "isError": failed });
        super::selected(&serde_json::from_value(result).unwrap())
    };
    let opened = "Selected Odd (pid 1) (pid 501). Observe it with computer({}).";
    assert_eq!(answer(opened, false), Some(501));
    assert_eq!(answer(opened, true), None);
    assert_eq!(answer("Notes (pid 501), Mail (pid 502)", false), None);
}
