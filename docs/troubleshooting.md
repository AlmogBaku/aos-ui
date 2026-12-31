# Troubleshoot AOS

Start with the symptom you see. AOS fails closed when runtime configuration or provider data cannot be trusted, so an unavailable control is often an intentional capability boundary rather than a hidden fallback.

## The runtime is unavailable

1. Open `/runtime-config.json` in the same browser origin.
2. Confirm it is valid JSON and uses exactly one shape from the [configuration reference](configuration.md).
   Fixture mode is `{"mode":"fixture"}` and every other deployment `{"mode":"aos"}`;
   the file `{}` fails the strict schema and produces an unavailable state.
   Every production deployment must set `AOS_UI_RUNTIME_CONFIG_FILE`.
3. Remove unknown fields and credentials.
4. Provider-specific server adapters are not browser runtime modes; confirm the
   harness-gw gateway is configured and reachable on the same origin at
   `/api/v1`.
5. Confirm the private gateway configuration selects one supported runtime kind:
   `hermes`, `openclaw`, or `opencode`.

If Vite is using environment-derived configuration, restart it after changing variables. AOS never substitutes fixture data for an invalid real-runtime configuration.

## Check each service

Check the two programs from the outside in, on their default ports:

```bash
curl --fail --silent http://127.0.0.1:3000/healthz  # the web server
curl --fail --silent http://127.0.0.1:3000/runtime-config.json
curl --fail --silent http://127.0.0.1:4100/api/v1/healthz  # the gateway's direct port
```

`/healthz` is the AOS web server's; `/api/v1/healthz` and `/api/v1/readyz` are
the gateway's, on the operator listener only. Each answers on its own port;
through your own reverse proxy or the tailnet path the same paths answer on
one origin. Read each program's log wherever you run it. Keep any access log in your own
reverse proxy free of query strings, because a file address carries its file
access token in the query.

| Response                        | Where it comes from                                                                                                                                                                                                                                                                                  |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `421 Misdirected Request`       | The gateway: the request's `Host` is not one of the listener's origins or exactly `localhost`, `127.0.0.1`, or `[::1]`. List the origin the browser uses in the gateway configuration, and keep your reverse proxy from rewriting `Host`.                                                            |
| `502 Bad Gateway`               | Your reverse proxy cannot reach the web server or the gateway port it targets. On the guest `/api/v1` with no gateway guest listener, turn the web server's guest listener off too; see [Run without the guest listener](deployment.md#run-without-the-guest-listener).                              |
| `404` on an `/api` path         | The web server answers no `/api` path, and the gateway answers nothing outside `/api/v1`; operator-only gateway routes such as invitations and push answer 404 on the guest listener. A request for `/api/v1` sent to the web port, not the gateway's, gets 404 too: route `/api/v1` to the gateway. |
| `405`                           | The web server accepts only GET and HEAD.                                                                                                                                                                                                                                                            |
| `503` on `/runtime-config.json` | The web server cannot read its `AOS_UI_RUNTIME_CONFIG_FILE`, or the file is not a JSON object.                                                                                                                                                                                                       |

## The gateway does not start

The gateway's startup log (`gateway.start_failed`) names the configuration file
and one indented line per failing field, without values. `harness-gw config
check --config <file>` runs the same validation without starting anything. File
ownership and mode rules, discovery, `HARNESS_GW_*` overrides, and every field
are documented in harness-gw's
[`README.md`](https://github.com/AlmogBaku/harness-gw/blob/main/README.md) and
the example configurations in its `examples/` directory. Gateway variables are
`HARNESS_GW_*` only; an `AOS_UI_*` name configures the UI, never the gateway.

## A request returns 403 Forbidden

Each gateway listener accepts a WebSocket upgrade or a state-changing request
(attachments, transcription, speech, invitations, push) only with an `Origin`
in its `allowedOrigins`, which default to its `publicOrigin`, when it carries
one. A `null` or foreign `Origin` gets 403 before any route runs, and the
gateway logs nothing for it. Mismatches include `http://` against `https://`, a
wrong port, and `localhost` against `127.0.0.1`. A request with no `Origin`,
such as the `aos-invite-link` skill's `curl` or a non-browser ACP client, is
admitted. The rules are in harness-gw's
[`docs/protocol.md`](https://github.com/AlmogBaku/harness-gw/blob/main/docs/protocol.md#origins).

## The page reloads once after a deploy

Each open tab refetches `/runtime-config.json` when it reconnects and when it
regains focus. When the `buildId` there, which the web server reads from the
served `dist/build-id`, differs from the build the tab runs, the tab reloads
once; a `sessionStorage` entry prevents a reload loop. A tab that keeps the
old build after a deploy means `/runtime-config.json` is cached by something in
front of the web server or still reports the old build.

## A connection ends with a version error

The browser checks the gateway's extension version in `initialize`. A gateway
that speaks another version ends the connection without reconnecting, because
a retry cannot change it. Deploy a gateway release that matches the
`@harness-gw/sdk` version this build of AOS uses.

## A secret file is rejected

Secret files must be regular non-symlinked files, owner-only (`chmod 600`), non-empty, and at most 8192 bytes. Guest invitation signing keys must be exactly 43 characters of base64url encoding a 32-byte value. The gateway's error message does not reveal which constraint failed; check all of them.

## `/api/v1/readyz` returns 503

`readyz` returns 503 when the gateway cannot reach the configured runtime.
`healthz` is liveness only and always returns 200; its body reports
`status: "degraded"` while the native link is lost, and the gateway keeps
serving. Resolve the runtime connectivity problem first; `readyz` becomes 200
once the runtime reports ready. Both are on the operator listener only.

## Hermes authentication fails

The gateway authenticates to Hermes with a server token from a private secret
file (`runtime.tokenFile`). When Hermes refuses it,
AOS reports that the workspace could not be loaded because the provider refused
AOS's sign-in, and the gateway's `/api/v1/healthz` names the lost link's
failure `runtime_authentication_required`. Verify the file exists, is
owner-only, is readable by the user the gateway runs as, and contains
the current Hermes token, the same one provisioned to the Hermes gateway as
`HERMES_DASHBOARD_SESSION_TOKEN`. The Hermes gateway accepts the token only
while its sign-in gate is on, which needs a non-loopback `webapp.public_url`;
see [Sign-in](runtimes/hermes.md#sign-in). Hermes refuses the socket with close
code 4401, or refuses its upgrade; see harness-gw's [Hermes guide](https://github.com/AlmogBaku/harness-gw/blob/main/docs/runtimes/hermes.md). The browser never handles
Hermes cookies or credentials.

## Hermes HTTP works but live updates fail

- Confirm any reverse proxy in front of the gateway forwards WebSocket upgrades on
  `/api/v1/acp`, keeps buffering disabled for `/api/v1`, and passes the
  browser's `Origin` unchanged.
- Verify the gateway config's Hermes base URL is reachable from the gateway;
  it is never a browser-facing URL.
- Check that `runtime.baseUrl` names the Hermes gateway's Webapp listener
  (`hermes gateway run`). The gateway refuses a standalone dashboard
  (`hermes dashboard`, `hermes serve`), and the runtime then reports itself
  unavailable; see the [Hermes guide](runtimes/hermes.md).

AOS reconnects to the native Session without submitting a prompt, keeping the conversation on screen under a "Reconnecting to AOS…" notice until the Session rejoins. Recovery and auto-continue policy remain Hermes settings.

## A published port hangs, or a container cannot reach the host

On a host using a Tailscale exit node or a similar VPN client, a policy routing
table (52 for Tailscale) sends Docker's bridge ranges, such as
`172.16.0.0/12`, to the VPN interface. `ip route show table all | grep
172.` lists such routes. Run the containers on the host's network, or add an
`ip rule` with a higher priority than the VPN's that looks up the
`main` table for the Docker bridge subnets.

If the host's default route is a VPN exit node, replies to connections arriving
on the public interface leave by the VPN, and the connection times out. Add a
source routing rule, such as
`ip rule add from <public-interface address> lookup main`.

## The gateway container cannot reach Hermes

A host service bound only to `127.0.0.1` is not reachable through Docker's host gateway, and Hermes' `Host` check rejects `host.docker.internal`, so a bridged gateway cannot use that name for a Hermes on the host. Run the gateway on the host's network, with its listeners and `runtime.baseUrl` on `127.0.0.1`. Otherwise bind Hermes to a trusted interface the bridge can reach under a `Host` name Hermes accepts, and update the private gateway config's `runtime.baseUrl`.

From the gateway container, verify the configured host and port resolve and
accept connections. The browser reaches only the same-origin `/api/v1` path.

## OpenClaw is unavailable

- Use `AOS_UI_RUNTIME_MODE=aos`; AOS does not expose a browser Gateway route.
- Verify the private `runtime.baseUrl` is a reachable WebSocket URL and its
  device identity/token files are present, owner-only, and readable by the
  gateway. Do not place either credential in browser configuration.
- From a gateway container, `host.docker.internal` reaches Docker's host
  gateway only when the container maps it. A native Gateway bound only to host
  loopback may not be reachable; use a trusted container-reachable address
  instead.
- Pairing or policy-negotiation errors are OpenClaw or gateway configuration errors.
  A missing Todo, Activity, edit/regenerate, steering, voice, or read-state
  control is an explicit capability limit.
- Confirm Session records include matching `sessionId` and `agentId` values.
- Confirm a newly created Session reports the Agent that was requested.
- Ensure history responses contain valid message data and resumable state when advertised.

## OpenCode is unavailable

- Use `AOS_UI_RUNTIME_MODE=aos`; the browser never connects directly to
  OpenCode.
- Verify the private `runtime.baseUrl`, absolute `runtime.directory`,
  `runtime.username`, and owner-only `runtime.passwordFile` match the running
  OpenCode server.
- Use an address the gateway process can reach, such as a container name on a
  shared network (`opencode:4096`), never a browser-facing URL.
- A missing Activity, context meter, voice, edit/regenerate, or steering
  control is an explicit OpenCode capability limit, not a connection failure.

## The workspace asks you to add it to your tailnet

The gateway's Tailscale node waits for a sign-in. Choose **Sign in to
Tailscale**, or run `harness-gw tailscale login` on the gateway's host; see
[Approve the gateway's Tailscale node](deployment.md#approve-the-gateways-tailscale-node).

## A capability is missing

Check the [runtime capability matrix](runtime-capabilities.md). AOS shows only capabilities supported by the active adapter and provider. Fixture mode intentionally omits Agent creation; OpenClaw and OpenCode catalogs are read-only; Activity is Hermes-only; Todos are available on Hermes and OpenCode; read state is available on Hermes and on OpenClaw when it advertises `session-unread-ack-contract`. Session rename, pin, archive, delete, and mark unread/read work on every runtime that declares them; a Session menu item the runtime does not declare stays visible, disabled, as "Unavailable for this runtime".

## Browser notifications do not appear

1. Enable notifications in Activity settings.
2. Grant browser permission and check operating-system notification settings or Do Not Disturb.
3. Keep at least one AOS tab loaded.
4. Test from another Session, a hidden tab, or an unfocused browser window. The exact visible and focused Session suppresses its own alert.

Denied or unsupported permission does not disable Activity. Multiple tabs elect one delivery tab, so only one operating-system notification is expected.

## Microphone or read-aloud is unavailable

Voice requires either the relevant native runtime STT/TTS configuration or a `voice` block in the private gateway configuration. Microphone capture also requires HTTPS or `localhost`, browser support, and permission. Follow [Use voice](chat-voice.md) for mode-specific checks, gateway provider setup, and safety limits.

## The tools MCP server is not connected

- Check the server itself: `curl --fail http://127.0.0.1:4110/health` should
  print `ok`.
- The server listens on loopback. A harness on the same host registers
  `http://127.0.0.1:4110/mcp`. A harness in another container or on another
  host cannot reach host loopback; it registers an address it can reach.
- Tools run but charts, maps, and stats show as text on Hermes or OpenCode: the
  gateway cannot reach the URL the harness registered. A gateway that does not
  share the harness's loopback needs `mcpApps.fallback.servers.aos-ui.url` set
  to an address it can reach, as harness-gw's Hermes example sets.
- Hermes: `hermes -p PROFILE mcp test aos-ui` reports whether the profile's
  `mcp_servers.aos-ui` entry connects. Confirm the entry is in that profile's
  own `config.yaml`, not another profile's.
- OpenClaw: `openclaw mcp status` and `openclaw mcp probe aos-ui` report the
  registered server. The entry must use `"transport": "streamable-http"`.

## The AOS tools are missing from a Session

- Hermes: a running Hermes gateway connects a new MCP server within about a minute.
  When `aos-ui` is the profile's first MCP server, run `/reload-mcp` or start
  a new Session.
- OpenClaw: the server stays disabled until the gateway enables it for the
  Session. A turn that fails because that enable patch failed usually means
  the gateway's device lacks `operator.admin`; re-pair it with that scope. Run
  `openclaw mcp reload` after changing `openclaw.json`.
- OpenCode: at the pinned 1.19.0 the v2 session engine AOS drives does not
  expose MCP tools, so the tools are not callable through AOS. This is an
  upstream limit, not a configuration error.

## MCP App views show as unavailable

Views display as unavailable in their card when the workspace cannot load the
sandbox page. The card names the reason.

**"Apps show only at an address `AOS_UI_PUBLIC_ORIGIN` lists, and this page is at `<origin>`."** (Hebrew: "יישומונים מוצגים רק בכתובת שמופיעה ב־`AOS_UI_PUBLIC_ORIGIN`, והדף הזה נמצא ב־`<origin>`.")
The workspace's own origin is not in the `publicOrigins` list, or it equals
the sandbox origin. This happens when:

- `AOS_UI_PUBLIC_ORIGIN` does not list the exact origin the browser used to
  open the page, on the operator or the guest listener, a tailnet origin such
  as `https://aos.tail1234.ts.net` included. Check that the value is a
  comma-separated list of exact origins (`https://agents.example.com`, not
  `https://agents.example.com/`) naming every listener's addresses, and that the
  browser's address bar shows one of them. The workspace opened at the sandbox
  origin itself shows the same message.
- The `/runtime-config.json` response is missing `publicOrigins` or
  `mcpAppSandboxOrigin`. Check that the web server is running and that both
  settings are set; `curl -s http://127.0.0.1:3000/runtime-config.json | bun -e
  "const d=await Bun.stdin.json(); console.log(d.publicOrigins, d.mcpAppSandboxOrigin)"`.

**The sandbox page does not load.** The sandbox address is unreachable, or the
proxy is misrouting it. Verify:

1. The sandbox address is routed to the web server's operator listener, not to
   the gateway. `curl -I https://mcp-apps.example.com/api/v1/healthz` must
   return 404, not 200, 421, or a gateway response.
2. The reverse proxy keeps the original `Host` header. The web server
   identifies the sandbox by host and port; a proxy that rewrites `Host` makes
   it treat the request as a page request, which returns 404 for the sandbox
   page.
3. The sandbox name resolves to the right address and has a valid TLS
   certificate; see [DNS and certificate](deployment.md#dns-and-certificate).
4. Every path that loads pages can reach it. One sandbox serves both
   listeners, so when views fail for guests alone, the sandbox address is
   missing from their route: guests behind a tunnel need the sandbox name in
   that tunnel too, sent to the web server's operator listener. A `ts.net:8443` sandbox serves
   only clients on the tailnet; see
   [Origins with a tailnet path](configuration.md#origins-with-a-tailnet-path). When the sandbox is reachable only through that public route,
   the operator's views stop showing while the route is down too.

**421 from the gateway for a non-browser caller.** The gateway answers 421 for
any `Host` that is not in its allowed origins and is not exactly `localhost`,
`127.0.0.1`, or `[::1]`. This includes container names, `host.docker.internal`,
and sandbox addresses. A container name can never be listed: the gateway admits
only `https:` origins, or `http:` on an exact loopback host, so
`http://gateway:4100` always gets 421. A caller that sets `AOS_GATEWAY_URL`,
such as `aos-invite-link`, must either:

- from a container, use an `https:` name the gateway's listener lists, such as
  the operator listener's own `https://agents.example.com`; or
- share the gateway's loopback (the same host network) and use
  `http://127.0.0.1:4100`, the operator listener's direct port.

## A view loads from the shared sandbox instead of its stable origin

The gateway drops a declared `domain` and opens the view on the shared sandbox
when the domain's first label does not match the key it computed for the URL it
dialed. Check the gateway log for `mcp_app.domain.dropped`:

| `reason`    | Meaning                                                                             | Fix                                                                                                                               |
| ----------- | ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `mismatch`  | The domain is a valid host name but its first label does not equal the expected key | Confirm `AOS_UI_TOOLS_MCP_URL` equals the URL the gateway dials — including any `mcpApps.fallback` override in the gateway config |
| `malformed` | The declared value is not a valid lowercase host name                               | Confirm the tools server starts without error and declares a domain; check `AOS_UI_MCP_APP_STABLE_ORIGINS`                        |

The log carries the server name but never the URL. The most common mismatch is
`AOS_UI_TOOLS_MCP_URL` naming a different URL than `mcpApps.fallback.servers.aos-ui.url` in the gateway configuration. With no override, the gateway dials the URL the harness registered, such as `http://127.0.0.1:4110/mcp`; set `AOS_UI_TOOLS_MCP_URL` to the same URL.

## A stable host returns 404

A request for an exact stable host, such as `<32hexkey>.mcp-apps.example.com`,
returns **404** for the sandbox page when `AOS_UI_MCP_APP_STABLE_ORIGINS` is
not set, since the web server then takes the host for a page's. It also
returns 404 for any host at or below the domain that is neither the sandbox
address nor exactly a stable host on the wildcard's port; this is intentional.

Other causes of a stable host not loading:

- **Near-miss host** (wrong label length, non-hex label, extra label, wrong
  port): also gets 404.
- **Sent to the gateway**: the gateway gives every stable host 421; route them
  to the web server's operator listener.
- **DNS not resolving**: the wildcard `*.mcp-apps.example.com` DNS record does
  not point to the host your reverse proxy runs on.
- **TLS not valid**: the certificate does not cover `*.mcp-apps.example.com`;
  behind Cloudflare's proxy or tunnel, the free edge certificate does not. See
  [DNS and certificate](deployment.md#dns-and-certificate).

Check that `AOS_UI_MCP_APP_STABLE_ORIGINS` is set in the web server's
environment and that DNS and TLS are in place for
the wildcard domain.

## The web server refuses to start with `AOS_UI_MCP_APP_STABLE_ORIGINS`

The web server logs the setting name and the reason it refused it. Common causes:

- **Not a wildcard origin.** The value must be `<scheme>://*.<domain>[:port]`; omitting `*.` is the most frequent mistake.
- **A page host is at or below `<domain>`, or the sandbox host is below it.** For example, if `AOS_UI_PUBLIC_ORIGIN` is `https://agents.example.com` and `AOS_UI_MCP_APP_STABLE_ORIGINS` is `https://*.agents.example.com`, the page origin `agents.example.com` is at `<domain>`. Choose a domain that no page host is at or below, such as `https://*.mcp-apps.example.com`. The sandbox may be that domain itself, `https://mcp-apps.example.com`, but not a name below it.
- **`http:` wildcard under an `https:` page.** The wildcard must be `https:` when any page is.
- **Loopback mismatch.** The wildcard must be loopback exactly when the page origins are, and a loopback value must be a name below `localhost`, such as `http://*.mcp-apps.localhost:3000` on the sandbox's port.

## A published Artifact cannot load

### present_artifact file not loading

The gateway logs `app_file.refused` (404) or `app_file.unavailable` (503) for
every failure, with a reason code and never the path. The codes, from
harness-gw's `src/routes/app-files.ts`:

**Refused (404):**

| Code                    | Meaning                                                                          |
| ----------------------- | -------------------------------------------------------------------------------- |
| `no_reader`             | The runtime cannot read files, or (for a guest) cannot report a file's real path |
| `call_unknown`          | No such tool call in that Session                                                |
| `server_not_allowed`    | The call's MCP server is not in `mcpApps.files.servers`                          |
| `argument_not_servable` | The argument is missing, nested, or not an absolute normalized path              |
| `denied`                | The folder rules refuse the written path                                         |
| `real_path_unknown`     | The runtime could not report the real path                                       |
| `real_path_denied`      | The real path, after links, falls outside the folder rules                       |
| `runtime_refused`       | The runtime answered 403                                                         |
| `missing`               | The runtime answered 404 (file not found)                                        |
| `gone`                  | The Agent or Session no longer exists                                            |

**Unavailable (503):**

| Code             | Meaning                                                   |
| ---------------- | --------------------------------------------------------- |
| `runtime_status` | The runtime answered a status other than 200, 206, or 416 |
| `failed`         | The read failed for another reason                        |

A 401 response means a bad or expired token, or a guest without a valid login.
A 429 response means the file route's own rate limit was hit.

Once the gateway has returned addresses, the `aos-ui` tools server reads the file
from the file route server to server. A failure there is logged on the server's
own stderr as `aos-ui: the file read at <path> failed: <reason>`. The card shows:

| Card message                             | `reason`      | Meaning                                                                                                                                                                                                              |
| ---------------------------------------- | ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| "Can't reach this file."                 | `unreachable` | The file route answered neither 2xx nor 403 (an expired token's 401, a missing file's 404, 429, 5xx), gave no answer within 30 s, or the server already had 32 reads waiting for its 4 at a time, or one waited 30 s |
| "Showing this file isn't allowed."       | `denied`      | The file route answered 403                                                                                                                                                                                          |
| "This file is too large to preview."     | `tooLarge`    | The file exceeds 64 MiB, or its kind's own preview limit (25 MiB for HTML or a Word document, 10 MiB for a spreadsheet, 2 MiB for text)                                                                              |
| "Preview isn't available here."          | `unavailable` | The gateway could not forward the read (OpenClaw, no server or viewer, no answer)                                                                                                                                    |
| "No preview is available for this file." | —             | The file's type has no preview; Download and Open still work                                                                                                                                                         |

**"Preview isn't available here."** also shows when the workspace opened at an
address not in `AOS_UI_PUBLIC_ORIGIN`, or when the tools server is not reachable
at the registered URL.

If the card shows "Can't reach this file." and neither the gateway nor the tools
server logged anything, `open` returned no address. Every path that leads there:

- The call's MCP server is not in `mcpApps.files.servers`.
- The runtime cannot read files (OpenCode).
- No folder is configured for this Agent.
- The guest is on OpenClaw (guests get no file addresses on OpenClaw).

**OpenCode** cannot yet serve files; the card always shows "Can't reach this file."

**OpenClaw** cannot reach sandboxed Sessions or Sessions on other machines.

**Hermes** fails a whole folder listing when it cannot resolve even one entry,
so one broken or looping link blocks every file in that folder; the gateway
logs `hermes.file.real_path_unknown`. harness-gw's
[Hermes guide](https://github.com/AlmogBaku/harness-gw/blob/main/docs/runtimes/hermes.md)
explains each listing code.

For HTML files shown in the `present_artifact` card:

- The view loads no external or relative resources; an HTML file that needs them must inline everything.
- Inline scripts run in an opaque origin with no network: a script that fetches, opens a frame, or submits a form fails in the preview. Web storage (`localStorage`, `sessionStorage`) is available through an in-memory stand-in for the life of the preview; property-style access (`localStorage.foo`) is not supported, use `getItem`/`setItem`. An `https:` link click or `window.open` is relayed to the workspace and opens in a new tab.
- Images and media from `blob:` addresses stay blank; inline them as `data:` addresses.

For PDFs:

- JPEG 2000 images inside a PDF stay blank in Safari and WebKit while the rest of the page renders. This is a WebKit limitation.

### MEDIA: and trusted-delivery Artifacts

- `MEDIA:` takes an absolute path. AOS refuses a relative path, a path that traverses with `..`, and any path naming a credential file such as `.env`, `auth.json`, or `config.yaml`.
- Artifacts larger than 25 MiB are not read back.
- Confirm the Artifact still exists in provider-owned storage and belongs to the selected Agent and Session.
- An Agent that keeps publishing with `MEDIA:` lines, naming bare paths, or writing `::preview{...}` instead of calling `present_artifact` lacks the profile's AOS note under `platform_hints.acp`; see [Run Hermes](runtimes/hermes.md#aos-note). A Session opened before the note was set keeps its old prompt, so check in a new Session. Only a Session AOS created runs as `acp` and gets the note: one begun on another surface, or before the move to the Hermes gateway, keeps that surface's guidance.

## A route points to missing work

AOS validates Agent and Session ownership before selecting a route. Refresh the provider catalog. If the native record was deleted, hidden, renamed, or archived, choose a current Session instead; AOS does not create a browser-owned replacement.

## Debug an ACP connection

To trace a live ACP connection in any build, add `?debug=acp` to the page URL once for the tab. The tab then logs one line per owner state change and one per wire frame to the browser console. The flag is stored in `sessionStorage` for the rest of the tab session; opening a new tab clears it.

Match browser log lines to gateway log lines by the `sessionId`, `turnId`, and `requestId` fields that appear in both. Raise the gateway log level to `debug` with `log.level: debug` in the private gateway configuration, or its environment override (see harness-gw's [configuration reference](https://github.com/AlmogBaku/harness-gw/blob/main/docs/configuration.md#environment-variable-overrides)), to see owner state changes on the server side. `debug` is never the production default.

### Gateway log entries

| Log line                          | Meaning and fix                                                                                                                                                                           |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `acp.upgrade.agent_unknown`       | The Agent id in the path is not in the catalog; the Agent may be deleted or hidden. Check the Agent id and confirm it is visible.                                                         |
| `acp.upgrade.catalog_failed`      | The catalog query during upgrade threw; the socket was refused with 503. The line carries the public `errorCode`. Check runtime connectivity.                                             |
| `turn.receipt.deadline_passed`    | The storage receipt for the prompt did not arrive within 30 s; the answer was sent as `uncertainMutation`. Check runtime latency and storage health.                                      |
| `session.list.no_folder`          | (info) A list across Agents met an Agent whose runtime names no folder; that Agent's Sessions are omitted. Configure the Agent's folder (for Hermes, an absolute `terminal.cwd`).         |
| `session.list.folder_read_failed` | A list across Agents could not read one Agent's folder; that Agent's Sessions are omitted and the others still list. The line carries the public `errorCode`. Check runtime connectivity. |

A refused `Origin` is answered 403 without a log line; see
[A request returns 403 Forbidden](#a-request-returns-403-forbidden).

**`session/new` or `session/resume` rejects the folder:** the gateway returns
invalid params when `cwd` does not match the Agent's folder exactly, or
unsupported when the Agent has no folder. Send an empty `cwd` or the folder the
Session list row reports, or confirm the Agent's folder is configured in the
runtime.

## Collect useful diagnostics

Record the runtime mode, browser, AOS build id, gateway version (`initialize`'s `info.version`), native runtime version, failing Agent/Session identifiers, and the first relevant browser-console or native-server error. Exclude credentials, invitation tokens, conversation content, tool payloads, and speech data.

For code-level verification, run:

```bash
bun run test
bun run test:gate
bun run typecheck
bun run lint
bun run build
```
