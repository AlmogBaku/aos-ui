# Deploy AOS

AOS runs as two programs, each with its own listeners and ports:

- the **aos-ui web server** (`server/cli.ts`, `bun run web:serve`), which
  serves the built app, the page policy, `/runtime-config.json`, the MCP App
  sandbox page, and `/healthz`; and
- the **harness-gw gateway**, a separate project, which owns the `/api/v1` API
  and the ACP WebSocket and attaches to one native runtime. See
  [harness-gw](https://github.com/AlmogBaku/harness-gw), its
  [configuration reference](https://github.com/AlmogBaku/harness-gw/blob/main/docs/configuration.md),
  and its [Tailscale guide](https://github.com/AlmogBaku/harness-gw/blob/main/docs/tailscale.md).

This repository also ships the [tools MCP server](#tools-mcp-server)
that every harness registers. Each program has a container image. This page
describes what each one listens on, what it needs, and how the two meet on one
browser origin. How you run them (a container runtime, a service manager, or
plain processes) is your choice: AOS ships no Compose file, service unit, or
reverse proxy.

## Build static assets

```bash
bun install
bun run build
```

The output is written to `dist/`, including `dist/build-id`. Serve it with
`bun run web:serve` (`server/cli.ts`). The aos-ui web server applies the MCP
App sandbox rule — routing by resolved file rather than by path, so every
spelling of the sandbox path is handled — which a static file server cannot
do. A static host is not a supported way to serve the UI. See
[Configuration](configuration.md#web-server) and
[MCP App sandbox origins](#mcp-app-sandbox-origins).

## The aos-ui web server

The `Dockerfile`'s `web` target builds the image: it runs
`bun run server/cli.ts` with the built app at `/app/dist` and exposes `4200`
and `4201`. Outside a container, `bun run web:serve` runs the same server
against `AOS_UI_STATIC_ROOT`.

| Listener        | Bind and port                                     | Default            | Runs                                     |
| --------------- | ------------------------------------------------- | ------------------ | ---------------------------------------- |
| Operator        | `AOS_UI_WEB_HOST`, `AOS_UI_WEB_PORT`              | `127.0.0.1:3000`   | always                                   |
| Guest           | `AOS_UI_GUEST_WEB_HOST`, `AOS_UI_GUEST_WEB_PORT`  | `127.0.0.1`, unset | only when `AOS_UI_GUEST_WEB_PORT` is set |
| MCP App sandbox | none of its own: the operator listener answers it | —                  | always                                   |

The operator listener answers the `AOS_UI_MCP_APP_SANDBOX_ORIGIN` host and
port, and each [stable host](#stable-origins-optional), with the sandbox page
and its relay script alone, and every other host with the operator app. Give
the sandbox its address by sending that host to the operator listener's port,
keeping `Host`; a second port mapped to the same listener works too.

A bind address is `127.0.0.1` or `::1`; a wildcard (`0.0.0.0` or `::`) is
accepted only with `AOS_UI_WEB_EXPOSURE=private-container`, for a private
container network. Every listener serves:

- `/runtime-config.json`, the public browser configuration, never cached: the
  file `AOS_UI_RUNTIME_CONFIG_FILE` names (default
  `/run/aos-ui/runtime-config.json`) on the operator listener, a generated one
  on the guest listener, each with the served `buildId`, `publicOrigins`, and
  `mcpAppSandboxOrigin` added; see
  [Configuration](configuration.md#public-runtime-configuration);
- `/healthz`, its liveness check:

```bash
curl --fail --silent http://127.0.0.1:3000/healthz
```

It answers `GET` and `HEAD` only, and nothing under `/api`. It refuses to start
without `AOS_UI_PUBLIC_ORIGIN` and `AOS_UI_MCP_APP_SANDBOX_ORIGIN`; see
[MCP App sandbox origins](#mcp-app-sandbox-origins). Fixture mode needs nothing
else: point `AOS_UI_RUNTIME_CONFIG_FILE` at a file holding
`{"mode":"fixture"}`. Every other deployment uses `{"mode":"aos"}` and a
gateway.

## Tools MCP server

The MCP server in `packages/tools-mcp` offers `render_chart`,
`render_map`, `render_stats`, and `present_artifact`. The `Dockerfile`'s
`tools-mcp` target builds its image, and `bun run tools-mcp:serve` runs it from
a checkout. It serves Streamable HTTP at `/mcp` and a liveness check at
`/health` on port `4110`. Its tools are MCP Apps whose views are built in. Its
one state is comment threads on Artifacts, a SQLite file in
[`AOS_UI_TOOLS_MCP_DATA_DIR`](configuration.md#tools-mcp-server): mount a
volume there (the image's `/data/comments` belongs to `bun`) and back it up.
Unset, the server offers no comments. Whoever can open a file's view reads and
writes its comments.

It has no authentication: keep it on loopback or a private network. A harness
on the same host registers `http://127.0.0.1:4110/mcp`. On Hermes and OpenCode
the gateway reads those views itself from the URL the harness registered; a
gateway that does not share the harness's loopback overrides that URL per
server under
[`mcpApps.fallback.servers.NAME.url`](configuration.md#mcp-apps-fallback).

For file reads, the artifact view calls `readServerResource` with the signed
URL, and the gateway relays that to the tools server, which reads the file
from the gateway's file route server to server. Two settings control this
path:

- **`AOS_UI_PUBLIC_ORIGIN`** — the same list the web server reads. The tools
  server accepts reads only for addresses whose origin is in this list.
- **`AOS_UI_TOOLS_MCP_UPSTREAMS`** — the gateway listener's direct port the
  server reads each page origin's addresses at, keeping the origin's `Host`.
  Format: `<page origin>=<base URL>`, comma-separated. Each origin must map to
  its own listener's direct port: the gateway's guest listener alone accepts a
  guest signed URL. Without it the server reads every address through the
  reverse proxy or tailnet in front, so a guest's file hairpins out and back,
  and a tailnet origin is unreachable from a host that is not on the tailnet.
  The server also learns the gateway's operator `ts.net` origin at these base
  URLs, so it needs no entry; a guest tailnet origin does:

  ```bash
  AOS_UI_TOOLS_MCP_UPSTREAMS=https://agents.example.com=http://127.0.0.1:4100,https://guests.example.com=http://127.0.0.1:4101,https://aos.tail1234.ts.net:10000=http://127.0.0.1:4101
  ```

With `AOS_UI_PUBLIC_ORIGIN` unset, the server refuses all file reads and logs
the reason on startup.

```bash
curl --fail --silent http://127.0.0.1:4110/health
```

Each runtime guide explains how to register the server with that harness. See
[Tools MCP server configuration](configuration.md#tools-mcp-server).

## The harness-gw gateway

The gateway is its own project, with its own image
(`ghcr.io/almogbaku/harness-gw`), CLI, and documentation. Its private YAML
configuration selects the one native runtime and defines its two listeners:
the operator listener (`listen`) and the optional guest listener
(`guest.listen`), which harness-gw's examples put on ports `4100` and `4101`.
Each listener's own port is its **direct port**. Start from the example for
your runtime in harness-gw's `examples/`; see
[Gateway configuration](configuration.md#gateway-configuration).

The gateway is API-only: it answers nothing outside `/api/v1`. Its liveness
endpoint is `/api/v1/healthz` (always HTTP 200; `degraded` in the body means
the native link is lost but the gateway is running) and its readiness endpoint
`/api/v1/readyz` (503 when the runtime is unavailable), both on the operator
listener's direct port:

```bash
curl --fail --silent http://127.0.0.1:4100/api/v1/healthz
curl --fail --silent http://127.0.0.1:4100/api/v1/readyz
```

> [!WARNING]
> The operator listener's direct port has no application authentication:
> anyone who can reach it has full operator access as the shared principal
> `operator`, and it never reads the Tailscale identity headers. Keep it on
> loopback or a trusted private network, with your own TLS and access control
> in front of any wider route. A guest JWT does not authorize access to it.

The per-Agent address `/api/v1/acp/agents/<agentId>` scopes a connection to
one Agent; it is not an access boundary and must never be exposed publicly.
Operator-only routes, such as invitation creation and push, answer 404 on the
guest listener.

Each gateway listener answers only its listed origins' hosts and loopback, and
accepts a WebSocket upgrade or state-changing request only with an `Origin` on
its `allowedOrigins` list, which defaults to its `publicOrigin`; see
[harness-gw `docs/protocol.md`](https://github.com/AlmogBaku/harness-gw/blob/main/docs/protocol.md#origins).
The web server has no Host-checking proxy in front of it: it serves only the
built app, `/runtime-config.json` and the sandbox page, and the gateway still
checks `Host` and `Origin` itself.

## One origin per listener

A browser in `aos` mode needs `/api/v1` and the app on one origin: for each
listener, operator and guest, `/api/v1/*` (HTTP and WebSocket) goes to the
gateway's listener and everything else to the web server's listener of the
same kind. The plain ports do not give that on their own. One origin per
listener comes from either:

- **the tailnet path**: the gateway's embedded Tailscale node exposes a
  listener whose `tailscale.<listener>.mode` is `serve` or `funnel`, joining
  both on `https://<hostname>.<tailnet>.ts.net` (the guest listener on
  `…:10000`); see [Tailscale](#tailscale); or
- **your own reverse proxy or tunnel** in front of the direct ports; see
  [Your own reverse proxy](#your-own-reverse-proxy).

Which listener a request reaches, never its path, decides whether it is a
guest's. The [example topology](#example-topology) uses both paths.

## Tailscale

The gateway can run an embedded Tailscale node and give a listener a tailnet
path beside its direct path. It is configured entirely in the gateway: the
configuration's `tailscale` block names the node's `hostname`, its `stateDir`
and `authKeyFile`, the `operatorCapability`, and each listener's `mode`
(`off`, `serve`, or `funnel`) and `web` upstream, which is the web server's
listener of the same kind, such as `http://127.0.0.1:3000` for the operator.
Make the state directory and the auth-key file available to the gateway
however you run it; the directory must survive restarts, or the node signs in
again as a new machine. See harness-gw's
[configuration](https://github.com/AlmogBaku/harness-gw/blob/main/docs/configuration.md#tailscale)
for the fields and its
[Tailscale guide](https://github.com/AlmogBaku/harness-gw/blob/main/docs/tailscale.md)
for the tag, the operator app-capability grant, HTTPS certificates, and the
`funnel` attribute.

### Approve the gateway's Tailscale node

A node with no auth key, or whose key was refused or expired, waits until
someone approves (signs in) it once. Either:

- run `harness-gw tailscale login` on the gateway's host (in its container,
  `docker exec <gateway container> harness-gw tailscale login`). It prints the
  sign-in link, waits until the node is on the tailnet, and prints its
  address, such as `https://aos.tail1234.ts.net`;
  `harness-gw tailscale status` prints the state once; or
- open the workspace on the direct path: while the node waits, an operator
  sees **Add this workspace to your tailnet** with **Sign in to
  Tailscale**, which opens the sign-in link. Guests never see it.

Whoever signs the node in chooses the tailnet it joins. The direct path works
whatever the node's state. See harness-gw's
[Approve the node](https://github.com/AlmogBaku/harness-gw/blob/main/docs/tailscale.md#approve-the-node)
for the states and who may approve.

On the operator tailnet path, Serve vouches for the login: a login with the
operator app capability, such as `dana@example.com`, is the principal
`operator:dana@example.com`; a login without it gets 403 (authorization); a
request with no login, which includes every Funnel request, gets 401
(authentication). The node serves the operator listener on `443`, the guest
listener on `10000`, and the MCP App sandbox on `8443`, whose upstream is the
operator `web`. You do not list the operator's `ts.net` origin: with
`AOS_UI_GATEWAY_TARGET` naming the gateway's operator direct port, the web
server learns it from the gateway every 30 s, and the tools MCP server from
its upstreams, so renaming the node needs no edit; see
[Configuration](configuration.md#origins-with-a-tailnet-path). A guest
listener on the tailnet (`…:10000`) is still listed by hand.

The operator tailnet endpoint trusts the identity headers because it listens
on loopback inside the gateway's own network namespace. Where the gateway
shares the host's network, every local process can reach it and claim any
login, just as every local process already reaches the direct port as the
shared `operator`; run no untrusted local processes there.

## Example topology

AOS does not ship this; it is one example of putting the two paths together,
for a deployment with operators on the tailnet, operators off it, and public
guests. The web server's operator listener is on `127.0.0.1:3000` and its
guest listener on `127.0.0.1:3001`; the gateway's operator listener is on
`127.0.0.1:4100` and its guest listener on `127.0.0.1:4101`.

- **Operator listener, `serve`.** Operators on the tailnet open
  `https://aos.tail1234.ts.net`, each as their own `operator:<login>`.
- **Operator listener, through your own reverse proxy.** Operators off the
  tailnet open `https://agents.example.com`, a reverse proxy you run with its
  own TLS and access control, which sends `/api/v1` to the gateway's operator
  direct port (`127.0.0.1:4100`) and `/` to the web server's operator listener
  (`127.0.0.1:3000`). Every request there is the shared `operator`.
- **Guest listener, `off` on the tailnet, behind a tunnel.** The tunnel's
  `https://guests.example.com` sends `/api/v1` to the gateway's guest direct
  port (`127.0.0.1:4101`) and `/` to the web server's guest listener
  (`127.0.0.1:3001`).
- **The one sandbox origin is the tunnel's sandbox host**,
  `https://mcp-apps.example.com`, sent to the web server's operator listener
  (`127.0.0.1:3000`) with its `Host` kept, so it answers with the sandbox page
  alone. Every path that loads pages reaches it, so it is the one sandbox
  origin; tailnet clients reach it over the normal network.

The matching settings:

```bash
AOS_UI_GUEST_WEB_PORT=3001
AOS_UI_GATEWAY_TARGET=http://127.0.0.1:4100
AOS_UI_PUBLIC_ORIGIN=https://agents.example.com,https://guests.example.com
AOS_UI_MCP_APP_SANDBOX_ORIGIN=https://mcp-apps.example.com
AOS_UI_TOOLS_MCP_UPSTREAMS=https://agents.example.com=http://127.0.0.1:4100,https://guests.example.com=http://127.0.0.1:4101
```

The web server's operator listener and the tools MCP server add
`https://aos.tail1234.ts.net` themselves, read from the gateway, while the
node runs.

and, in the gateway configuration, `publicOrigin: https://agents.example.com`
for the operator listener (the gateway adds `https://aos.tail1234.ts.net`
itself while the node runs), `guest.publicOrigin: https://guests.example.com`,
`tailscale.operator.mode: serve` with `web: http://127.0.0.1:3000`, and
`tailscale.guest.mode: off`. Never list the sandbox origin in the gateway's
origins.

## MCP App sandbox origins

The MCP Apps spec requires a view's sandbox to have an origin different from
every page that hosts it. AOS UI gives the whole deployment one sandbox origin:
a static page the aos-ui web server serves from an address of its own, under
each view's own Content Security Policy, which only the listeners' own pages
may frame. Any separate name, or a page's name on another port, differs from
the page origins. Both listeners' views load from it.

Two settings hold the addresses. The web server refuses to start without
them, naming each one it rejects:

| Setting                         | Form                          | Description                                                                                                                                                                                    |
| ------------------------------- | ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AOS_UI_PUBLIC_ORIGIN`          | Comma-separated exact origins | Every origin people open AOS UI at, operator and guest alike                                                                                                                                   |
| `AOS_UI_MCP_APP_SANDBOX_ORIGIN` | Single exact origin           | The one address every listener's views load from; its host and port differ from every origin in `AOS_UI_PUBLIC_ORIGIN`, it is `https:` when any of them is, and loopback exactly when they are |

Each value is an [exact origin](configuration.md#exact-origins):
`https://agents.example.com` is exact; `https://agents.example.com/` is not.
List the guest listener's origins in `AOS_UI_PUBLIC_ORIGIN` beside the
operator's, such as `https://agents.example.com,https://guests.example.com`.
On loopback, a web server on its default port uses
`AOS_UI_PUBLIC_ORIGIN=http://localhost:3000,http://127.0.0.1:3000` and
`AOS_UI_MCP_APP_SANDBOX_ORIGIN=http://sandbox.localhost:3000`.

### Choosing a sandbox address

The one sandbox origin must be reachable from every path that loads pages.
`https://<hostname>.<tailnet>.ts.net:8443`, which the gateway's node serves
whenever a listener is on the tailnet, fits only when every such path is a
tailnet path. Otherwise use the sandbox host your reverse proxy or tunnel
gives, such as `https://mcp-apps.example.com`; tailnet clients reach it over
the normal network. The browser always uses the one sandbox origin the runtime
configuration reports.

Any address whose origin differs from every page's meets the spec: another
name, such as `https://mcp-apps.example.com` or
`https://sandbox.agents.example.com`, or a page's name on another port, such
as `https://agents.example.com:8443`. With
[stable origins](#stable-origins-optional), the sandbox may sit at their
wildcard's domain itself: `https://mcp-apps.example.com` beside
`https://*.mcp-apps.example.com`. How much of the page's site it shares
follows from the choice:

- **A name on another registrable domain** is a different site from
  `https://agents.example.com`: its cookies and `SameSite` context are its own.
  This isolation is optional.
- **A sibling name** (`https://sandbox.agents.example.com`) is the same site as
  the page. Views there can set `Domain=agents.example.com` cookies, and their
  requests to the page's origin carry its `SameSite` cookies, `SameSite=Strict`
  included. Chromium may also run same-site pages in one renderer process.
- **A port on the page's name** (`https://agents.example.com:8443`) is the
  same site too, and since cookies ignore ports, it shares the page's whole
  cookie jar: views there can read the page's cookies that are not `HttpOnly`
  and set host-only cookies the page then receives.

AOS itself sets only a locale preference cookie; App servers may set their
own.

For loopback development, the sandbox must be a `*.localhost` name such as
`http://sandbox.localhost:3000`, never `localhost` or a loopback address on
another port, which the gateway still answers. Vite accepts `*.localhost` names
without extra configuration. The sandbox must be loopback exactly when the
page origins are: a sandbox at `http://sandbox.localhost:3000` with a page at
`https://agents.example.com` stops the web server with an error naming the
mismatched setting.

### One sandbox for both listeners

The sandbox belongs to neither listener. Requests for the
`AOS_UI_MCP_APP_SANDBOX_ORIGIN` host and port, and each stable host, reach the
web server's operator listener, which answers them with the sandbox page and
its relay script alone. Every web server listener answers the sandbox address
with the sandbox page whose `frame-ancestors` names every origin in
`AOS_UI_PUBLIC_ORIGIN`. Both surfaces' `/runtime-config.json` carry the same
`publicOrigins` and `mcpAppSandboxOrigin`, and both pages' `frame-src` name the
sandbox.

The operator web listener serves only the built app and the public
`/runtime-config.json` beside the sandbox; it never reaches the gateway. A
public route to the sandbox therefore exposes the static app but no operator
data.

Sharing one origin across listeners shares two things. One is what the origin
stores, its web storage and cookies, which a browser keeps per profile: an
operator and a guest on their own devices never meet there, and views on
different pages cannot script each other. The other is the sandbox page's
header, whose `frame-ancestors` lists every origin in `AOS_UI_PUBLIC_ORIGIN` to
whoever requests the page: keep the operator's origins to names you are fine
publishing.

With public guests, the sandbox address must be publicly reachable too, since
guests' browsers load it. Route that public address, by its host, to the web
server's operator listener alone, so the gateway's operator port stays
private. The operator's own views then load the sandbox over that public route
as well, and stop showing while it is down. The sandbox address serves only
the sandbox page and its relay script; every other path on it, `/api/v1`
included, is 404.

### Stable origins (optional) {#stable-origins-optional}

`AOS_UI_MCP_APP_STABLE_ORIGINS` is off by default. Installing AOS UI needs
nothing new; skip this section unless you specifically want Apps to run on
their own origins.

Set it to a wildcard origin, here right below the sandbox's own name:

```
AOS_UI_MCP_APP_SANDBOX_ORIGIN=https://mcp-apps.example.com
AOS_UI_MCP_APP_STABLE_ORIGINS=https://*.mcp-apps.example.com
```

The web server refuses to start when the value is not a valid
`<scheme>://*.<domain>[:port]` wildcard origin; when any page's host is at or
below `<domain>`; when the sandbox's host is below it (it may be `<domain>`
itself); when the wildcard is `http:` under an `https:` page; or when loopback
status does not match the page origins. On loopback, the wildcard names the
sandbox's port, such as `http://*.mcp-apps.localhost:3000`.

A view that asks for a stable domain gets its sandbox page from
`https://<32hexkey>.mcp-apps.example.com`, with the wildcard's scheme and port,
when the domain the gateway forwarded is exactly one 32-hex-digit key label
below the wildcard's domain. Any other host at or below that domain, but for
the sandbox address itself — a label that is 31 or 33 hex digits, a label that
is not hex, an extra label, or the wrong port — is foreign and gets **404**
from the web server. The gateway never sees a stable host.

Stable hosts follow the same same-site and cookie rules as the sandbox address;
see [Choosing a sandbox address](#choosing-a-sandbox-address) for the trade-offs
of a name on another registrable domain versus a name under the page's site.
With the sandbox at `<domain>` itself, it and every stable host share that
domain's cookies.

With public guests, the stable host addresses must be publicly reachable
too, for the same reason the sandbox address must: guests' browsers load them
directly. Behind Cloudflare's tunnel on its free plan, the sandbox name can use
the tunnel but the stable hosts cannot: they need a direct inbound route to a
server holding their certificate (see below), unless you buy Cloudflare's
Advanced Certificate Manager. The tailnet path serves no stable hosts.

**DNS and certificate.** Every `<32hexkey>.mcp-apps.example.com` host needs DNS
and a TLS certificate. A wildcard DNS record (`*` CNAME or A) covers all keys;
for the certificate, see [DNS and certificate](#dns-and-certificate).

**Routing.** Your reverse proxy sends each stable host, like the sandbox
address, to the web server's operator listener, keeping `Host`; that listener
recognizes it from `AOS_UI_MCP_APP_STABLE_ORIGINS`. Verify:

```bash
# A stable host reaches the web server, not the gateway:
curl -I https://<32hexkey>.mcp-apps.example.com/api/v1/healthz   # expect 404 from the web server
curl -I https://<32hexkey>.mcp-apps.example.com/mcp-app-sandbox.html  # expect 200

# The domain itself is the shared sandbox:
curl -I https://mcp-apps.example.com/mcp-app-sandbox.html  # expect 200

# A near-miss (wrong label length) serves nothing:
curl -I https://<31digits>.mcp-apps.example.com/mcp-app-sandbox.html  # expect 404
```

**Proxy rules.** Send only exact stable hosts — a 32-hex-digit label directly
below the wildcard's domain, on the wildcard's port — to the web server's
operator listener, the same way the sandbox address is routed. The gateway
must never receive a stable host request; do not let a wildcard DNS catch-all
route other names to the gateway.

**Tools server.** The tools server declares a stable domain for the artifact
view when both `AOS_UI_MCP_APP_STABLE_ORIGINS` and `AOS_UI_TOOLS_MCP_URL` are
set. `AOS_UI_TOOLS_MCP_URL` must equal exactly the URL the gateway dials the
tools server at, including any `mcpApps.fallback` override, so the key the
tools server computes matches the one the gateway checks. See
[Tools MCP server configuration](configuration.md#tools-mcp-server) for the
full rules.

**Lockstep deploy.** The gateway (0.15.0) and this aos-ui build deploy
together. The artifact view reads its file through the gateway, which forwards
that read only from 0.14.0: against an older gateway the card shows "Preview
isn't available here." A view's model-context update reaches the runtime only
from 0.15.0; an older gateway answers it with an error the view receives. An
aos-ui older than the 0.13.0 SDK, in turn, refuses a view carrying `domain`.
Deploy and roll back the gateway and aos-ui together.

### DNS and certificate

The sandbox address is a real hostname, not a path alias, and needs its own DNS
record and TLS certificate. Add the sandbox name to the SANs of the page's
certificate, or obtain a separate certificate for it. Your reverse proxy must
serve the sandbox name alongside the page names. On the tailnet path, Tailscale
issues the `ts.net` certificate for `:8443` itself.

With [stable origins](#stable-origins-optional) below the sandbox's own name, a
certificate must cover both `mcp-apps.example.com` and
`*.mcp-apps.example.com`, because a wildcard does not cover its own apex.
Whatever terminates TLS issues it, for example a reverse proxy with an ACME DNS
challenge, which is free. Behind Cloudflare's proxy or tunnel, Cloudflare's
free edge certificate covers `mcp-apps.example.com` but not
`*.mcp-apps.example.com`, so the stable hosts need DNS-only records pointing at
a server that terminates TLS with its own certificate, or Cloudflare's paid
Advanced Certificate Manager.

### Places that must agree

Each page origin must be consistent in two places:

1. **Web server's `AOS_UI_PUBLIC_ORIGIN`** — the full origin list the web server validates and writes into `/runtime-config.json`.
2. **Gateway's `allowedOrigins`** (or `publicOrigin`) — the origins its listener accepts WebSocket upgrades from. A listener on the tailnet adds its own `ts.net` origin itself.

The guest listener's origins agree the same way, in the same
`AOS_UI_PUBLIC_ORIGIN` list and the gateway's guest listener. The sandbox
address is one value, `AOS_UI_MCP_APP_SANDBOX_ORIGIN`, which the web server
serves the sandbox page for; it is in neither of the gateway's lists.

### Your own reverse proxy

AOS ships none; any reverse proxy or tunnel works when it follows these rules:

- **Join one listener per origin.** For each page origin, send `/api/v1/*`,
  WebSocket upgrades on `/api/v1/acp` included, to that listener's gateway
  direct port, and everything else to the web server's listener of the same
  kind: in the [example topology](#example-topology), operator `4100` and
  `3000`, guest `4101` and `3001`. Never send a guest origin to an operator
  port.
- **Keep the `Host` and `Origin` headers.** The web server picks the sandbox
  page by the request's host and port, and the gateway checks both.
- **Route everything for the sandbox address, and every stable host, to the
  web server's operator listener.** With public guests, that route must be
  public. No path on the sandbox address goes to the gateway.
- **Keep the operator ports as private as the operator listener.** A public
  route for the sandbox or the guests never reaches the gateway's operator
  port, and the operator direct path needs your own TLS and access control in
  front of it.
- **Never add the sandbox origin to the gateway's `allowedOrigins`.**

For a **port-form sandbox** (`https://agents.example.com:8443` beside
`https://agents.example.com`), add a TLS listener on port 8443 that forwards
requests whose `Host` is `agents.example.com:8443`, keeping that header, to the
web server's operator listener, and nowhere else.

The gateway answers 421 to any request whose `Host` header names a host and
port it does not serve and that is not exactly `localhost`, `127.0.0.1`, or
`[::1]`. A proxy that accidentally sends sandbox requests to the gateway will
see 421. Non-browser callers that reach the gateway by shell tool, such as
`aos-invite-link` via `AOS_GATEWAY_URL`, must name a host in the gateway's
allowed origins list, or exactly `localhost`, `127.0.0.1`, or `[::1]`; never
set `AOS_GATEWAY_URL` to a sandbox origin.

### Verify after deployment

```bash
# Sandbox address returns 404 for /api/v1 — it never reaches the gateway:
curl -I https://mcp-apps.example.com/api/v1/healthz

# A page origin returns 404 for the sandbox page under every spelling:
curl -I https://agents.example.com/mcp-app-sandbox.html
curl -I "https://agents.example.com//mcp-app-sandbox.html"

# Sandbox address serves the page (200) with every page origin in frame-ancestors:
curl -I https://mcp-apps.example.com/mcp-app-sandbox.html
# Content-Security-Policy: … frame-ancestors https://agents.example.com https://guests.example.com; …

# Gateway answers 421 for a host it does not serve:
curl -I -H "Host: mcp-apps.example.com" http://127.0.0.1:4100/api/v1/healthz
```

### Guest listener

The guest listener runs on both programs: the web server's when
`AOS_UI_GUEST_WEB_PORT` is set, and the gateway's when its configuration has a
`guest` block. List the origins guests open AOS UI at in
`AOS_UI_PUBLIC_ORIGIN`, beside the operator's. The guest listener's views load
from the same sandbox, so its origins fall under the sandbox's rules too, and
they must sit on the same side of loopback as the operator's. A loopback
operator origin beside a public guest origin is therefore unsupported with one
shared sandbox.

Apply the same DNS, certificate, and reverse-proxy rules to the guest name,
and give guests' browsers a route to the sandbox address: guests behind a
tunnel need the sandbox name in that tunnel too, sent to the web server's
operator listener rather than a guest port.

## Runtimes

Hermes is AOS's primary and first-supported harness. Start with it unless you
specifically operate another runtime. Each runtime stays independently
operated; the gateway attaches to it, and the web server needs nothing
runtime-specific beyond `{"mode":"aos"}` in its runtime configuration.

- **Hermes.** Start the gateway configuration from harness-gw's
  [`examples/config.hermes.example.yaml`](https://github.com/AlmogBaku/harness-gw/blob/main/examples/config.hermes.example.yaml)
  and customize its listener origins and the Hermes address, which is the
  Hermes gateway's Webapp listener (`hermes gateway run`); harness-gw refuses a
  standalone dashboard. Hermes uses one server token file for both operator
  and guest requests; guest invitations have a separate signing-key file.
  Read [Run with Hermes](runtimes/hermes.md) for sign-in, each profile's
  settings, and tools registration.
- **OpenClaw.** Start from
  [`examples/config.openclaw.example.yaml`](https://github.com/AlmogBaku/harness-gw/blob/main/examples/config.openclaw.example.yaml)
  and point it at an OpenClaw Gateway the gateway can reach. Device identity
  and token files remain private to the gateway. See
  [OpenClaw](runtimes/openclaw.md).
- **OpenCode.** OpenCode is not a browser runtime; the gateway attaches to its
  server with the password file from
  [`examples/config.opencode.example.yaml`](https://github.com/AlmogBaku/harness-gw/blob/main/examples/config.opencode.example.yaml).
  The maintainer's deploy skill builds an OpenCode image that registers the
  tools server; it is not a product image. Read [OpenCode server adapter status](runtimes/opencode.md) before
  using it.

Secret files must be owner-only and contain no public runtime configuration.
The gateway's configuration file must be owned by the user the gateway runs as
or by root, and never group- or world-writable; a file left at mode `0664` by
`umask 002` fails startup with an error naming the failed check.

## Run without the guest listener

For an operator-only deployment:

1. Remove the `guest` block from the gateway configuration.
2. Leave `AOS_UI_GUEST_WEB_PORT` unset (or empty), so the web server runs no
   guest listener, and list only the operator's origins in
   `AOS_UI_PUBLIC_ORIGIN`.
3. Route no ingress to a guest port.

A guest page whose gateway has no guest listener would load while its
`/api/v1` answers nothing, so turn both sides off together.

## Push state and keys

Push is optional and configured in the gateway: its `push` block, or the
matching `HARNESS_GW_*` overrides, names the state directory, the VAPID private
key file and contact for Web Push, and optionally the APNs key for the native
app. See harness-gw's
[push configuration](https://github.com/AlmogBaku/harness-gw/blob/main/docs/configuration.md#push)
for the fields, the key's form, and what Apple can read. Without it, tab-only
delivery stays active. The state directory must exist before the first start,
be writable by the gateway user, and survive restarts; the gateway refuses to
start if it is missing or unwritable.

**VAPID secret.** Generate a key pair once and keep only the private key:

```bash
bunx web-push generate-vapid-keys
# copy only the private key (43-character base64url) into the key file
chmod 0600 /absolute/private/path/vapid-private-key
```

**HTTPS and outbound access.** Web Push requires an HTTPS origin (or
`localhost`). Plain-HTTP deployments keep tab-only delivery; the notification
settings UI reflects this. The gateway must also be able to reach the browser
vendors' push services outbound (Firebase FCM, Apple APNs, Mozilla Autopush,
and equivalents); block that egress only if you intend to disable push.

**Security posture.** The operator listener is unauthenticated by design on a
trusted private network. Push adds device registration routes and the
gateway's first outbound requests to caller-supplied endpoints. Mitigations:
mutating routes require a listed origin; endpoints are validated (HTTPS,
default port, no credentials or query string) and every resolved address must
be publicly routable — private, loopback, link-local, and carrier-grade-NAT
ranges such as a tailnet's 100.64/10 block are refused before any outbound
request; payloads are end-to-end encrypted and carry the Agent name, Session
title, and a masked preview of the request text; the push service sees a stable
per-Session pseudonym as the topic (a keyed hash), plus TTL and urgency; content
goes only to devices refreshed within 30 days, and devices idle for 90 days
are removed; request text is credential-masked for every runtime; input
notifications stay in the OS Notification Center until dismissed. Accepted
residual: anyone who can reach the listener may register, delete, or fill the 32
device slots; anyone who can reach the operator listener can mute or hide an
editable Agent, silencing its pushes on every device (the guest listener
cannot: its Agent update is not a method it offers); masking is pattern-based, so a
credential with no telling name, header, URL position, or known provider shape
reaches the preview as written; an invited guest whose prompts cause the Agent to ask questions can
raise one input notification per invited Session per coalescing window, and its
text can be shaped by the guest (plain text only; it opens only AOS); a small
DNS check-to-connect window remains.

## Voice provider key files

Voice provider key files are optional. When the gateway configuration includes
a `voice` block with `apiKeyFile` entries, make those files available to the
gateway at the paths the entries name, however you run it. The files must be
owner-only and follow the same rules as `runtime.tokenFile`. The key value
itself never goes in an environment variable or the gateway configuration
file, unlike OpenCode's env-borne `AOS_UI_OPENAI_COMPATIBLE_API_KEY`, which is
a different credential. See [Voice providers](configuration.md#voice-providers).

## Change public configuration

The web server reads the file `AOS_UI_RUNTIME_CONFIG_FILE` names and serves it
at `/runtime-config.json`. Modify or replace that file, then restart the web
server; the built app does not need to be rebuilt. Open tabs pick up a new
build on their next reconnect or focus, when the served `buildId` changes.

See the [configuration reference](configuration.md) for accepted fields and
secret boundaries.

## Network exposure

Both programs bind loopback by default. Keep each listener as private as its
role:

- the web server's operator listener and the gateway's operator direct port
  stay on loopback or a trusted private network;
- the guest listeners, the web server's and the gateway's, may receive only
  the guest host through your reverse proxy or tunnel;
- the sandbox address and stable hosts reach only the web server's operator
  listener, by their hosts;
- the tools MCP server stays on loopback or a private network.

Open a wider bind only when another host, such as your own reverse proxy, must
connect, and configure the corresponding exact browser origin in the gateway.
A browser-facing origin off loopback needs TLS in front, because the gateway
rejects non-loopback `http:` origins. The tailnet path needs no wider bind: the
gateway's embedded node reaches the listeners from inside.

> [!WARNING]
> The operator listener's direct path has no application login. Treat a wider
> operator bind as a trusted-private-network deployment and place appropriate
> authentication and TLS controls in front of it.

The selected native runtime must listen on an address the gateway can reach.
A Hermes or OpenClaw listener bound only to host loopback is reachable only
from a gateway that shares the host's network, and Hermes checks the `Host`
header it is reached by.

## Service management and public routes

Keep public runtime JSON separate from service configuration. A process managed
by a service manager receives only what that manager gives it: editing a
`.env` file does not update a running service. Store native tokens and invite
signing keys in an operator-managed secret facility, such as systemd encrypted
credentials or container secrets, never in `/runtime-config.json`, `VITE_*`, or
a shell startup file.

A public reverse proxy or tunnel may expose only the guest listener for
invited chat, and the sandbox for its views. Tunnel ingress for the guest name
sends `/api/v1` to the gateway's guest direct port and everything else to the
web server's guest listener, and the sandbox name to the web server's operator
listener, and nothing else; it must not expose the gateway's operator port, a
native runtime's own endpoints, `/auth`, or a container runtime's socket. It
must pass WebSocket upgrades on `/api/v1/acp`. Then verify the guest root, that
an unauthenticated `GET /api/v1/runtime` on the guest host returns `401`, that
operator-only routes such as `POST /api/v1/guest-invitations` return `404`
there, and that `/auth/` cannot reach the native runtime. The guest origin
remains a separate host and listener; it never reaches the operator listener.

## Persistence

Provider persistence remains native:

- Hermes keeps all state in the operator-managed Hermes installation.
- OpenClaw keeps state in its independently operated Gateway and backing services.
- OpenCode keeps all state in its own worktree and native data directories.
- The web server and the tools MCP server hold no state. The gateway holds no
  conversation database; with push enabled, it keeps devices in its push
  state directory, and with Tailscale, the node's state in its own.

Native live acceptance has not been run for the OpenClaw or OpenCode attachment
paths.
