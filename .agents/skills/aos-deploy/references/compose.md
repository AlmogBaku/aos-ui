# The maintainer's Compose deployment

This is the maintainer's own deployment tooling, not part of AOS. AOS ships two
programs and their images: the aos-ui web server (`bun run web:serve`,
`Dockerfile` target `web`, plus the `tools-mcp` target) and the harness-gw
gateway (`ghcr.io/almogbaku/harness-gw`). `docs/deployment.md` describes what
each listens on and needs. The files here are one way to run them, with
Docker Compose, on one host.

## Files and paths

Everything lives in `.agents/skills/aos-deploy/compose/`:

| File | Role |
| --- | --- |
| `compose.yaml` | Base: the `web` and `tools-mcp` services, fixture mode alone |
| `compose.hermes.yaml`, `compose.openclaw.yaml`, `compose.opencode.yaml` | Harness overlays: the gateway and the guest listener; exactly one |
| `compose.push.yaml` | Push state directory and VAPID/APNs key mounts |
| `compose.tailscale.yaml` | The gateway's embedded Tailscale node: state directory and auth key |
| `compose.operator-only.yaml` | Drops the guest ports when the gateway has no `guest` block |
| `compose.host.yaml`, `compose.host.opencode.yaml` | Host networking |
| `runtime-config.*.json` | The public runtime configuration each shape mounts by default |
| `.env.example` | Every variable these files read, with its default |
| `setup-push.sh` | One-time Web Push setup on the host |
| `systemd/aos-ui.service.template` | The systemd unit; see [systemd.md](systemd.md) |

**Path rule.** Compose resolves every relative path in every file against the
project directory, which is the directory of the first `-f` file unless
`--project-directory` names another. These files keep that directory as
`compose/` itself: build contexts are `../../../..` (the checkout root, where
`Dockerfile` lives, under the root `.dockerignore`), and the default runtime
configuration files are `./runtime-config.*.json`. `Dockerfile.opencode` sits
here in `compose/`; the OpenCode overlay names it from the checkout root.
So run every command from `compose/`, or pass
`--project-directory <checkout>/.agents/skills/aos-deploy/compose` as the
systemd unit does. Compose reads `.env` from the project directory too: copy
`.env.example` to `compose/.env`, or pass `--env-file`. A relative path you set
yourself, such as `AOS_UI_RUNTIME_CONFIG_FILE`, resolves against `compose/`;
prefer absolute paths for anything outside it.

## Ports and bind variables

| Port                                 | Host port (default) | Bind variable (default `127.0.0.1`) | Container        |
| ------------------------------------ | ------------------- | ----------------------------------- | ---------------- |
| Operator web app                     | `3000`              | `AOS_UI_BIND_ADDRESS`               | `web:4200`       |
| Operator gateway (direct port)       | `4100`              | `AOS_UI_BIND_ADDRESS`               | `gateway:4100`   |
| Guest web app                        | `3001`              | `AOS_UI_GUEST_BIND_ADDRESS`         | `web:4201`       |
| Guest gateway (direct port)          | `4101`              | `AOS_UI_GUEST_BIND_ADDRESS`         | `gateway:4101`   |
| MCP App sandbox (neither listener's) | `3002`              | `AOS_UI_SANDBOX_BIND_ADDRESS`       | `web:4200`       |
| `tools-mcp` (always loopback)        | `4110`              | none                                | `tools-mcp:4110` |

The host ports are `AOS_UI_WEB_PUBLISHED_PORT`, `AOS_UI_GATEWAY_PUBLISHED_PORT`,
`AOS_UI_GUEST_PUBLISHED_PORT`, `AOS_UI_GATEWAY_GUEST_PUBLISHED_PORT`,
`AOS_UI_SANDBOX_PUBLISHED_PORT`, and `AOS_UI_TOOLS_MCP_PORT`. Setting the guest
bind address never opens an operator port. Widen `AOS_UI_SANDBOX_BIND_ADDRESS`
only to make the sandbox public; set `AOS_UI_BIND_ADDRESS` or
`AOS_UI_GUEST_BIND_ADDRESS` only when another host, such as a reverse proxy,
must connect. The operator direct port has no authentication: a wider operator
bind is a trusted-private-network deployment.

Other variables: `AOS_UI_HOST_UID`/`AOS_UI_HOST_GID` (default `1000`, the
numeric owner of the mounted secret files; the gateway runs as this user),
`HARNESS_GW_IMAGE` (default `ghcr.io/almogbaku/harness-gw:1.1.0`), and
`HARNESS_GW_CONFIG_FILE` (required by a harness overlay: the host path of the
private gateway configuration). Each harness overlay requires its secret-file
variables, such as `HARNESS_GW_HERMES_TOKEN_FILE` and
`HARNESS_GW_GUEST_INVITE_SIGNING_KEY_FILE`.

### Origin defaults

A harness overlay opens the guest listener and lists both listeners' loopback
origins:

| Variable | Default (ports 3000, 3001, 3002) | Under host networking |
| --- | --- | --- |
| `AOS_UI_PUBLIC_ORIGIN` | `http://localhost:3000,http://127.0.0.1:3000,http://localhost:3001,http://127.0.0.1:3001` | `http://127.0.0.1:4200,http://localhost:4200,http://127.0.0.1:4201,http://localhost:4201` |
| `AOS_UI_MCP_APP_SANDBOX_ORIGIN` | `http://sandbox.localhost:3002` | `http://sandbox.localhost:4200` |

Without a harness overlay, or with `compose.operator-only.yaml`,
`AOS_UI_PUBLIC_ORIGIN` defaults to the operator's two loopback origins alone.
On loopback, a stable-origins wildcard names the sandbox port, such as
`http://*.mcp-apps.localhost:3002`.

### Tools MCP server

`tools-mcp` gets the same `AOS_UI_PUBLIC_ORIGIN` as `web`. The bridged harness
overlays default `AOS_UI_TOOLS_MCP_UPSTREAMS` to the loopback origins mapped to
`http://gateway:4100` (operator) and `http://gateway:4101` (guest); host
networking maps them to `http://127.0.0.1:4100` and `http://127.0.0.1:4101`;
`compose.yaml` alone maps none. Whenever the origins are not those, set it in
`.env`:

```bash
AOS_UI_TOOLS_MCP_UPSTREAMS=https://agents.example.com=http://gateway:4100,https://guests.example.com=http://gateway:4101,https://aos.tail1234.ts.net=http://gateway:4100,https://aos.tail1234.ts.net:10000=http://gateway:4101
```

`AOS_UI_TOOLS_MCP_URL` defaults to `http://tools-mcp:4110/mcp` under the Hermes
and OpenCode overlays, `http://127.0.0.1:4110/mcp` under the base and OpenClaw
setups and host networking. The gateway configuration's
`mcpApps.fallback.servers.aos-ui.url` names `http://tools-mcp:4110/mcp` in the
bridged shapes; drop that override under host networking.

## Run

From `compose/`:

```bash
cp .env.example .env
# Fixture mode, no gateway:
docker compose up --build

# Hermes:
AOS_UI_RUNTIME_CONFIG_FILE=./runtime-config.hermes.json \
HARNESS_GW_CONFIG_FILE=/absolute/private/path/harness-gw.yaml \
HARNESS_GW_HERMES_TOKEN_FILE=/absolute/private/path/hermes-token \
HARNESS_GW_GUEST_INVITE_SIGNING_KEY_FILE=/absolute/private/path/guest-invite-signing-key \
  docker compose -f compose.yaml -f compose.hermes.yaml up --build

# OpenClaw:
HARNESS_GW_CONFIG_FILE=/absolute/private/path/harness-gw.openclaw.yaml \
HARNESS_GW_OPENCLAW_DEVICE_IDENTITY_FILE=/absolute/private/path/openclaw-device-identity \
HARNESS_GW_OPENCLAW_DEVICE_TOKEN_FILE=/absolute/private/path/openclaw-device-token \
HARNESS_GW_GUEST_INVITE_SIGNING_KEY_FILE=/absolute/private/path/guest-invite-signing-key \
  docker compose -f compose.yaml -f compose.openclaw.yaml up --build

# OpenCode, started beside the gateway:
HARNESS_GW_CONFIG_FILE=/absolute/private/path/harness-gw.opencode.yaml \
HARNESS_GW_OPENCODE_PASSWORD_FILE=/absolute/private/path/opencode-password \
HARNESS_GW_GUEST_INVITE_SIGNING_KEY_FILE=/absolute/private/path/guest-invite-signing-key \
AOS_UI_OPENCODE_WORKTREE=/absolute/path/to/external-worktree \
  docker compose -f compose.yaml -f compose.opencode.yaml up --build
```

`.env.example` selects `./runtime-config.fixture.json`; every non-fixture run
sets `AOS_UI_RUNTIME_CONFIG_FILE`. Liveness:
`curl --fail --silent http://127.0.0.1:3000/healthz` (web) and
`curl --fail --silent http://127.0.0.1:4100/api/v1/healthz` (gateway).

- **Hermes.** Start the gateway configuration from harness-gw's
  `examples/config.hermes.example.yaml`. On Linux set `AOS_UI_HOST_UID` and
  `AOS_UI_HOST_GID` to the numeric owner of the secret files: local Compose
  bind-mounts secrets and ignores the long-form ownership fields. The
  configuration file is bind-mounted the same way, so it must be owned by
  `AOS_UI_HOST_UID` at `0600` or `0640`, or by root at `0644`, and never group-
  or world-writable (`stat -c '%U %a' <file>` before every start or reload).
- **OpenClaw.** harness-gw's example uses `ws://host.docker.internal:18789` for
  a host Gateway; the overlay maps that name to Docker's host gateway.
- **OpenCode.** The overlay builds `compose/Dockerfile.opencode`, mounts the worktree at
  `/workspace`, keeps port `4096` internal, waits for a healthy `tools-mcp`, and
  registers it through `AOS_UI_TOOLS_MCP_URL=http://tools-mcp:4110/mcp`. The
  gateway uses the `opencode:4096` service address. `AOS_UI_AWS_CONFIG_DIR`
  overrides the mounted AWS directory (default `$HOME/.aws`). State lives in the
  worktree and the `opencode-data` named volume.

### Without the guest listener

Remove the gateway configuration's `guest` block and add
`-f compose.operator-only.yaml` after the harness overlay: it publishes neither
guest port, turns off the web server's guest listener, and defaults the origins
to the operator's. Under host networking, `compose.host.yaml` comes after it
and lists the guest port again; set `AOS_UI_PUBLIC_ORIGIN` to the operator's
origins there. The guest invitation signing-key file is still required.

### Tailscale

Add `-f compose.tailscale.yaml` after the harness overlay (after
`compose.push.yaml`, before `compose.host.yaml`) with
`HARNESS_GW_TAILSCALE_STATE_DIR` and `HARNESS_GW_TAILSCALE_AUTH_KEY_FILE`. It
mounts the key as the secret `tailscale-auth-key` and bind-mounts the state
directory at `/var/lib/harness-gw/tailscale`; the directory must exist, be
owned by `AOS_UI_HOST_UID`, and survive restarts. Everything else is the
gateway configuration's `tailscale` block. Its web upstreams are
`http://web:4200` and `http://web:4201` in the bridged shapes, and
`http://127.0.0.1:4200` and `http://127.0.0.1:4201` under host networking.

### Host networking

`compose.host.yaml` runs every service on the host network, bound to loopback:
the gateway on `4100` and `4101`, the web server on `4200` and `4201` (`4200`
also answers the sandbox), and `tools-mcp` on `4110`. Add it after exactly one
harness overlay, and after `compose.push.yaml` and `compose.tailscale.yaml`;
with OpenCode, add `compose.host.opencode.yaml` after it (OpenCode then listens
on `127.0.0.1:4096`). Published-port and bind variables have no effect. The
gateway configuration must list `127.0.0.1` as both listener hosts.

Use it when an exit node captures the Docker bridges (a Tailscale exit node's
table 52 routes `172.16.0.0/12` to the VPN, so bridged published ports hang),
or when the gateway must reach a Hermes on host loopback (Hermes rejects
`host.docker.internal` in its `Host` check).

> [!WARNING]
> **Accepted risk with Tailscale.** The gateway trusts the Tailscale identity
> headers only on its operator tailnet endpoint, an internal loopback port. In
> the bridged shapes that loopback is the gateway container's own; under host
> networking it is the host's, so every local process can reach it and claim
> any login, such as `operator:dana@example.com`. Accepted, because every local
> process already reaches the operator direct port as `operator`. Run no
> untrusted local processes on that host.

### Push

Add `-f compose.push.yaml` after the harness overlay with
`HARNESS_GW_PUSH_STATE_DIR`, `HARNESS_GW_PUSH_VAPID_PRIVATE_KEY_FILE`, and
`HARNESS_GW_PUSH_VAPID_SUBJECT`; the gateway configuration needs no `push`
block. APNs is optional: `HARNESS_GW_PUSH_APNS_PRIVATE_KEY_FILE`,
`HARNESS_GW_PUSH_APNS_KEY_ID`, `HARNESS_GW_PUSH_APNS_TEAM_ID`, and
`HARNESS_GW_PUSH_APNS_TOPIC` together or none. The state directory is a bind
mount, owned by the gateway user, because a named volume starts root-owned.

`setup-push.sh`, run as root from `compose/`, generates the VAPID key, creates
the state directory, and appends the three push variables plus
`AOS_UI_HOST_UID` and `AOS_UI_HOST_GID` to the env file, each only when missing:

```bash
sudo bash setup-push.sh \
  --key-file  /etc/aos-ui/secrets/vapid-private-key \
  --state-dir /var/lib/harness-gw/push \
  --env-file  /etc/aos-ui/aos-ui.env \
  --subject   "mailto:ops@example.com" \
  --uid       1002 \
  --gid       1002
```

### Voice provider key files

No overlay mounts them. Add an untracked `compose.override.yaml` in `compose/`
that declares each key file as a secret and mounts it into `gateway` at
`/run/secrets/<name>` with `AOS_UI_HOST_UID`/`AOS_UI_HOST_GID` ownership and
mode `0400`, then name those paths as the gateway configuration's `apiKeyFile`
values. The key value never goes in `.env`.

### Public configuration and shutdown

`web` mounts the file `AOS_UI_RUNTIME_CONFIG_FILE` names at
`/run/aos-ui/runtime-config.json`; change it and recreate `web`, no rebuild.
Stop with the same file set used to start, such as
`docker compose -f compose.yaml -f compose.opencode.yaml down`; add `-v` only
to delete named volumes.

## Validate changes

From `compose/`, with real or dummy file paths:

```bash
docker compose -f compose.yaml config --quiet
HARNESS_GW_CONFIG_FILE=/absolute/private/path/harness-gw.yaml \
  HARNESS_GW_HERMES_TOKEN_FILE=/absolute/private/path/hermes-token \
  HARNESS_GW_GUEST_INVITE_SIGNING_KEY_FILE=/absolute/private/path/guest-invite-signing-key \
  docker compose -f compose.yaml -f compose.hermes.yaml config --quiet
```

Repeat with `compose.push.yaml` (push variables), `compose.tailscale.yaml`
(Tailscale variables), `compose.host.yaml`, `compose.operator-only.yaml`, and
the OpenClaw and OpenCode overlays (`compose.host.opencode.yaml` after
`compose.host.yaml`). When container behavior changes, build the affected image
and smoke the web server's `/healthz`, the gateway's `/api/v1/healthz`, and one
ACP stream on the gateway's direct port.
