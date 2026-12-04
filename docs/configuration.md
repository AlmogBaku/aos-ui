# Configuration reference

AOS has three layers of configuration:

- the public `/runtime-config.json`, read by the browser;
- the aos-ui web server and Compose stack (`AOS_UI_*` variables, Caddy);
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

`bun run web:serve` (`server/cli.ts`) serves the built app, the lane's page
policy (both the operator and guest pages carry `frame-src` naming the one
sandbox origin; the guest page also carries a full CSP and framing headers),
`/runtime-config.json`, and a `/healthz` liveness check. It answers `GET` and
`HEAD` only; any other method gets 405, and every `/api` path is 404, because
the gateway answers `/api/v1` beside it.

| Variable                        | Default                                                                                                                                                              | Use                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AOS_UI_WEB_HOST`               | `127.0.0.1`                                                                                                                                                          | Operator surface bind address: `127.0.0.1`, `::1`, or a wildcard with `AOS_UI_WEB_EXPOSURE`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `AOS_UI_WEB_PORT`               | `3000`                                                                                                                                                               | Operator surface port. Compose uses `4200`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `AOS_UI_PUBLIC_ORIGIN`          | required; Compose defaults to `http://localhost:<port>,http://127.0.0.1:<port>` on the operator lane's port, and a harness overlay adds the same on the guest lane's | Every exact origin the browser opens AOS UI at, operator and guest alike, comma-separated. Must be [exact origins](#exact-origins), or the native app's `tauri://localhost` ([MCP App views in the app](native-app.md#mcp-app-views-in-the-app)). Served in both surfaces' `/runtime-config.json` as `publicOrigins`.                                                                                                                                                                                                                                                                                                   |
| `AOS_UI_MCP_APP_SANDBOX_ORIGIN` | required; Compose defaults to `http://sandbox.localhost:<port>`, the sandbox site's port (`AOS_UI_SANDBOX_PUBLISHED_PORT`)                                           | The one sandbox origin both lanes' MCP App views load from, such as `https://mcp-apps.example.com`. Must be an exact origin differing in host and port from every origin in `AOS_UI_PUBLIC_ORIGIN`, `https:` when any of them is, and loopback exactly when they are, then a `*.localhost` name. Served in both surfaces' `/runtime-config.json` as `mcpAppSandboxOrigin`.                                                                                                                                                                                                                                              |
| `AOS_UI_GUEST_WEB_PORT`         | unset                                                                                                                                                                | Guest surface port; the guest surface runs only when it is set. Compose's harness overlays use `4201`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `AOS_UI_GUEST_WEB_HOST`         | `127.0.0.1`                                                                                                                                                          | Guest surface bind address, under the same rule as `AOS_UI_WEB_HOST`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `AOS_UI_WEB_EXPOSURE`           | unset                                                                                                                                                                | `private-container` allows a wildcard bind (`0.0.0.0` or `::`) inside a private container network.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `AOS_UI_MCP_APP_STABLE_ORIGINS` | unset                                                                                                                                                                | Optional MCP App stable origins wildcard: `<scheme>://*.<domain>[:port]`. Off while unset; a view that asks for a stable domain loads from that origin instead of the shared sandbox. The web server refuses to start when the value is set but malformed, when any lane's host is at or below `<domain>`, when the sandbox's host is below it (it may be `<domain>` itself, such as `https://mcp-apps.example.com` beside `https://*.mcp-apps.example.com`), when the wildcard is `http:` under an `https:` lane, or when loopback status does not match. See [Stable origins](deployment.md#stable-origins-optional). |
| `AOS_UI_STATIC_ROOT`            | `/app/dist`                                                                                                                                                          | The built app, holding `build-id` beside the assets.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `AOS_UI_RUNTIME_CONFIG_FILE`    | `/run/aos-ui/runtime-config.json`                                                                                                                                    | The operator's public runtime configuration.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |

The sandbox address answers 404 to service-worker script requests
(`Service-Worker:` header) so nothing installs a worker there.

The web server refuses to start when a required origin setting is missing or
not an [exact origin](#exact-origins), or when the sandbox shares a host and port
with an origin in `AOS_UI_PUBLIC_ORIGIN`, is loopback while one of them is not
or the reverse, is `http:` under an `https:` one, or is loopback but not a
`*.localhost` name. Both lanes share the one sandbox. See
[MCP App sandbox origins](deployment.md#mcp-app-sandbox-origins) for naming and
proxy guidance.

The guest surface never serves `/auth`, `/sw.js`, or `/manifest.webmanifest`.

### Exact origins {#exact-origins}

Every origin setting takes exact origins, the ones `isMcpAppPolicyOrigin` in
`@harness-gw/sdk/protocol` accepts: an `http:` or `https:` origin written
exactly as a browser's `URL` writes it, whose host is a name or an IPv4
address. It is lowercase, ends without a path or `/`, and names no port that is
its scheme's default; an IPv6 literal is refused. `https://agents.example` and
`http://127.0.0.1:3000` are exact; `https://agents.example/`,
`https://Agents.example`, `https://agents.example:443`, and `http://[::1]:3000`
are not.

## Compose host variables

These variables control how the Compose stack publishes its listeners on the
host. They are not read by the Vite dev server. Caddy is the only published
lane listener; the `tools-mcp` service has no authentication and is always
published on `127.0.0.1`, whatever the operator bind address.

| Variable                        | Default                              | Use                                                                                     |
| ------------------------------- | ------------------------------------ | --------------------------------------------------------------------------------------- |
| `AOS_UI_BIND_ADDRESS`           | `127.0.0.1`                          | Host bind address for the operator lane.                                                |
| `AOS_UI_WEB_PUBLISHED_PORT`     | `3000`                               | Host port for the operator lane (Caddy `:18080`).                                       |
| `AOS_UI_SANDBOX_BIND_ADDRESS`   | `127.0.0.1`                          | Host bind address for the MCP App sandbox site, apart from both lanes'.                 |
| `AOS_UI_SANDBOX_PUBLISHED_PORT` | `3002`                               | Host port for the MCP App sandbox site (Caddy `:18082`), which belongs to neither lane. |
| `AOS_UI_GUEST_BIND_ADDRESS`     | `127.0.0.1`                          | Host bind address for the guest lane.                                                   |
| `AOS_UI_GUEST_PUBLISHED_PORT`   | `3001`                               | Host port for the guest lane (Caddy `:18081`), added by a harness overlay.              |
| `AOS_UI_PUBLIC_HOST`            | unset                                | Extra `Host` name the operator lane answers, such as a tailnet name.                    |
| `AOS_UI_GUEST_PUBLIC_HOST`      | unset                                | Extra `Host` name the guest lane answers.                                               |
| `AOS_UI_TOOLS_MCP_PORT`         | `4110`                               | Loopback host port for the `tools-mcp` service.                                         |
| `AOS_UI_HOST_UID`/`_GID`        | `1000`                               | Numeric owner of the mounted secret files; the gateway runs as this user.               |
| `HARNESS_GW_IMAGE`              | `ghcr.io/almogbaku/harness-gw:1.0.0` | Gateway image a harness overlay runs.                                                   |
| `HARNESS_GW_CONFIG_FILE`        | required by a harness overlay        | Host path of the private gateway configuration.                                         |

Each harness overlay also requires its secret-file variables, such as
`HARNESS_GW_HERMES_TOKEN_FILE` and `HARNESS_GW_GUEST_INVITE_SIGNING_KEY_FILE`;
see [Deployment](deployment.md).

## Tools MCP server {#tools-mcp-server}

The stateless `tools-mcp` service serves `render_chart`, `render_map`,
`render_stats`, and `present_artifact`. For file reads, the artifact view calls
`readServerResource` with the address from its host context; the server fetches
the file from the gateway's file route, server to server. These settings govern
that behavior and the server's stable-origins declaration:

| Variable                          | Default                                                                                                                                                                                                    | Use                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AOS_UI_PUBLIC_ORIGIN`            | (set by each Compose shape)                                                                                                                                                                                | Every origin the browser opens AOS UI at. The server accepts file-address reads only for addresses whose origin is in this list. Compose sets it on the `tools-mcp` service alongside the web server; set it explicitly when running outside Compose.                                                                                                                                                                                                                                                                                                                                                                         |
| `AOS_UI_TOOLS_MCP_LANE_UPSTREAMS` | the bridged shapes map the loopback default origins to `http://caddy:18080` (operator) and `http://caddy:18081` (guest); empty under host networking, whose default origins are Caddy's own loopback sites | The lane's own Caddy site the server reads each lane's addresses at, keeping the lane's `Host`. Format: `<lane origin>=<base URL>`, comma-separated, each lane origin mapped to its own lane's site, since only the gateway's guest listener accepts a guest pass. Whenever the lane origins are not the loopback defaults, set it: otherwise the server reads through the public edge in front of Caddy. Under host networking, `https://agents.example.com=http://127.0.0.1:18080,https://guest.example.com=http://127.0.0.1:18081`; in a bridged shape, the same origins to `http://caddy:18080` and `http://caddy:18081`. |
| `AOS_UI_MCP_APP_STABLE_ORIGINS`   | unset                                                                                                                                                                                                      | The same wildcard the web server reads. When set, the tools server declares a stable domain for the artifact view.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `AOS_UI_TOOLS_MCP_URL`            | `http://tools-mcp:4110/mcp` (Hermes and OpenCode overlays); `http://127.0.0.1:${AOS_UI_TOOLS_MCP_PORT:-4110}/mcp` (the base and OpenClaw setups); `http://127.0.0.1:4110/mcp` (host networking)            | The URL the gateway dials this server at. It must match the URL the gateway uses exactly — including the `mcpApps.fallback` override if one is set — so the key computed here matches the key the gateway checks. Defaults follow each Compose shape; set it explicitly when the gateway configuration dials another URL.                                                                                                                                                                                                                                                                                                     |

With `AOS_UI_PUBLIC_ORIGIN` unset, the server refuses all file reads and logs
the reason on startup. With either `AOS_UI_MCP_APP_STABLE_ORIGINS` or
`AOS_UI_TOOLS_MCP_URL` unset, the artifact view declares no stable domain and
the server logs why on stderr. Under `--stdio` the server also declares none,
because no gateway dials a URL for it. A malformed value for either setting
stops the server, but only when both are set and it is not under `--stdio`;
otherwise it declares none and says why on stderr.

The other three views (`render_chart`, `render_map`, `render_stats`) declare no
stable domain regardless of these settings.

## Caddy routing

`deploy/Caddyfile` (and `deploy/caddy/guest.caddy`, mounted by the harness
overlays) gives each lane one origin: `/api/v1/*`, HTTP and WebSocket, goes to
that lane's gateway listener, and everything else to that lane's aos-ui web
server listener. The lane is the port, never the path.

- Each lane site answers only `127.0.0.1`, `localhost`, and the optional
  `AOS_UI_PUBLIC_HOST` or `AOS_UI_GUEST_PUBLIC_HOST`; any other name, the
  sandbox's and each stable host included, gets 421. Setting either
  `PUBLIC_HOST` variable to a loopback name is harmless. Compose maps an empty
  value to `localhost`; run outside Compose, Caddy refuses to start with either
  variable set but empty.
- The MCP App sandbox has a site of its own, `:18082`, which belongs to neither
  lane. It matches the one sandbox address (by host and port from
  `AOS_UI_MCP_APP_SANDBOX_ORIGIN`) and routes every request for it — any path,
  `/api/v1` included — to the web server's operator listener, so the gateway
  never receives a sandbox request.
- When `AOS_UI_MCP_APP_STABLE_ORIGINS` is set, the sandbox site also matches
  exactly each stable host — a 32-hex-digit label directly below the
  wildcard's domain, on its port — and routes it the same way. Any other host
  there gets 421.
- `AOS_UI_CADDY_BIND` sets the bind address (default `127.0.0.1`; Compose sets
  `0.0.0.0` inside the container and publishes the port on loopback).
- The upstreams default to the Compose service names and are overridden by
  `deploy/compose.host.yaml` with `AOS_UI_GATEWAY_UPSTREAM`,
  `AOS_UI_GATEWAY_GUEST_UPSTREAM`, `AOS_UI_WEB_UPSTREAM`, and
  `AOS_UI_WEB_GUEST_UPSTREAM`.
- There is no admin API, no automatic HTTPS, and no access log, because a file
  address carries its pass in the query. External ingress owns TLS.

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
- **Ownership under Compose.** The harness overlays bind-mount the file, which
  keeps its host ownership, so it must be owned by `AOS_UI_HOST_UID` at mode
  `0600` or `0640`, or by root at `0644`, and never be group- or
  world-writable.
- **Listeners.** In Compose the operator listener (`listen`) is port `4100` and
  the guest listener (`guest.listen`) port `4101`, both behind Caddy; a
  wildcard host needs `exposure: private-container`. Under
  `deploy/compose.host.yaml` both listen on `127.0.0.1`. The operator listener
  has no application authentication.
- **Origins.** Each listener's `publicOrigin` must be the exact origin the
  browser uses: `http://127.0.0.1:3000` for the operator lane and
  `http://127.0.0.1:3001` for the guest lane under the default Compose ports,
  or the HTTPS name in front of them. A non-loopback origin must be `https:`.
  The `aos-invite-link` skill's `curl` creates invitations without an
  `Origin`, which the operator listener allows for that one route.
- **Operator-only.** A configuration with no `guest` block has no guest
  listener; see [Deployment](deployment.md#run-without-the-guest-lane) for the
  matching Compose change.

### Voice providers {#voice-providers}

A `voice` block routes transcription and read-aloud through an
OpenAI-compatible speech provider; without it only the runtime's native speech
is used. Its fields and `fallback`/`override` modes are in harness-gw's
configuration reference. Its `apiKeyFile` entries are files mounted into the
gateway container, never values in `.env` or the Compose environment, and are
unrelated to OpenCode's `AOS_UI_OPENAI_COMPATIBLE_API_KEY`; see
[Deployment](deployment.md#voice-provider-key-files) for the mount.

### MCP Apps fallback {#mcp-apps-fallback}

On Hermes and OpenCode the gateway reads an App's view through its own MCP
client from the server URL the runtime reports. A Hermes on the host registers
the `aos-ui` tools server as `http://127.0.0.1:4110/mcp`, which a gateway in a
Compose container cannot reach, so the gateway configuration overrides it:

```yaml
mcpApps:
  fallback:
    servers:
      aos-ui:
        url: http://tools-mcp:4110/mcp
```

harness-gw's Hermes example already sets this. Under
`deploy/compose.host.yaml` the loopback URL works and `tools-mcp` does not
resolve, so drop the override there. An override never adds a server the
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

### Web Push (optional)

For Compose deployments, `compose.push.yaml` passes push settings to the
gateway as container environment variables, so the private configuration file
needs no `push` block. Add `-f compose.push.yaml` after the runtime overlay and
set `HARNESS_GW_PUSH_STATE_DIR`, `HARNESS_GW_PUSH_VAPID_PRIVATE_KEY_FILE`, and
`HARNESS_GW_PUSH_VAPID_SUBJECT` (see
[Deployment](deployment.md#web-push-state-and-vapid-secret)). Omitting the
overlay leaves tab-only delivery active with no additional variables required.
