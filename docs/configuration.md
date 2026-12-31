# Configuration reference

AOS has three layers of configuration:

- the public `/runtime-config.json`, read by the browser;
- the aos-ui web server and tools MCP server (`AOS_UI_*` variables);
- the private harness-gw gateway configuration (a YAML file plus
  `HARNESS_GW_*` variables), which selects and authenticates the one native
  runtime.

## Public runtime configuration

The browser loads `/runtime-config.json` without caching. It has exactly two
runtime modes: `aos` for the harness-gw gateway on the same origin and
`fixture` for a deterministic local preview. Native provider URLs,
credentials, directories, and model identifiers never belong in this public
file.

```json
{
  "mode": "aos",
  "composerModelSelectorEnabled": true,
  "composerContextEnabled": true
}
```

Unknown fields are rejected. Published HTML Artifacts load no external assets
in preview.

The aos-ui web server serves the operator's file with three fields always
added, overriding any with those names the file contains:

- `buildId` — the served build, read from `dist/build-id`; the browser reloads once when it differs from the build it is running.
- `publicOrigins` — the comma-separated value of `AOS_UI_PUBLIC_ORIGIN`, parsed
  into an array: every origin people open AOS UI at, operator and guest alike,
  which are also the pages the sandbox page's header lets frame it.
- `mcpAppSandboxOrigin` — the value of `AOS_UI_MCP_APP_SANDBOX_ORIGIN`.

The browser uses `publicOrigins` and `mcpAppSandboxOrigin` to decide whether
to show MCP App views: it shows views only when its own origin is in
`publicOrigins` and the sandbox origin differs from that. A workspace opened at
an address not in `publicOrigins`, or opened at the sandbox origin itself, shows
views as unavailable and names the setting. It reports the domains a view's
policy applies against `publicOrigins`, as the server builds that policy.

The guest surface needs no file: it answers a generated `{ "surface": "guest"
}` with `buildId` and the same `publicOrigins` and `mcpAppSandboxOrigin` the
operator surface carries. The browser refetches the
configuration on reconnect and when the tab regains focus, and reloads once
when the served `buildId` differs from the build it is running.

## Local development

Vite derives the same public shape when no configuration file is supplied.

| Variable                                 | Default                                           | Use                                                                                                                                                                                                                 |
| ---------------------------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AOS_UI_RUNTIME_CONFIG_FILE`             | unset                                             | Public runtime JSON file. Also read by the web server; required in every non-fixture setup.                                                                                                                         |
| `AOS_UI_RUNTIME_MODE`                    | `aos`                                             | `aos` or explicit `fixture`.                                                                                                                                                                                        |
| `AOS_UI_GATEWAY_TARGET`                  | unset                                             | Gateway that Vite forwards `/api/v1` (HTTP and WebSocket) to, such as `http://127.0.0.1:4100`. Unset, Vite forwards nothing and says so at startup; fixture mode needs none.                                        |
| `AOS_UI_PUBLIC_ORIGIN`                   | `http://localhost:<port>,http://127.0.0.1:<port>` | Every origin people open AOS UI at, comma-separated, a guest page that frames Vite's sandbox included. Vite defaults to the port it serves on; set this when Vite is behind a named address such as a tailnet name. |
| `AOS_UI_MCP_APP_SANDBOX_ORIGIN`          | `http://sandbox.localhost:<port>`                 | MCP App sandbox origin. Vite defaults to the same port; set this to match when `AOS_UI_PUBLIC_ORIGIN` is set.                                                                                                       |
| `AOS_UI_COMPOSER_MODEL_SELECTOR_ENABLED` | `true`                                            | Set `false` to hide model selection.                                                                                                                                                                                |
| `AOS_UI_COMPOSER_CONTEXT_ENABLED`        | `true`                                            | Set `false` to hide context usage.                                                                                                                                                                                  |
| `AOS_UI_TOOLS_MCP_URL`                   | `http://127.0.0.1:4110/mcp`                       | Tools MCP server URL that `bun run opencode:serve` registers as `aos-ui`.                                                                                                                                           |

The gateway privately selects and authenticates exactly one Hermes, OpenClaw,
or OpenCode runtime. Hermes is the primary and first-supported harness. There
is no browser runtime mode or provider route for any of them. Run the gateway
from its own checkout; see
[harness-gw `README.md`](https://github.com/AlmogBaku/harness-gw/blob/main/README.md).

## Web server

`bun run web:serve` (`server/cli.ts`) serves the built app, the listener's page
policy (both the operator and guest pages carry `frame-src` naming the one
sandbox origin; the guest page also carries a full CSP and framing headers),
`/runtime-config.json`, and a `/healthz` liveness check. It answers `GET` and
`HEAD` only; any other method gets 405, and every `/api` path is 404, because
the gateway answers `/api/v1` beside it.

| Variable                        | Default                                        | Use                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------------- | ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AOS_UI_WEB_HOST`               | `127.0.0.1`                                    | Operator surface bind address: `127.0.0.1`, `::1`, or a wildcard with `AOS_UI_WEB_EXPOSURE`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `AOS_UI_WEB_PORT`               | `3000`                                         | Operator surface port. It also answers the MCP App sandbox address and the stable hosts.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `AOS_UI_PUBLIC_ORIGIN`          | required unless `AOS_UI_GATEWAY_TARGET` is set | Every exact origin the browser opens AOS UI at, operator and guest alike, comma-separated. Must be [exact origins](#exact-origins), or the native app's `tauri://localhost` ([MCP App views in the app](native-app.md#mcp-app-views-in-the-app)). Served in both surfaces' `/runtime-config.json` as `publicOrigins`.                                                                                                                                                                                                                                                                                                   |
| `AOS_UI_MCP_APP_SANDBOX_ORIGIN` | required                                       | The one sandbox origin both listeners' MCP App views load from, such as `https://mcp-apps.example.com`. Must be an exact origin differing in host and port from every origin in `AOS_UI_PUBLIC_ORIGIN`, `https:` when any of them is, and loopback exactly when they are, then a `*.localhost` name. Served in both surfaces' `/runtime-config.json` as `mcpAppSandboxOrigin`.                                                                                                                                                                                                                                          |
| `AOS_UI_GATEWAY_TARGET`         | unset                                          | The gateway operator listener's direct port, such as `http://127.0.0.1:4100`, an exact origin. The web server reads the gateway's tailnet address there (`GET /api/v1/tailscale`) at startup and every 30 s (every 2 s while it has none), and adds it to the operator listener's origins; see [Origins with a tailnet path](#origins-with-a-tailnet-path). Unset, it reads none. With it set, `AOS_UI_PUBLIC_ORIGIN` may be empty.                                                                                                                                                                                     |
| `AOS_UI_GUEST_WEB_PORT`         | unset                                          | Guest surface port; the guest surface runs only when it is set and not empty.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `AOS_UI_GUEST_WEB_HOST`         | `127.0.0.1`                                    | Guest surface bind address, under the same rule as `AOS_UI_WEB_HOST`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `AOS_UI_WEB_EXPOSURE`           | unset                                          | `private-container` allows a wildcard bind (`0.0.0.0` or `::`) inside a private container network.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `AOS_UI_MCP_APP_STABLE_ORIGINS` | unset                                          | Optional MCP App stable origins wildcard: `<scheme>://*.<domain>[:port]`. Off while unset; a view that asks for a stable domain loads from that origin instead of the shared sandbox. The web server refuses to start when the value is set but malformed, when any page's host is at or below `<domain>`, when the sandbox's host is below it (it may be `<domain>` itself, such as `https://mcp-apps.example.com` beside `https://*.mcp-apps.example.com`), when the wildcard is `http:` under an `https:` page, or when loopback status does not match. See [Stable origins](deployment.md#stable-origins-optional). |
| `AOS_UI_STATIC_ROOT`            | `/app/dist`                                    | The built app, holding `build-id` beside the assets.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `AOS_UI_RUNTIME_CONFIG_FILE`    | `/run/aos-ui/runtime-config.json`              | The operator's public runtime configuration.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |

The sandbox address answers 404 to service-worker script requests
(`Service-Worker:` header) so nothing installs a worker there.

The web server refuses to start when a required origin setting is missing or
not an [exact origin](#exact-origins), or when the sandbox shares a host and port
with an origin in `AOS_UI_PUBLIC_ORIGIN`, is loopback while one of them is not
or the reverse, is `http:` under an `https:` one, or is loopback but not a
`*.localhost` name. Both listeners share the one sandbox. See
[MCP App sandbox origins](deployment.md#mcp-app-sandbox-origins) for naming and
proxy guidance.

### Origins with a tailnet path {#origins-with-a-tailnet-path}

The gateway's Tailscale node adds its operator listener's `ts.net` origin to
the gateway's own origin policy, and the web server and the tools MCP server
learn it from the gateway, so a renamed node needs no edit here:

- the web server reads `GET /api/v1/tailscale` at
  [`AOS_UI_GATEWAY_TARGET`](#web-server), the gateway operator listener's
  direct port, at startup and every 30 s, or every 2 s while its last
  read named no address (the gateway unreachable, still starting, or its
  node not `running` with a URL). While the node is `running`, its
  address, such as `https://aos.tail1234.ts.net`, joins the operator
  listener's `publicOrigins` and the pages that may frame the sandbox. The
  guest listener never gets it.
- the tools MCP server reads the same route at every base URL in
  [`AOS_UI_TOOLS_MCP_UPSTREAMS`](#tools-mcp-server); only the operator
  listener answers it, and the address is read at the base that named it.

The learned address is checked by the rules a listed origin is: one that
shares the sandbox's host and port, or sits on the other side of loopback
from the listed origins, is logged and left out. A read that fails keeps the
last address and is logged once; once the node stops running, the address is
dropped. Origins you list stay: listing the `ts.net` origin, or mapping it in
`AOS_UI_TOOLS_MCP_UPSTREAMS`, still works and wins over the learned base.
List the guest listener's tailnet origin, `https://aos.<tailnet>.ts.net:10000`,
yourself: the gateway reports only the operator's.

The one sandbox origin must be reachable from every path that loads pages:

- `https://aos.<tailnet>.ts.net:8443`, which the node serves whenever a
  listener is on the tailnet, only when every such path is a tailnet path;
- otherwise the sandbox host your reverse proxy or tunnel gives, such as
  `https://mcp-apps.example.com`. Tailnet clients reach it over the normal
  network.

The browser keeps using the one sandbox origin `/runtime-config.json` reports,
whichever path loaded the page. See the
[example topology](deployment.md#example-topology).

The guest surface never serves `/auth`, `/sw.js`, or `/manifest.webmanifest`.

### Exact origins {#exact-origins}

Every origin setting takes exact origins, the ones `isMcpAppPolicyOrigin` in
`@harness-gw/sdk/protocol` accepts: an `http:` or `https:` origin written
exactly as a browser's `URL` writes it, whose host is a name or an IPv4
address. It is lowercase, ends without a path or `/`, and names no port that is
its scheme's default; an IPv6 literal is refused. `https://agents.example.com` and
`http://127.0.0.1:3000` are exact; `https://agents.example.com/`,
`https://Agents.example.com`, `https://agents.example.com:443`, and `http://[::1]:3000`
are not.

## Tools MCP server {#tools-mcp-server}

The tools MCP server (`bun run tools-mcp:serve`, or the
`Dockerfile`'s `tools-mcp` target, on port `4110`) serves `render_chart`, `render_map`,
`render_stats`, and `present_artifact`. For file reads, the artifact view calls
`readServerResource` with the address from its host context; the server fetches
the file from the gateway's file route, server to server. These settings govern
that behavior and the server's stable-origins declaration:

| Variable                        | Default | Use                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------------------- | ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AOS_UI_PUBLIC_ORIGIN`          | unset   | Every origin the browser opens AOS UI at, the same list the web server reads. The server accepts file-address reads only for addresses whose origin is in this list.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `AOS_UI_TOOLS_MCP_UPSTREAMS`    | unset   | The gateway listener's direct port the server reads each page origin's addresses at, keeping the origin's `Host`. Format: `<page origin>=<base URL>`, comma-separated, each origin mapped to its own listener's direct port, since only the gateway's guest listener accepts a guest signed URL. Set it for every listed origin: otherwise the server reads through whatever is in front of the gateway. The server also reads the gateway's tailnet address at these base URLs every 30 s (every 2 s while it has none) and accepts reads on it at the base that answered ([Origins with a tailnet path](#origins-with-a-tailnet-path)), so the operator's `ts.net` origin needs no entry. Such as `https://agents.example.com=http://127.0.0.1:4100,https://guests.example.com=http://127.0.0.1:4101`. |
| `AOS_UI_TOOLS_MCP_DATA_DIR`     | unset   | The directory the server keeps comment threads on Artifacts in, as one SQLite file; comments are on exactly when it is set. Unset, the server offers no comment tools and ignores `present_artifact`'s `answers`, and the artifact view, whose comment list then fails, shows no comment layer. Whoever can open a file's view reads and writes its comments. Give the directory a volume and back it up: losing the file loses every thread.                                                                                                                                                                                                                                                                                                                                                            |
| `AOS_UI_MCP_APP_STABLE_ORIGINS` | unset   | The same wildcard the web server reads. When set, the tools server declares a stable domain for the artifact view.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `AOS_UI_TOOLS_MCP_URL`          | unset   | The URL the gateway dials this server at, such as `http://127.0.0.1:4110/mcp`. It must match the URL the gateway uses exactly — including the `mcpApps.fallback` override if one is set — so the key computed here matches the key the gateway checks.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

With `AOS_UI_PUBLIC_ORIGIN` unset, the server refuses all file reads and logs
the reason on startup. With either `AOS_UI_MCP_APP_STABLE_ORIGINS` or
`AOS_UI_TOOLS_MCP_URL` unset, the artifact view declares no stable domain and
the server logs why on stderr. Under `--stdio` the server also declares none,
because no gateway dials a URL for it. A malformed value for either setting
stops the server, but only when both are set and it is not under `--stdio`;
otherwise it declares none and says why on stderr.

The other three views (`render_chart`, `render_map`, `render_stats`) declare no
stable domain regardless of these settings.

## Gateway configuration

The harness-gw gateway reads one private YAML file. Every key, its default,
its `HARNESS_GW_*` override, and its validation rules are documented in
harness-gw's
[configuration reference](https://github.com/AlmogBaku/harness-gw/blob/main/docs/configuration.md);
the wire and HTTP API, including origin rules, are in its
[`docs/protocol.md`](https://github.com/AlmogBaku/harness-gw/blob/main/docs/protocol.md).
Start from the example for the selected runtime in harness-gw's `examples/`:
[`config.hermes.example.yaml`](https://github.com/AlmogBaku/harness-gw/blob/main/examples/config.hermes.example.yaml),
[`config.openclaw.example.yaml`](https://github.com/AlmogBaku/harness-gw/blob/main/examples/config.openclaw.example.yaml),
or
[`config.opencode.example.yaml`](https://github.com/AlmogBaku/harness-gw/blob/main/examples/config.opencode.example.yaml).

What an aos-ui operator needs beyond that reference:

- **Validate first.** `harness-gw config check --config <path>` validates the
  file and its `HARNESS_GW_*` overrides and starts nothing. An invalid
  configuration logs `gateway.start_failed` naming each failing field, never
  its value.
- **Ownership.** The file must be owned by the user the gateway runs as at
  mode `0600` or `0640`, or by root at `0644`, and never be group- or
  world-writable; a file left at `0664` by `umask 002` fails startup.
- **Listeners.** The operator listener (`listen`) and the guest listener
  (`guest.listen`) are each their own direct port, `4100` and `4101` in
  harness-gw's examples; a wildcard host needs `exposure: private-container`.
  The operator listener's direct port has no application authentication; its
  tailnet path identifies each operator (the `tailscale` block, see
  harness-gw's [Tailscale guide](https://github.com/AlmogBaku/harness-gw/blob/main/docs/tailscale.md)).
- **Origins.** Each listener's `publicOrigin` must be the exact origin the
  browser uses: the HTTPS name of your own reverse proxy in front of the
  direct ports, such as `https://agents.example.com` and
  `https://guests.example.com`, or a loopback origin when a local reverse
  proxy joins them. A listener on the tailnet adds its `ts.net` origin
  itself. A non-loopback origin must be `https:`.
  The `aos-invite-link` skill's `curl` creates invitations without an
  `Origin`, which the operator listener allows for that one route.
- **Operator-only.** A configuration with no `guest` block has no guest
  listener; see [Deployment](deployment.md#run-without-the-guest-listener) for the
  matching web server change.

### Voice providers {#voice-providers}

A `voice` block routes transcription and read-aloud through an
OpenAI-compatible speech provider; without it only the runtime's native speech
is used. Its fields and `fallback`/`override` modes are in harness-gw's
configuration reference. Its `apiKeyFile` entries are files the gateway reads,
never values in an environment variable or the configuration file, and are
unrelated to OpenCode's `AOS_UI_OPENAI_COMPATIBLE_API_KEY`; see
[Deployment](deployment.md#voice-provider-key-files).

### MCP Apps fallback {#mcp-apps-fallback}

On Hermes and OpenCode the gateway reads an App's view through its own MCP
client from the server URL the runtime reports. A Hermes on the host registers
the `aos-ui` tools server as `http://127.0.0.1:4110/mcp`, which a gateway that
does not share Hermes' loopback, such as one in its own container, cannot
reach, so the gateway configuration overrides it with an address it can reach:

```yaml
mcpApps:
  fallback:
    servers:
      aos-ui:
        url: http://tools-mcp:4110/mcp
```

harness-gw's Hermes example sets this, for a tools server reachable as the
host name `tools-mcp`. A gateway that shares Hermes' loopback needs no
override. An override never adds a server the
runtime does not report. OpenClaw serves Apps natively and ignores the block.
See [MCP Apps](mcp-apps.md) for what a view may do once it is served.

### MCP App files {#mcp-app-files}

`present_artifact` names the file it presents, and the gateway reads it for
the view through the runtime; the view never sees its path. An `mcpApps.files`
block decides which calls and folders qualify:

```yaml
mcpApps:
  files:
    servers: [aos-ui]
    operator:
      agentFolder: true
      allow: [/srv/reports]
      deny: [/srv/reports/drafts]
    guest:
      allow: [/srv/reports/shared]
    viewer:
      server: aos-ui
      resource: ui://aos-ui/artifact
```

- `servers` defaults to `[aos-ui]` (which also matches `aos_ui`); a call from
  any other server gets no files.
- Operators get the Agent's own folder by default. Guests get nothing until
  `guest` allows a folder, and a guest read must pass the `operator` folders
  too. A denial beats an allowance.
- Credential folders and names (`.ssh`, `.env`, `*.pem`, SSH keys, and the
  rest of harness-gw's list) are refused whatever the folders say, and a
  symbolic link cannot lead out of an allowed folder.
- `viewer` names the view a published attachment opens in; the default is
  `aos-ui`'s `ui://aos-ui/artifact`.

The full rules are in harness-gw's configuration reference; see
[MCP Apps](mcp-apps.md#files) for the routes.

### Push (optional)

Push is configured in the gateway: its `push` block, or the
matching `HARNESS_GW_*` overrides, names the state directory, the VAPID key file
and contact, and optionally the APNs key; see harness-gw's
[push configuration](https://github.com/AlmogBaku/harness-gw/blob/main/docs/configuration.md#push)
and [Deployment](deployment.md#push-state-and-keys). Without it, tab-only
delivery stays active.
