# Runtime capabilities

AOS selects exactly one runtime per deployment. The browser always uses the [harness-gw](https://github.com/AlmogBaku/harness-gw) gateway; provider URLs and credentials remain in its private configuration. Unsupported behavior stays visibly unavailable rather than being emulated by the browser.

Hermes, OpenClaw, and OpenCode are independently installed and operated
runtimes. Hermes is the primary and first-supported harness. The matrix keeps
that product order and places the newer OpenCode path last. The AOS UI tools
MCP server (`packages/tools-mcp`, registered as `aos-ui`) adds its chart, map,
stats, and file-view [MCP App](mcp-apps.md) views; it does not change the trust
boundary. Any other MCP server that declares an App
view renders it the same way. Where the runtime keeps no App views, a temporary
gateway fallback reads them from the server's own URL and draws the card as soon
as the call starts; OpenClaw's native views draw once the result names them.
`content.mcpApps.maxBytes` advertises the 2 MiB view cap.

| Capability                      | Fixture                   | Hermes                                                                  | OpenClaw                                                                | OpenCode                                                             |
| ------------------------------- | ------------------------- | ----------------------------------------------------------------------- | ----------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Provider-backed durable history | No                        | Yes                                                                     | Yes                                                                     | Yes                                                                  |
| Multiple Agents and Sessions    | Demo data                 | Yes                                                                     | Yes                                                                     | Yes                                                                  |
| Create Sessions                 | Temporary                 | Yes                                                                     | Yes                                                                     | Yes                                                                  |
| Rename/pin/archive/delete       | Temporary                 | Native                                                                  | Native                                                                  | Native; pin kept in Session `metadata`                               |
| Agent catalog                   | Demo catalog              | Native profiles                                                         | Native, read-only                                                       | Native, read-only                                                    |
| Change Agent visibility         | Temporary                 | Native                                                                  | Unavailable                                                             | Unavailable                                                          |
| Agent icons                     | Temporary                 | Stored in the profile                                                   | Stored for Agents with their own config entry                           | Read from the Agent file; not stored                                 |
| Agent creation                  | No                        | Marked creator profile, through the `hermes` CLI                        | Unavailable                                                             | Unavailable                                                          |
| Session Todos                   | Demo data                 | Projected native tool results                                           | Unavailable                                                             | Projected native Todo list                                           |
| Workspace-wide Activity         | Demo events               | Workspace-wide from gateway feed                                        | Unavailable                                                             | Unavailable                                                          |
| Session read state              | Demo data                 | Native (`unread` catalog row; PATCH `{unread:false}` / `{unread:true}`) | Native when server advertises `session-unread-ack-contract`             | Unavailable                                                          |
| Session platform icon           | Demo data                 | Native Session source                                                   | Native Session channel                                                  | Unavailable                                                          |
| Runtime notices                 | Demo data                 | Goal, loop, heartbeat, and background-process status                    | Unavailable                                                             | Unavailable                                                          |
| Models                          | Demo choices              | Native                                                                  | Native catalog; selection unavailable                                   | Native catalog and selection                                         |
| Reasoning-effort selection      | No                        | Native                                                                  | Unavailable                                                             | Unavailable                                                          |
| Context usage                   | Demo data                 | Native                                                                  | Native usage/estimate                                                   | Unavailable                                                          |
| Slash-command suggestions       | No                        | Native catalog when the profile has one                                 | Unavailable                                                             | Unavailable                                                          |
| Questions and approvals         | Demo flows                | Native                                                                  | Native                                                                  | Native                                                               |
| Attachments                     | Demo flows                | Native                                                                  | Supported image/file inputs                                             | Native                                                               |
| Stop and reconnect              | Demo flows                | Native                                                                  | Native                                                                  | Native                                                               |
| Edit/regenerate                 | Demo flows                | Native truncate/resubmit                                                | Unavailable                                                             | Unavailable                                                          |
| Active-turn steering            | No                        | Native visible redirect                                                 | Unavailable                                                             | Unavailable                                                          |
| Messages sent during a turn     | Waits in the browser      | Native queue                                                            | Native queue                                                            | Native, no Remove or Steer                                           |
| Published Artifacts             | Demo data                 | `MEDIA:` lines                                                          | Native media after reload                                               | Unavailable                                                          |
| Charts, maps, and stats         | Same App views, demo data | `aos-ui` App views; the gateway must reach the server over HTTP         | `aos-ui` App views, enabled per Session; needs `mcp.apps.enabled: true` | Registered; not callable at 1.19.0                                   |
| MCP App file read               | Demo data                 | Via Hermes `files` API; link loops and sensitive paths refused          | Via Control UI media route; workspace files only; guests excluded       | Unavailable; not callable at 1.19.0                                  |
| MCP Apps (`content.mcpApps`)    | Demo App                  | Gateway fallback: HTTP servers without auth or with configured headers  | Native; needs `mcp.apps.enabled: true`                                  | Gateway fallback, text-only result; MCP tools not callable at 1.19.0 |
| Voice                           | No                        | Native STT/TTS; gateway provider optional                               | Gateway provider optional                                               | Gateway provider optional                                            |

## Messages sent during a turn

A message sent while the Agent works goes to the runtime at once, and each runtime
does with it what it natively does. AOS shows the runtime's list and adds nothing.

| Runtime     | What happens to it                                               | Remove | Steer                                   | Stop                                     |
| ----------- | ---------------------------------------------------------------- | ------ | --------------------------------------- | ---------------------------------------- |
| Hermes      | Runs after the turn; several waiting messages join into one turn | Yes    | Where Hermes offers it                  | Cancels them                             |
| Claude Code | Read at the next tool boundary, or after the turn                | Yes    | No                                      | Cancels them                             |
| OpenClaw    | Steers the turn or waits, as the Session's `/queue` mode says    | Yes    | Where OpenClaw says the run can take it | Cancels them                             |
| OpenCode    | Read before the turn's next model response                       | No     | No                                      | They stay, and run with the next message |

- On Hermes, removing a message at the moment it starts stops the turn it started.
  The list does not name attachments, so another device shows such a message as
  its text alone.
- Claude Code keeps waiting messages in memory: a gateway or pod restart loses
  them.
- An Edit or a Retry never waits; it is refused while the Agent works.

## Fixture

Use fixture mode to evaluate layout, localization, keyboard flow, rich output, and deterministic Activity behavior without a backend. Fixture state is not durable and deliberately excludes Agent creation.

## Hermes

Hermes owns profiles, Sessions, authentication, speech providers, tools, and persistence. AOS connects directly to the native HTTP/WebSocket API over the server adapter; the browser sees ACP v2. Native active-turn steering records a visible user correction and can fall back to Hermes's provider queue. Profile visibility, Session rename, pin, archive, and delete are native, and goal, loop, heartbeat, and background-process status arrive as live notices in the conversation. Each profile that registers the `aos-ui` MCP server gains its chart, map, stats, and file-view App views; an assistant `MEDIA:` line also publishes an Artifact. A profile whose `ui_meta.aos.role` is `creator` stays out of the roster and offers **New Agent**: the gateway passes that mark through unread, and AOS reads it. The creator creates profiles with the `hermes` CLI. Hermes keeps no MCP App views, so the gateway reads them itself from the profile's Streamable HTTP servers, `aos-ui` included, so the gateway must reach each server's registered URL, or the URL configured for it under `mcpApps.fallback`: servers without auth, or with headers configured there; a stdio or other authenticated server shows the textual details. See [Run Hermes](runtimes/hermes.md).

## OpenClaw

The OpenClaw adapter uses the authenticated, negotiated Gateway connection for provider-owned catalog, Session/history, run, interaction, attachment, model, and context operations. It does not expose the Gateway to browsers or infer native mutations that the pinned protocol does not prove. Session creation is available. The gateway enables the operator-registered `aos-ui` MCP server per Session, which requires `operator.admin`; its charts, maps, stats, and file views are App views and need `mcp.apps.enabled: true`. An MCP App's file is read through the Control UI media route, which OpenClaw confines to its workspace; guests receive no file addresses. OpenClaw's own native media is read through `artifacts.download` and appears after a reload. MCP Apps are native: the gateway opens a view through `mcp.app.view` and relays its requests through `mcp.app.callTool` and `mcp.app.readResource` while the Gateway has `mcp.apps.enabled: true`. Sessions can be renamed, pinned, archived, deleted, and marked unread/read natively. Todos, Activity, edit/regenerate, and steering remain unavailable. Read state is available when the OpenClaw server advertises `session-unread-ack-contract`. Voice becomes available through the gateway `voice` configuration. See [Run OpenClaw](runtimes/openclaw.md).

## OpenCode

OpenCode owns Agent definitions, Sessions, execution, provider credentials, worktree, and persistence. The gateway attaches to its authenticated server using a fixed directory and server-side Basic authentication. AOS reads the catalog and session model choices, creates, renames, archives, and deletes Sessions, and projects durable runs, questions, permissions, attachments, Stop, and reconnect. Session Todos are read from OpenCode's native Todo list and its `todowrite` tool. The launcher registers the `aos-ui` MCP server, but OpenCode's v2 session engine does not expose MCP tools at the pinned 1.19.0, so the tools are not callable through AOS yet and `present_artifact` is unavailable. MCP Apps use the gateway fallback for remote servers without headers or OAuth, or with headers configured under `mcpApps.fallback`; OpenCode stores only a tool's text output, so a view receives a text-only result. OpenCode has no native pin flag, so AOS keeps a Session's pin under one AOS-owned key in its native `metadata`. AOS intentionally does not invent catalog mutation, Activity, context accounting, edit/regenerate, or steering semantics. Voice becomes available through the gateway `voice` configuration. See [Run OpenCode](runtimes/opencode.md).
