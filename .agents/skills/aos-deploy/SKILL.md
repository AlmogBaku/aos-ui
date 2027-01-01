---
name: aos-deploy
description: Deploy an AOS operator UI or invited guest chat after an operator explicitly asks to install, expose, change, or verify production services.
---

# Deploy AOS

Use this only when explicitly invoked. It is the maintainer's own deployment
tooling, not part of the AOS product: AOS ships the aos-ui web server and the
harness-gw gateway, and how they are run is the operator's business. This
skill runs them with the Docker Compose files and systemd unit in `compose/`,
described in [references/compose.md](references/compose.md). It is an
operator-assistance skill, not an automatic installer. Keep the regular AOS UI private; expose a guest
surface only when the operator has chosen its domain, proxy, and TLS boundary.

## Inspect before planning

Read `README.md`, `docs/deployment.md`, `docs/invite-chat.md`, the
selected runtime guide, and [references/compose.md](references/compose.md). Check whether an untracked host runbook exists before
planning any service or configuration changes. Inspect the existing services,
listeners, gateway configuration, runtime health, and Git state without changing
them. Do not stop or replace an existing service until its owner and replacement
are clear.

Collect only unresolved choices: runtime, private operator address, optional
guest hostname, reverse proxy/TLS provider, paths for build and configuration,
service account, and whether the native runtime may intentionally mint guest
invitations through the operator listener. The configured
`guest.publicOrigin` is the canonical guest URL; changing it invalidates
existing invite links.

## Plan and confirm mutations

Present the exact files, services, ports, external DNS/Tunnel changes, and
secrets that would change. State that AOS ships no reverse proxy: this
skill's Compose files publish each listener's direct ports on loopback, the operator listener's
web app (`3000`) and gateway (`4100`), which stay private, and the guest
listener's web app (`3001`) and gateway (`4101`), which may receive only the
guest host. A fifth loopback port (`3002`) is the MCP App sandbox, which
belongs to neither listener and receives only the sandbox address and the
stable hosts. Each side has its own bind variable (`AOS_UI_BIND_ADDRESS`,
`AOS_UI_GUEST_BIND_ADDRESS`, `AOS_UI_SANDBOX_BIND_ADDRESS`). One browser
origin per listener comes from the tailnet path (`compose.tailscale.yaml` and
the gateway's `tailscale` block) or the operator's own reverse proxy; present
the choice, and `docs/deployment.md#example-topology` as one example. Require
a direct confirmation immediately before writes, service reloads/restarts, DNS
changes, tunnel creation, or stopping duplicate processes. Treat each later material change as a new confirmation point.

Use the provider-neutral template under `compose/systemd/` and the harness-gw
gateway configuration summarized in `docs/configuration.md` (start from
harness-gw's `examples/config.<runtime>.example.yaml`); adapt them to the
selected host. The private gateway configuration is a YAML file. It must be
owned by the gateway user (`AOS_UI_HOST_UID`) or root and must not be group- or
world-writable; a file left at mode `0664` by `umask 002` fails startup. Its
`publicOrigin` (or `allowedOrigins`) for each listener must be the exact origin
the browser uses; a listener on the tailnet adds its own `ts.net` origin. Point `HARNESS_GW_CONFIG_FILE` at the absolute host path in
`/etc/aos-ui/aos-ui.env`, beside the harness overlay's secret-file variables
(`HARNESS_GW_HERMES_TOKEN_FILE`, `HARNESS_GW_GUEST_INVITE_SIGNING_KEY_FILE`, or
the OpenClaw and OpenCode equivalents), and, with `compose.tailscale.yaml`,
`HARNESS_GW_TAILSCALE_STATE_DIR` and `HARNESS_GW_TAILSCALE_AUTH_KEY_FILE`.

**Before configuring addresses, ask for:**

1. Every exact origin the browser will open AOS UI at, operator and guest alike, comma-separated, for the one `AOS_UI_PUBLIC_ORIGIN` list. A harness overlay turns the guest listener on, so list the guest listener's origins too unless `compose.operator-only.yaml` is added; do not list the operator's tailnet origin (`https://<hostname>.<tailnet>.ts.net`, such as `https://aos.tail1234.ts.net`): the harness overlays set `AOS_UI_GATEWAY_TARGET` to the gateway's operator direct port, and the web server and tools MCP server learn it from the gateway every 30 s, so a renamed node needs no edit; a guest listener on the tailnet still lists `…:10000`. Listing it anyway still works. Every origin in the list must sit on the same side of loopback: a loopback operator origin beside a public guest origin is unsupported with one shared sandbox.
2. One MCP App sandbox address for the whole deployment, for `AOS_UI_MCP_APP_SANDBOX_ORIGIN`. It must be reachable from every path that loads pages: `https://<hostname>.<tailnet>.ts.net:8443` only when every such path is a tailnet path, otherwise the sandbox host the reverse proxy or tunnel gives. The MCP Apps spec only requires its origin to differ from every page's, so any separate name (`https://sandbox.agents.example.com`, `https://mcp-apps.example.com`) or a page's name on another port (`https://agents.example.com:8443`) works; with stable origins, it may be their wildcard's domain itself (`https://mcp-apps.example.com` beside `https://*.mcp-apps.example.com`). State the trade-off without steering: a registrable domain of its own is a different site, optional extra isolation; a sibling name or a port is the same site as the page and its views' requests to the page's origin carry its `SameSite=Strict` cookies; the port form also shares the page's whole cookie jar, since cookies ignore ports, so its views can read the page's cookies that are not `HttpOnly` and set host-only cookies the page receives. With public guests, the sandbox address must be publicly reachable too; it serves only the sandbox page and its script, and the operator's own views then load it over that public route and stop showing while it is down. Its page's header lists every page origin to whoever requests it, so the operator's origins must be names the operator is fine publishing. Whatever terminates TLS issues its certificate; see `docs/deployment.md#dns-and-certificate`.

Set both in `/etc/aos-ui/aos-ui.env` (or `compose/.env` for a Compose-only deployment). Both listeners share the one sandbox. The web server refuses to start if either is missing or not an exact origin, or if the sandbox shares a host and port with an origin in `AOS_UI_PUBLIC_ORIGIN`, is loopback while one of them is not or the reverse, is `http:` under an `https:` one, or is loopback but not a `*.localhost` name.

**Reverse proxy rules for the sandbox address:**

- Route every request for the sandbox address, and every stable host, to the sandbox port, never to the gateway: `AOS_UI_SANDBOX_PUBLISHED_PORT` (default `3002`), or `127.0.0.1:4200` under `compose.host.yaml`; it reaches the web server's operator listener, which answers those hosts alone with the sandbox page. With public guests, that route must be public: guests behind a tunnel need the sandbox name in that tunnel too, sent to the sandbox port, and a port-form sandbox forwards there too.
- Keep the operator ports as private as the operator listener: a public sandbox or guest route never reaches them.
- Keep the original `Host` header, and let a listener in front for the sandbox pass only requests whose `Host` equals the sandbox's host and port.
- Never add the sandbox origin to the gateway's `allowedOrigins`.

`AOS_GATEWAY_URL` must name a host the gateway's listener allows, or exactly `localhost`, `127.0.0.1`, or `[::1]`; any other host gets 421. Never set it to a sandbox origin.

**After setting addresses, check:**

```bash
# Sandbox address must not reach the gateway:
curl -I https://<sandbox-address>/api/v1/healthz    # expect 404

# A page address must refuse the sandbox page under every spelling:
curl -I https://<page-address>/mcp-app-sandbox.html   # expect 404
curl -I "https://<page-address>//mcp-app-sandbox.html" # expect 404

# Sandbox address must serve the page with correct frame-ancestors:
curl -I https://<sandbox-address>/mcp-app-sandbox.html
# Content-Security-Policy header must include: frame-ancestors with every origin in AOS_UI_PUBLIC_ORIGIN

# The gateway's direct port answers 421 for a host it does not serve:
curl -I -H "Host: <sandbox-address-host>" http://127.0.0.1:4100/api/v1/healthz
```

The gateway's `invite` command requires `--config` or
`HARNESS_GW_CONFIG_FILE`; it never discovers a default path. On a host whose
exit-node routes capture the Docker bridges, or whose Hermes listens on host
loopback, fill the unit's `@AOS_HOST_NETWORK@` slot with
`-f <compose dir>/compose.host.yaml` (plus `compose.host.opencode.yaml` for
OpenCode; see [Host networking](references/compose.md#host-networking)). For push
deployments, also set `HARNESS_GW_PUSH_VAPID_SUBJECT` (a `mailto:` or
`https:` contact URL) in the env file; `compose/setup-push.sh`
appends the three push variables plus `AOS_UI_HOST_UID` and `AOS_UI_HOST_GID`,
each only when missing, when run with `--subject`. After the script succeeds,
add `-f compose.push.yaml` after the runtime overlay in `ExecStart`,
`ExecReload`, and `ExecStop`, then run
`systemctl daemon-reload && systemctl reload aos-ui`. APNs for the native app
is optional: `HARNESS_GW_PUSH_APNS_PRIVATE_KEY_FILE`,
`HARNESS_GW_PUSH_APNS_KEY_ID`, `HARNESS_GW_PUSH_APNS_TEAM_ID`, and
`HARNESS_GW_PUSH_APNS_TOPIC` go in the env file together or not at all. Do not
install Cloudflare,
create a tunnel, alter DNS, or assume Tailscale unless the operator explicitly
selected it. For Cloudflare, route the selected guest hostname's `/api/v1` to the
gateway's guest port and everything else to the web guest port, and the
sandbox name to the sandbox port, and retain the same guest-only path
boundary. For Tailscale, follow harness-gw's `docs/tailscale.md` (tag, operator
app-capability grant, HTTPS, and the `funnel` attribute) and add
`-f compose.tailscale.yaml` after any push overlay; under
`compose.host.yaml`, state the accepted risk that every local process
can reach the operator tailnet endpoint and claim any login. After the first
start with `tailscale:` configured and no accepted auth key, the node waits
for approval: run `docker exec <gateway container> harness-gw tailscale login`,
hand the printed sign-in link to the operator (whoever signs in chooses the
tailnet), and wait for it to print the node's `https://…ts.net` address.
`docker exec <gateway container> harness-gw tailscale status` prints the state
once; expect `running` before handoff. The operator workspace also offers
**Sign in to Tailscale** while the node waits, and the direct port works
throughout. See
[Approve the gateway's Tailscale node](../../../docs/deployment.md#approve-the-gateways-tailscale-node).

## Stable origins (optional)

Skip this section unless the operator explicitly asks for App stable origins.

`AOS_UI_MCP_APP_STABLE_ORIGINS` is off by default and requires no change for a
standard deployment. Set it only when an App needs a fixed origin of its own
(OAuth callback, CORS or API-key allowlist, persistent `localStorage`). Before
setting it, confirm:

1. **A wildcard DNS record** (`*.mcp-apps.example.com` CNAME or A) points to
   the host of the reverse proxy for every stable key the operator expects,
   routed to the sandbox port.
2. **A TLS certificate** covers both `mcp-apps.example.com` and
   `*.mcp-apps.example.com`, because a wildcard does not cover its own apex.
   Whatever terminates TLS issues it, for example a reverse proxy with an
   ACME DNS challenge, which is free. Behind Cloudflare's proxy or tunnel,
   Cloudflare's free edge certificate covers `mcp-apps.example.com` but not
   `*.mcp-apps.example.com`, so the stable hosts need DNS-only records
   pointing at a server that terminates TLS with its own certificate, or
   Cloudflare's paid Advanced Certificate Manager.
3. **The domain sits outside every page origin, and the sandbox at it or
   outside it.** The web server refuses `AOS_UI_MCP_APP_STABLE_ORIGINS` when any
   page's host is at or below the wildcard's domain, or the sandbox's host is below
   it; the sandbox may be the domain itself.

Set both variables in `/etc/aos-ui/aos-ui.env` (or `.env`):

```bash
AOS_UI_MCP_APP_STABLE_ORIGINS=https://*.mcp-apps.example.com
AOS_UI_TOOLS_MCP_URL=http://tools-mcp:4110/mcp   # the URL the gateway dials
```

`AOS_UI_TOOLS_MCP_URL` must equal the URL the gateway dials the tools server
at, including any `mcpApps.fallback.servers.aos-ui.url` override in the gateway
configuration. Under the Hermes and OpenCode overlays it defaults to
`http://tools-mcp:4110/mcp`; under host networking it defaults to
`http://127.0.0.1:4110/mcp`.

After setting them, check the tools server's stderr on start: it logs one line
naming the stable domain it declared, or why it declared none. Then verify:

```bash
# A stable host serves the sandbox page, not a gateway route:
curl -I https://<32hexkey>.mcp-apps.example.com/api/v1/healthz  # 404
curl -I https://<32hexkey>.mcp-apps.example.com/mcp-app-sandbox.html  # 200
```

Deploy and roll back the gateway and aos-ui together: the strict view schema
means an older browser client refuses a view carrying `domain`.
See [Stable origins](../../../docs/deployment.md#stable-origins-optional) and
[Troubleshooting](../../../docs/troubleshooting.md#a-view-loads-from-the-shared-sandbox-instead-of-its-stable-origin).

## Secrets and runtime integration

Put browser-safe runtime configuration in `/runtime-config.json` only. Keep
gateway signing keys and native tokens in an operator-managed secret facility,
not Git, shell startup files, or browser variables. The service manager must
receive its environment; editing a runtime `.env` alone does not update an
already-managed systemd service. Set `AOS_UI_HOST_UID` and `AOS_UI_HOST_GID`
on Linux so container volumes are owned by the correct host user.

From harness-gw 0.20, Hermes must run as the Hermes gateway
(`hermes gateway run`) with its Webapp listener on (`webapp.enabled`), and
`runtime.baseUrl` names that listener. The gateway refuses a standalone
`hermes dashboard`, and the runtime then stays unavailable. Sign-in needs a
non-loopback `webapp.public_url` in Hermes' configuration and the gateway's
Hermes token provisioned to the Hermes gateway as
`HERMES_DASHBOARD_SESSION_TOKEN`; `webapp.host` keeps the listener on loopback.
See [Sign-in](../../../docs/runtimes/hermes.md#sign-in).

The `aos-invite-link` skill mints bearer invitations with one `curl` to the
operator listener's `POST /api/v1/guest-invitations`. The gateway admits any
request that carries no `Origin` (only a foreign or `null` one is refused), so
any shell-capable agent that can reach the operator listener can mint them. Set `AOS_GATEWAY_URL` to that operator URL
in the harness environment only after an explicit opt-in; without it the skill
reports setup-needed. Never give the native runtime the gateway configuration
or the invitation signing-key file.

The AOS UI tools reach a harness through the stateless `tools-mcp` service,
which Compose always publishes on `127.0.0.1:${AOS_UI_TOOLS_MCP_PORT:-4110}`
(or `bun run tools-mcp:serve` outside Compose). It has no authentication; never
widen its bind. Register `http://127.0.0.1:4110/mcp` as the `aos-ui` MCP server
in each Hermes profile's `mcp_servers` and confirm it with
`hermes -p PROFILE mcp test aos-ui`; a running Hermes gateway picks it up
without a restart. Set the AOS note and the AOS tool list in every Hermes
profile too, with or without the tools, and give each profile an absolute
`terminal.cwd`, as `shared/install/reference/harness-hermes.md` shows; the
gateway creates every Session as the `acp` platform, so both live under `acp`,
and settings under `aos-ui` no longer reach a new Session. The gateway reads the chart, map, and stats views from that
URL too, but a gateway container does not share the host's loopback: its
config sets `mcpApps.fallback.servers.aos-ui.url: http://tools-mcp:4110/mcp`.
For file reads, the `tools-mcp` service fetches from the gateway's file route
server to server; Compose passes it `AOS_UI_PUBLIC_ORIGIN`, the origins it
accepts, and `AOS_UI_TOOLS_MCP_UPSTREAMS`, the gateway listener's direct
port it reads each origin's addresses at. The defaults cover only the loopback
default origins. Whenever the origins are not those, set `AOS_UI_TOOLS_MCP_UPSTREAMS` in `.env`, or the server reads
through whatever is in front of the gateway and a guest's file hairpins out
through it: in a bridged shape,
`https://agents.example.com=http://gateway:4100,https://guests.example.com=http://gateway:4101` (the operator's learned tailnet origin needs no entry);
under host networking, the same origins to `http://127.0.0.1:4100` and
`http://127.0.0.1:4101`. Map each origin to its own listener's direct port,
since only the guest listener accepts a guest signed URL. Install the `aos-invite-link` skill
by copying it into the profile's `skills/` directory or listing the checkout's
`shared/` directory under `skills.external_dirs`, then restart the Hermes gateway.
Install the creator per its `capabilities/agent-creator/README.md`.
Register the server with OpenClaw disabled and let the gateway enable it per
Session, as the OpenClaw runtime guide describes; charts, maps, and stats also
need `mcp.apps.enabled: true` on the Gateway.

## Upgrade live gateway configuration

Use this procedure when an operator needs to change a key in the live gateway YAML without rebuilding or redeploying an image. Require a direct confirmation before writing any file or reloading the service.

### 1. Back up the live configuration

The YAML holds paths to secrets, not secret values. A backup is safe:

```bash
cp /etc/harness-gw/config.yaml /tmp/harness-gw-backup-$(date +%Y%m%d).yaml
```

### 2. Prepare and validate the new configuration

Copy the live YAML to a temporary path, apply the changes there, then check it with `config check` inside the running gateway container. It validates the file, its `HARNESS_GW_*` overrides, and the schema, reads every secret file the configuration names, and starts nothing; the container already has those secrets mounted:

```bash
cp /etc/harness-gw/config.yaml /tmp/harness-gw-test.yaml
# Apply changes to /tmp/harness-gw-test.yaml
docker ps --format '{{.Names}}' | grep -- '-gateway-1$'
docker cp /tmp/harness-gw-test.yaml <that container>:/tmp/config.yaml
docker exec <that container> harness-gw config check --config /tmp/config.yaml
```

It prints `configuration is valid` on success. A failure logs a `gateway.start_failed` event with one line per failing field, or names the secret file it could not read; fix `/tmp/harness-gw-test.yaml` and retry.

### 3. Install and restart the gateway

Install the file with the owner and mode startup requires, then restart the gateway container, which reads its configuration only when it starts:

```bash
install -o root -g root -m 0644 /tmp/harness-gw-test.yaml /etc/harness-gw/config.yaml
docker ps --format '{{.Names}}' | grep -- '-gateway-1$'
docker restart <that container>
docker exec <that container> cat /run/harness-gw/config.yaml
```

The last command must show the new file. `systemctl reload aos-ui` does not apply a configuration-only change: `ExecReload` recreates a container only when its image changed, and the gateway's single-file mount keeps showing the replaced file until the container restarts. Restart the container itself rather than running `docker compose restart` by hand, which fails without the unit's `EnvironmentFile`. When the same change also rebuilds an image, the reload recreates the container and it reads the new file.

### 4. Probe health and readiness

```bash
curl --fail --silent http://127.0.0.1:4100/api/v1/healthz
curl --fail --silent http://127.0.0.1:4100/api/v1/readyz
```

These go to the gateway operator listener's direct port, in every Compose shape. `curl --fail --silent http://127.0.0.1:3000/healthz` checks the web server (`http://127.0.0.1:4200/healthz` under `compose.host.yaml`). `healthz` always returns 200. `readyz` returns 200 only when the runtime is reachable; 503 means the gateway started but cannot reach the configured runtime — check the runtime address and token.

### 5. Watch one old tab reload in the aos-test Agent only

Open a browser window at the aos-test Agent only (never at an Agent that holds real work). An existing tab should reconnect and continue its Session normally; it reloads once only when the web server's `buildId` in `/runtime-config.json` changed. Do not proceed until the tab is stable.

## Verify before handoff

Run the relevant repository checks and service-manager validation. Check the
private operator endpoint from its intended private network and the guest root
over its public origin. Confirm unauthenticated `GET /api/v1/runtime` on the
guest host returns `401`, operator-only routes such as
`POST /api/v1/guest-invitations` return `404` there, and guest attempts to
reach `/hermes/` and `/auth/` do not reach the native runtime. On Hermes,
confirm for every profile that `hermes -p PROFILE config get
platform_hints.acp.append` prints the AOS note, `platform_toolsets.acp` lists
`clarify`, and `terminal.cwd` is an absolute path, and report each profile
that falls short. Confirm `/api/v1/healthz` shows the Hermes link `ready`: a
refused sign-in shows it `lost` with `failure: "runtime_authentication_required"`,
and a standalone dashboard leaves it `lost` with no failure and the runtime
unavailable (`/api/v1/readyz` answers 503).

Verify that both gateway listeners resolve the same configured Runtime instance while
retaining distinct route and projection policies. Exercise one normalized
ACP run stream and reconnect without prompt replay, and confirm guest output is
projected before delivery. Inspect the browser bundle and network boundary for
native provider routes, URLs, and credentials. Confirm the deployed guest
origin matches invite minting before issuing a link. After a
configuration-only reload the verification is health, readiness, runtime status,
and the public runtime config; the full list above applies to code changes.
Report all changed service names, addresses, and any intentionally unperformed
external step.
