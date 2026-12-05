//! Pure address rules: what the operator may enter as the deployment address,
//! and which socket URL the stored address allows. No Tauri types here, so the
//! rules are unit-tested without a running app.
//!
//! Ported from the ALM-109 device probe (`src-tauri/src/origin.rs`), which
//! passed on the Mac.

use url::{Host, Url};

/// Parses `input` as a strict `https` origin and returns its canonical form
/// (`https://host` or `https://host:port`, lowercase, no trailing slash).
///
/// Refused: any scheme but `https`, credentials, a path other than `/`, a
/// query, a fragment, whitespace or control characters, percent-escapes,
/// URL-pattern and glob syntax (`* ? ( ) { } [ ] + \ ^ |`), IPv6 literals
/// (`[` `]` are pattern syntax in the http plugin's scope), and any spelling
/// the canonical form does not reproduce, so the value the shell grants is the
/// value the operator typed. The http plugin's scope entry is a URL pattern, so
/// a pattern character that got through would widen the grant.
pub fn parse_strict_https_origin(input: &str) -> Result<String, String> {
    if input.is_empty() {
        return Err("empty address".into());
    }
    if input.len() > 253 + "https://:65535/".len() {
        return Err("address too long".into());
    }
    if let Some(c) = input
        .chars()
        .find(|c| c.is_whitespace() || c.is_control() || !c.is_ascii())
    {
        return Err(format!("address contains a disallowed character {c:?}"));
    }
    if let Some(c) = input.chars().find(|c| {
        matches!(
            c,
            '*' | '?'
                | '('
                | ')'
                | '{'
                | '}'
                | '['
                | ']'
                | '+'
                | '\\'
                | '^'
                | '|'
                | '%'
                | '#'
                | '@'
        )
    }) {
        return Err(format!(
            "address contains {c:?}; patterns, credentials, queries, fragments and escapes are not accepted"
        ));
    }

    let url = Url::parse(input).map_err(|e| format!("not a URL: {e}"))?;
    if url.scheme() != "https" {
        return Err(format!("scheme must be https, got {}", url.scheme()));
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("credentials are not accepted".into());
    }
    if url.query().is_some() || url.fragment().is_some() {
        return Err("a query or fragment is not accepted".into());
    }
    if url.path() != "/" {
        return Err(format!("a path is not accepted (got {})", url.path()));
    }
    match url.host() {
        Some(Host::Domain(domain)) => {
            let labels_ok = domain.split('.').all(|label| {
                !label.is_empty()
                    && label.len() <= 63
                    && !label.starts_with('-')
                    && !label.ends_with('-')
                    && label
                        .chars()
                        .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
            });
            if !labels_ok {
                return Err(format!("host {domain:?} is not a plain DNS name"));
            }
        }
        Some(Host::Ipv4(_)) => {}
        Some(Host::Ipv6(_)) => return Err("IPv6 literals are not accepted".into()),
        None => return Err("missing host".into()),
    }

    let canonical = url.origin().ascii_serialization();
    // The only spellings accepted are the canonical one, with an optional single
    // trailing slash, and (for the default port) an explicit `:443`.
    let mut accepted = vec![canonical.clone(), format!("{canonical}/")];
    if url.port().is_none() {
        accepted.push(format!("{canonical}:443"));
        accepted.push(format!("{canonical}:443/"));
    }
    if !accepted.iter().any(|a| a == &input.to_ascii_lowercase()) {
        return Err(format!(
            "address must be written as the bare origin {canonical}"
        ));
    }
    Ok(canonical)
}

/// Checks that `requested` is a `wss://` URL on exactly the stored origin's
/// host and port, with no credentials or fragment, and returns it.
/// `stored_origin` must come from [`parse_strict_https_origin`].
pub fn socket_target(stored_origin: &str, requested: &str) -> Result<Url, String> {
    let stored = Url::parse(stored_origin).map_err(|e| format!("stored origin invalid: {e}"))?;
    let url = Url::parse(requested).map_err(|e| format!("socket URL invalid: {e}"))?;
    if url.scheme() != "wss" {
        return Err(format!("socket scheme must be wss, got {}", url.scheme()));
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("socket URL must not carry credentials".into());
    }
    if url.fragment().is_some() {
        return Err("socket URL must not carry a fragment".into());
    }
    if url.host() != stored.host() || url.port_or_known_default() != stored.port_or_known_default()
    {
        return Err("socket URL is not on the stored host and port".into());
    }
    Ok(url)
}

/// Whether `url` is on exactly `origin` (scheme, host and port). Used to
/// decide which redirects the shell's own requests may follow.
pub fn same_origin(origin: &Url, url: &Url) -> bool {
    url.origin() == origin.origin()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_bare_https_origins() {
        for (input, expected) in [
            ("https://gateway.example", "https://gateway.example"),
            ("https://gateway.example/", "https://gateway.example"),
            (
                "https://gateway.example:8443",
                "https://gateway.example:8443",
            ),
            ("https://gateway.example:443", "https://gateway.example"),
            ("https://GATEWAY.example", "https://gateway.example"),
            ("https://192.0.2.7:8443", "https://192.0.2.7:8443"),
        ] {
            assert_eq!(
                parse_strict_https_origin(input).as_deref(),
                Ok(expected),
                "{input}"
            );
        }
    }

    #[test]
    fn refuses_non_https() {
        for input in [
            "http://gateway.example",
            "wss://gateway.example",
            "ftp://gateway.example",
            "tauri://localhost",
            "gateway.example",
            "//gateway.example",
        ] {
            assert!(
                parse_strict_https_origin(input).is_err(),
                "accepted {input:?}"
            );
        }
    }

    #[test]
    fn refuses_patterns() {
        for input in [
            "https://*",
            "https://*.example",
            "https://gateway.example/*",
            "https://gateway.example:*",
            "https://gateway.example:{port}",
            "https://gateway.example:8443:9",
            "https://gate(way).example",
            "https://gateway+.example",
            "https://[::1]:8443",
        ] {
            assert!(
                parse_strict_https_origin(input).is_err(),
                "accepted {input:?}"
            );
        }
    }

    #[test]
    fn refuses_paths_queries_and_fragments() {
        for input in [
            "https://gateway.example/path",
            "https://gateway.example/api/v1",
            "https://gateway.example/./",
            "https://gateway.example//",
            "https://gateway.example?x=1",
            "https://gateway.example/?",
            "https://gateway.example#x",
        ] {
            assert!(
                parse_strict_https_origin(input).is_err(),
                "accepted {input:?}"
            );
        }
    }

    #[test]
    fn refuses_credentials() {
        for input in [
            "https://user:pw@gateway.example",
            "https://user@gateway.example",
            "https://:pw@gateway.example",
        ] {
            assert!(
                parse_strict_https_origin(input).is_err(),
                "accepted {input:?}"
            );
        }
    }

    #[test]
    fn refuses_odd_spellings() {
        for input in [
            "",
            " https://gateway.example",
            "https://gateway.example ",
            "https://gate%77ay.example",
            "https://gate_way.example",
            "https://-gateway.example",
            "https://gateway.example.",
            "https://exämple.example",
            "https://0x7f.0.0.1",
        ] {
            assert!(
                parse_strict_https_origin(input).is_err(),
                "accepted {input:?}"
            );
        }
    }

    #[test]
    fn socket_only_on_the_stored_host_and_port() {
        let stored = "https://gateway.example:8443";
        assert!(socket_target(stored, "wss://gateway.example:8443/api/v1/acp?x=1").is_ok());
        for bad in [
            "wss://other.example/api/v1/acp",
            "wss://gateway.example/api/v1/acp",
            "wss://gateway.example:9443/api/v1/acp",
            "ws://gateway.example:8443/api/v1/acp",
            "https://gateway.example:8443/api/v1/acp",
            "wss://gateway.example:8443@other.example/api/v1/acp",
            "wss://u:p@gateway.example:8443/api/v1/acp",
            "wss://gateway.example.other.example:8443/api/v1/acp",
            "wss://gateway.example:8443/api/v1/acp#frag",
            "not a url",
        ] {
            assert!(socket_target(stored, bad).is_err(), "accepted {bad:?}");
        }
        let default_port = "https://gateway.example";
        assert!(socket_target(default_port, "wss://gateway.example/api/v1/acp").is_ok());
        assert!(socket_target(default_port, "wss://gateway.example:443/api/v1/acp").is_ok());
        assert!(socket_target(default_port, "wss://gateway.example:8443/api/v1/acp").is_err());
    }

    #[test]
    fn same_origin_is_exact() {
        let origin = Url::parse("https://gateway.example").unwrap();
        let same = Url::parse("https://gateway.example:443/x").unwrap();
        assert!(same_origin(&origin, &same));
        for other in [
            "http://gateway.example/x",
            "https://gateway.example:8443/x",
            "https://other.example/x",
            "https://sub.gateway.example/x",
        ] {
            assert!(
                !same_origin(&origin, &Url::parse(other).unwrap()),
                "{other}"
            );
        }
    }
}
