<div align="center">

<img src="public/logo-adaptive.svg" alt="AOS logo" width="76" />

# AOS UI

**A UI for personal agent harnesses serving real business use cases—and the companion to the [AOS kit](https://github.com/AlmogBaku/aos).**

[Get started](docs/getting-started.md) · [Choose a runtime](docs/runtime-capabilities.md) · [Deploy AOS](docs/deployment.md) · [Operator docs](docs/README.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/aos-workspace-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/aos-workspace-light.png">
  <img alt="AOS workspace: an executive-assistant Agent answers a Q1 planning request with a subagent result, an interactive investment chart, a downloadable brief, and a recommendation, beside the Agent roster, Session tabs, and the Agent's open Sessions and History" src="docs/assets/aos-workspace-light.png">
</picture>

</div>

Most agent harnesses present a coding-agent interface. AOS UI gives your personal harness a workspace for business use cases: an accountant, executive assistant, marketing agent, ghostwriter, product partner, hiring agent, or any other role you configure. It keeps their Agents and Sessions in one place without losing ownership, execution state, or pending work.

AOS UI complements the [AOS kit](https://github.com/AlmogBaku/aos), which packages installable capabilities for a separately operated agent harness. The browser talks to the [harness-gw](https://github.com/AlmogBaku/harness-gw) gateway; the selected native runtime keeps control of execution, credentials, Agent definitions, and durable history.

## What AOS provides

- Agent and Session navigation with provider-verified ownership, Session tabs,
  and pinned Sessions that always stay open
- Streaming chat, Stop, active-turn steering, questions, approvals, and
  attachments where the selected runtime supports them
- Messages sent while the Agent works wait in the runtime's own queue, shown on
  every device: remove them, steer with them, or take them back to edit where the
  runtime allows it
- Session rename, pin, archive, and delete with provider-owned read state
- Model and reasoning-effort selection with a context-window gauge where the
  runtime supports them
- Runtime notices in the thread (for example Hermes goals, loops, heartbeats,
  and background processes), a reconnecting notice while the connection
  recovers, and the platform each Session came from
- Inline image, audio, and video Artifacts; conversation search; slash-command
  suggestions; questions answered from the composer with a free-text "Other";
  deep links to any Session
- Session-scoped Todos
- Safe, inspectable rich output including charts, maps, Mermaid, published
  Artifacts, and sandboxed MCP Apps
- A tools MCP server (`bun run tools-mcp:serve`) that gives any
  harness the `render_chart`, `render_map`, and `render_stats` MCP Apps and
  `present_artifact`, which shows a file in a live card with PDF rendering,
  image preview, text view, and sandboxed HTML — with pip, download, and refresh;
  with `AOS_UI_TOOLS_MCP_DATA_DIR` set, it keeps comment threads on Markdown,
  HTML, code, CSV, spreadsheet, PDF, and Word Artifacts, which whoever can open
  a file's view reads and writes
- Agent icons and visibility management, and `New Agent` creation through a
  hidden Hermes creator profile where one is configured
- Activity history, opt-in browser notifications, optional Web Push, and an
  installable app window
- English LTR and Hebrew RTL layouts with keyboard-first navigation and a
  command palette
- Optional voice controls (microphone transcription and read-aloud) and restricted guest invitations

The browser has one real runtime: the harness-gw gateway, a separate project
that puts one native runtime behind ACP v2. Through the gateway's published
browser client, [`@harness-gw/sdk`](https://www.npmjs.com/package/@harness-gw/sdk),
the browser speaks ACP over a single WebSocket per tab, and uses its `/api/v1` HTTP API only
for bytes (attachments, Artifacts, audio) and discovery. Hermes is AOS's
primary and first-supported harness. The gateway can also attach to OpenClaw
or OpenCode, which is documented last as the newest attachment path. There is
no browser-direct provider mode.

## Quick start

AOS UI is not an agent harness, and it does not include the gateway. Run the
harness-gw gateway against an authenticated harness separately.

### Prerequisites

- An independently operated Hermes, OpenClaw, or OpenCode runtime, plus that runtime's private credentials
- [Bun](https://bun.sh/)
- [Docker](https://docs.docker.com/get-docker/), to run the published
  [harness-gw](https://github.com/AlmogBaku/harness-gw) image for anything
  beyond the fixture preview
- A current desktop browser

Install AOS UI:

```bash
git clone https://github.com/AlmogBaku/aos-ui.git
cd aos-ui
bun install
```

For local development against a real runtime (the browser supports only `aos`
and explicit `fixture` mode):

```bash
# Terminal 1: the gateway, from a private copy of its example config for the
# selected runtime (examples/config.<runtime>.example.yaml in harness-gw)
docker run --rm -p 127.0.0.1:4100:4100 \
  -v /absolute/private/path/config.yaml:/run/harness-gw/config.yaml:ro \
  -v /absolute/private/path/hermes-token:/run/secrets/hermes-token:ro \
  ghcr.io/almogbaku/harness-gw:1.1.0 \
  serve --config /run/harness-gw/config.yaml

# Terminal 2, in this checkout
AOS_UI_RUNTIME_MODE=aos \
AOS_UI_GATEWAY_TARGET=http://127.0.0.1:4100 \
  bun run dev
```

Open <http://localhost:3000>. Vite forwards only `/api/v1` to the gateway,
which owns provider credentials and all native communication. In the private
gateway config, use `http://localhost:3000` as the public origin and point the
runtime at the selected native server. Run `config check` in place of `serve`
first to validate the file and every secret file it names. See [the runtime guides](docs/runtime-capabilities.md)
and the harness-gw [README](https://github.com/AlmogBaku/harness-gw#readme);
runtime selection is server-side, not a browser runtime mode.

### Preview without a harness

Fixture mode is an optional, backend-free preview of the interface. It is not a substitute for the gateway:

```bash
AOS_UI_RUNTIME_MODE=fixture bun run dev
```

The fixture is deterministic and cannot create or modify native Agents. Continue with the [guided workspace tour](docs/getting-started.md).

## Deployment

AOS runs as two programs, each with its own image, listeners, and ports. How
you run them is your choice; AOS ships no Compose file, service unit, or
reverse proxy.

- **The aos-ui web server** (`bun run web:serve`, or the `Dockerfile`'s `web`
  target) serves the built app (`bun run build`), `/runtime-config.json`, the
  MCP App sandbox page, and the `/healthz` liveness check. Its operator
  listener is `AOS_UI_WEB_HOST`/`AOS_UI_WEB_PORT` (default `127.0.0.1:3000`),
  which also answers the sandbox address; its guest listener runs only when
  `AOS_UI_GUEST_WEB_PORT` is set. Runtime selection comes from the file
  `AOS_UI_RUNTIME_CONFIG_FILE` names, so operators can switch between the
  gateway and explicit fixture mode without rebuilding the frontend.
- **The [harness-gw](https://github.com/AlmogBaku/harness-gw) gateway** answers
  `/api/v1` on its operator and guest listeners, as its own
  [configuration](https://github.com/AlmogBaku/harness-gw/blob/main/docs/configuration.md)
  defines them.

This repository also ships the tools MCP server
(`bun run tools-mcp:serve`, or the `tools-mcp` target, on `127.0.0.1:4110`);
register `http://127.0.0.1:4110/mcp` with your harness as described in its
runtime guide.

**Fixture mode** needs only the web server. **`aos` mode** needs `/api/v1` and
the app on one browser origin per listener: either a listener on the tailnet,
where the gateway's embedded Tailscale node joins them with Serve (harness-gw's
[Tailscale guide](https://github.com/AlmogBaku/harness-gw/blob/main/docs/tailscale.md)),
or your own reverse proxy in front of the direct ports.
[Deployment](docs/deployment.md#example-topology) describes one example
topology using both.

MCP App views load from a sandbox origin, an address whose origin differs from
every page's, as the MCP Apps spec requires; one serves both listeners. The web
server refuses to start without `AOS_UI_PUBLIC_ORIGIN`, every origin people
open AOS UI at, operator and guest alike, and `AOS_UI_MCP_APP_SANDBOX_ORIGIN`,
such as `https://mcp-apps.example.com`. All page origins sit on the same side
of loopback: a loopback operator origin beside a public guest origin is
unsupported with one shared sandbox. See
[MCP App sandbox origins](docs/deployment.md#mcp-app-sandbox-origins). For
Apps that need a fixed origin of their own, `AOS_UI_MCP_APP_STABLE_ORIGINS`,
such as `https://*.mcp-apps.example.com`, is an optional opt-in; see
[Stable origins](docs/deployment.md#stable-origins-optional).

For a local fixture preview of the production server:

```bash
bun run build
echo '{"mode":"fixture"}' > /tmp/runtime-config.json
AOS_UI_STATIC_ROOT=./dist \
AOS_UI_RUNTIME_CONFIG_FILE=/tmp/runtime-config.json \
AOS_UI_PUBLIC_ORIGIN=http://localhost:3000,http://127.0.0.1:3000 \
AOS_UI_MCP_APP_SANDBOX_ORIGIN=http://sandbox.localhost:3000 \
  bun run web:serve
```

> [!IMPORTANT]
> The gateway's operator listener's direct port has no application login:
> anyone who can reach it can operate every visible Agent and Session as the
> shared `operator`. Keep it on loopback or a trusted private network, behind
> your own TLS and access-control layer; on the tailnet path, Tailscale
> identifies each operator instead.

> [!NOTE]
> An empty `{}` runtime configuration fails the strict schema; every
> non-fixture deployment uses `{"mode":"aos"}`. The gateway's readiness
> endpoint `/api/v1/readyz` returns 503 until the runtime is reachable.

See [Deployment](docs/deployment.md) for listeners, networking, health checks,
and persistence.

## Native app

AOS UI also builds as a Tauri 2 app for macOS and iOS that connects to one
AOS deployment, entered on first launch. Building it needs Xcode and Rust as
well as Bun. See [Native app](docs/native-app.md) for requirements, your own
bundle identity, iOS simulator builds, and how the app connects:

```bash
bun run app:mac        # macOS bundle in src-tauri/target/release/bundle/macos/
bun run app:mac:dev    # run the macOS app from source
bun run app:ios:init   # generate the iOS project in src-tauri/gen/apple
bun run app:ios:dev    # tauri ios dev; the guide builds for the simulator instead
bun run build:app      # the bundled UI alone; app:mac and both dev commands run it
```

## Documentation

| Goal                                      | Guide                                            |
| ----------------------------------------- | ------------------------------------------------ |
| Learn the workspace                       | [Getting started](docs/getting-started.md)       |
| Operate Agents and Sessions               | [Using AOS](docs/using-aos.md)                   |
| Configure a deployment                    | [Configuration reference](docs/configuration.md) |
| Resolve a problem                         | [Troubleshooting](docs/troubleshooting.md)       |
| Understand ownership and trust boundaries | [Architecture](docs/architecture.md)             |
| Build and connect the macOS or iOS app    | [Native app](docs/native-app.md)                 |

The [operator documentation index](docs/README.md) lists every maintained guide.

## Verify a checkout

```bash
bun run test
bun run test:gate
bun run typecheck
bun run lint
bun run build
```

GitHub Actions runs these, `format:check`, and the native shell's checks on
every pull request ([Continuous integration](docs/native-app.md#continuous-integration)).

For UI, locale, runtime-composition, or browser-behavior changes:

```bash
bun run test:e2e
```

Additional checks are documented beside the runtime or deployment they cover.
