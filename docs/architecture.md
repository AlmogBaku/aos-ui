# Architecture and trust boundaries

AOS UI is the business-agent workspace and UI companion to the [AOS capability kit](https://github.com/AlmogBaku/aos). It is a static browser application that attaches, through the separately maintained [harness-gw](https://github.com/AlmogBaku/harness-gw) gateway, to an independently installed and operated AI runtime. It does not install or replace that runtime, and it deliberately avoids becoming another agent server or conversation database. Starting or stopping AOS UI does not start, stop, or delete provider state.

## Ownership model

A deployment selects one runtime engine. That runtime owns Agents, Sessions, messages, runs, credentials, tools, configuration, and durable history. AOS projects those records into Assistant UI and adds a small workspace boundary for Agent catalogs, verified Session ownership, and optional capabilities. Session Todos arrive as ACP `plan_update` notifications, and execution status derives from the normalized run lifecycle.

The core relationships are strict:

- Every Session belongs to one primary Agent.
- A Subagent is a nested run, not a primary Agent.
- A Plan belongs to the message that produced it.
- Todos belong to the Session.
- Delayed events retain their originating Agent and Session.

These rules prevent a late event, reconnect, or navigation change from placing work under the wrong identity.

## Browser state

The browser owns presentation state: language, appearance, keyboard preferences, open tabs, per-visit selection restoration, notification preferences, and a content-free Activity snapshot. Session read state is provider-owned: the browser reports the focused Session via `_hgw/session/focus` and the runtime decides when it becomes read. The browser does not become the durable source for provider conversations.

Assistant UI manages the frontend projection of threads, messages, runs, branches, and the composer. Runtime adapters translate native records and lifecycle operations without leaking provider-specific types across the shared boundary.

## Runtime boundaries

The gateway, [harness-gw](https://github.com/AlmogBaku/harness-gw), selects one configured runtime adapter for a
deployment. Hermes is the primary and first-supported V1 implementation.
OpenClaw and OpenCode implement the same normalized server boundary without
adding provider branches to the browser. Each native adapter keeps its own
transport, credentials, recovery positions, and provider payloads private
inside the gateway; aos-ui contains no adapter code.

The browser uses the gateway's client, `@harness-gw/sdk`. Each browser tab
opens one ACP v2 WebSocket at `/api/v1/acp`. That single socket carries run
streams, session lifecycle, agent catalog, active-run controls, `_hgw/*`
notifications (focus, activity, invalidation), Artifact `resource_link`
content blocks, `usage_update`, and `session/set_config_option`. The
`initialize` response always answers ACP version 2 and carries the gateway's
extension version and optional extensions, including `activity`, `readState`,
and `focus`, in `_meta.hgw`; a gateway on another extension version ends the
connection without reconnecting. The gateway's `/api/v1` HTTP API handles
bytes and discovery. The wire is specified in harness-gw's
[protocol](https://github.com/AlmogBaku/harness-gw/blob/main/docs/protocol.md). Fixture mode remains explicit
synthetic data for evaluation and tests; invalid real-runtime configuration
renders an unavailable screen rather than falling back to fixtures.

The runtime owns the messages sent while it works. The browser sends each one at
once as an ordinary `session/prompt`, which stays pending until the runtime
inserts it, and shows the runtime's own list as `_hgw/session/waiting` relays
it (`src/runtime-adapters/aos/acp/acp-waiting-prompts.ts`). Nothing outside the
runtime stores, orders, joins, or resends them. A supported text-only steering
action delivers an `_hgw/session/steer` request over the same ACP socket. It
does not create another run. The gateway correlates the acknowledgement into the existing event
stream, and provider history remains authoritative after settlement or reconnect.

Browser code never imports native filesystem writers or provider implementations. Agent profiles, worktrees, secrets, and runtime state remain outside the frontend checkout.

## Tools MCP server

`packages/tools-mcp` is an MCP server that AOS UI owns, separate from
the gateway. It offers `render_chart`, `render_map`, `render_stats`, and
`present_artifact`; each tool's description carries its guidance, and there is
no AOS system prompt. The operator registers the server in each harness as
`aos-ui` (`http://127.0.0.1:4110/mcp`). It serves Streamable HTTP at `/mcp` and
`/health` with no authentication, so it stays on loopback or a private
network.

The server never reads Agent files from the filesystem. `render_chart`, `render_map`, and
`render_stats` are [MCP Apps](#mcp-apps): each validates its data and declares a
single-file HTML view (`ui://aos-ui/chart`, `map`, or `stats`) built from
`packages/tools-mcp/views`. The map view draws MapLibre over OpenFreeMap tiles.
`present_artifact` is also an MCP App: it declares an `artifact` view
(`ui://aos-ui/artifact`) that renders PDFs, images, plain text, spreadsheets,
Word documents, and sandboxed HTML. The view reads the file by calling `readServerResource` with the address
from `aos/files`; the gateway relays the read to the server, which fetches the
file from the gateway's own file route, server to server. The gateway serves the
file through the runtime's own file interface, governed by the `mcpApps.files`
folder rules; the harness therefore remains the authority on what a Session may
read.

### Comments on Artifacts

People comment on, edit, and reply in threads on Artifacts in the artifact
view, in each file's own preview in the side panel and full screen. Every
reviewed file takes comments: Markdown, HTML and slide decks, code, CSV,
spreadsheets, PDFs, and Word documents. Edits replace a Markdown or HTML
passage, a CSV or spreadsheet cell's value, or a Word paragraph, which keeps
bold, italic, and links; code and PDFs take comments alone. Each item names
where it is, before its quote in the message: `line 14` of code, `page 2` of
a PDF, `Sheet1!B3` of a spreadsheet, or `B3` of a CSV file, whose header is
row 1. A PDF shows the marks of the pages drawn near the screen, a workbook
those of the sheet on screen, and choosing another's item goes to it. Waiting items go to the Agent as one
ordinary message, and the Agent writes every edit into the file itself; on
its next version an edit reads as applied when its cell or block has the new
text, not applied when it has the old, and changed otherwise. The server keeps the threads,
its only state, in one SQLite file under `AOS_UI_TOOLS_MCP_DATA_DIR`, keyed by
the gateway's file id, so they follow the file across reloads, devices, and
Sessions. Whoever can open a file's view reads and writes its comments: the
view calls two app-only tools, `comments_list` and `comments_save`, with the
file id its own `present_artifact` result gives, and the Agent answers through
`present_artifact`'s `answers`, which reach only that call's own file. A
comment comes from a person or from the Agent; people have no names.

## Rich output and Artifacts

Charts, maps, stats, and files are MCP App views; every tool call keeps an inspectable textual fallback in its compact row. AOS does not execute arbitrary generated code in the main page.

An Agent shows a file with `present_artifact`. The `artifact` view renders PDFs (with pdf.js, fitted to the view, with selectable text, keyboard paging, zoom, and an outline and page sidebar), zoomable images, plain text, spreadsheets (read by SheetJS in a worker the view starts from the server's `ui://aos-ui/office/` script, shown as a grid of each sheet), Word documents (drawn as their pages by docx-preview in a sandboxed frame under a nonce policy that runs no script from the document), audio and video (read when Play is pressed), and Agent-written HTML (its own scripts in a sandboxed frame with an opaque origin, no network; with in-memory storage and https links relayed to the workspace). A file over its kind's preview limit (64 MiB for a PDF, image, audio, or video; 25 MiB for HTML or a Word document; 10 MiB for a spreadsheet; 2 MiB for text) offers download and open instead of a preview. pip moves the view to the side panel. The gateway serves the file through the runtime's own file interface. A signed address, valid about ten minutes and renewed while the view is open, is read by the `aos-ui` server from the file route when the view calls `readServerResource` on it. Folder rules in `mcpApps.files` govern which paths are served.

An Agent may also publish an Artifact through a harness's own media delivery such as a Hermes `MEDIA:` line in its reply. A tool's result is never a delivery, even when it names a file as Hermes text-to-speech does. The gateway validates the path, refuses relative, traversing, and credential-file paths, and caps reads at 25 MiB. Published image, audio, and video Artifacts render inline in the conversation. AOS does not provide file editing, storage, or version history.

## MCP Apps

An MCP server the operator registers in the runtime's own MCP configuration
may declare an App view for a tool: server-authored HTML at a `ui://` resource.
AOS renders it as an App card; nothing about the server is configured in AOS.
The runtime runs the tool and stores its result. The gateway flags a call whose
tool declares a view when the call starts, from the tool's name and the
server's `tools/list`, or else once its result names the view. It serves the
view keyed by the tool call, sends the view the call's input once the arguments
are complete and its result once the call settles, and relays the view's own
`tools/call` and `resources/read` only to that call's server, only for a call
of that Session's own run or history. The browser never names a
server, tool, or resource URI, and never talks to an MCP server.

OpenClaw serves views natively. Hermes and OpenCode keep none, so a temporary
gateway fallback reads them with the gateway's own MCP client from the server
URL the runtime reports, and reaches only Streamable HTTP servers without
credentials or with headers the operator gave the gateway.

The view runs in a double iframe: the outer frame loads a relay page,
`/mcp-app-sandbox.html`, from the deployment's one sandbox origin (set in
`AOS_UI_MCP_APP_SANDBOX_ORIGIN`) with `allow-scripts allow-same-origin`, so the
view has real storage on that origin; the inner frame holds the App itself. The
sandbox page carries a per-view CSP whose `frame-ancestors` names only the
public origins of both listeners' pages, so no other page may frame it; both
listeners share it. The
inner App frame inherits that policy header from the sandbox page; the document
carries none of its own. Neither frame may navigate the top window, open
popups, or submit forms. See [MCP Apps](mcp-apps.md) for the rules a view runs
under.

MCP tool names are normalized in the gateway: the four `aos-ui` tools read bare,
every other MCP tool reads `mcp__<server>__<tool>` resolved against the
runtime's own server list, and an unknown name stays raw.

## Network and authentication boundary

Each listener, operator and guest, is one browser origin joining two
upstreams: `/api/v1` goes to the gateway's listener and everything else to the
aos-ui web server, which serves the compiled application,
`/runtime-config.json`, and the guest page policy, and answers nothing under
`/api`. The gateway is API-only: every path outside `/api/v1` is 404. AOS
ships nothing that joins them: each listener has a **direct path**, its plain
ports, and, when the gateway's `tailscale` block puts it on the tailnet, a
**tailnet path**, where Tailscale Serve joins both on
`https://<hostname>.<tailnet>.ts.net`. In front of the direct path sits the
operator's own reverse proxy, if any. The gateway answers only its listed
origins' hosts and loopback, and refuses a socket upgrade or state-changing
request whose `Origin` is not in that listener's `allowedOrigins`.

The operator listener's direct port has no application authentication:
network access grants the shared `operator` principal, and it never reads the
Tailscale identity headers. It must therefore remain on loopback or a trusted
private network, or sit behind the operator's own authenticating reverse
proxy. On the tailnet path, Serve vouches for the login: a login with the
operator app capability is the principal `operator:<login>`, a login without
it gets 403 (authorization), and a request with no login, which includes
every Funnel request, gets 401 (authentication). TLS on the direct path is the
reverse proxy's, not part of the runtime boundary.

The optional guest listener uses a distinct port and scoped, expiring JWTs; the
gateway's operator-only routes, such as invitation creation and push, answer
404 there. Operator and guest listeners share the same configured runtime
adapter, transport, and Session coordinator. Authorization and outbound
projection are the gateway's guest middleware, so a guest token grants only
its declared runtime, Agent, and conversation. Within it a guest sends,
edits and retries messages it was shown, steers, takes the composer prefill,
stops the conversation's turn, and answers questions. It never sees a
permission request, and it gets no usage, model, activity, read-state, or
catalog feed. There is no second guest Hermes credential.

Hermes authentication uses one server token read from a private file. Optional
guest invitation signing keys are also file-backed secrets. None appear in the
browser-readable `/runtime-config.json`, browser bundle, URLs, logs, or
normalized provider responses.

One multiplexed native WebSocket is retained for the configured runtime. The
Session coordinator retains an attachment while work is running, stopping,
waiting for a question or approval, reconciling, or actively observed. A
terminal unobserved Session stays warm for `runtime.sessionIdleMs` (default
300 000 ms), after which the gateway closes only that native Session attachment;
the shared socket remains open. Disconnecting or reloading a browser never
stops native work.
