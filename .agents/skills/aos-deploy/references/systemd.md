# Systemd deployment reference

Use this reference after the operator chose systemd. The checked-in templates
are starting points, not host-independent commands. They are the maintainer's
own deployment tooling, not part of AOS; the Compose files and their path rule
are in [compose.md](compose.md).

## Private operator UI

Copy `compose/systemd/aos-ui.service.template` to `/etc/systemd/system/aos-ui.service`,
replacing `@AOS_HOST_NETWORK@` first, then `@AOS_CHECKOUT@` with the absolute
checkout path and `@AOS_RUNTIME@` with the selected runtime name (e.g. `hermes`,
`openclaw`, `opencode`). `@AOS_HOST_NETWORK@` becomes nothing for the bridged
shape, or `-f @AOS_CHECKOUT@/.agents/skills/aos-deploy/compose/compose.host.yaml` when the host needs host
networking (its exit-node routes capture the Docker bridge subnets, or Hermes
listens on host loopback); OpenCode then also needs
`-f @AOS_CHECKOUT@/.agents/skills/aos-deploy/compose/compose.host.opencode.yaml` after it. Add any other
`-f` in the same order in `ExecStart`, `ExecReload`, and `ExecStop`:
`compose.push.yaml` when push is enabled, `compose.tailscale.yaml` when a
listener is on the tailnet, and `compose.operator-only.yaml` when the
gateway has no guest listener go
between the harness overlay and that slot, each as an absolute path under
`@AOS_CHECKOUT@/.agents/skills/aos-deploy/compose`, and an optional host-owned overlay
such as `/etc/aos-ui/compose.service.yaml` goes last. The unit passes
`--project-directory` for that `compose/` directory, so every relative path in
the files resolves there. With
`compose.host.yaml`, nothing is published: the web server listens on
`127.0.0.1:4200` and `127.0.0.1:4201` itself (the MCP App sandbox on `4200`),
and the gateway configuration must list `127.0.0.1` as both listener hosts.
With Tailscale in that shape, the operator tailnet endpoint is on host
loopback, so every local process can reach it and claim any login: an
accepted risk to state to the operator. Set `AOS_UI_HOST_UID` and `AOS_UI_HOST_GID` in
`/etc/aos-ui/aos-ui.env` to match the host user the containers should run as; the
runtime overlays use these to set `user:` and volume ownership.
Bind the operator listener's published ports to loopback or an explicitly
trusted private interface. This service ships no reverse proxy: operators
reach the operator listener on the tailnet path or through the operator's own
private reverse proxy, and a public DNS host or guest proxy route belongs to
the operator's own reverse proxy or tunnel, never this service.

Check for an existing host runbook (an untracked operator-specific guide) before
planning any changes to services or configuration.

Validate before enabling:

```bash
systemd-analyze verify /etc/systemd/system/aos-ui.service
docker compose --project-directory /absolute/path/to/aos-ui/.agents/skills/aos-deploy/compose \
  -f /absolute/path/to/aos-ui/.agents/skills/aos-deploy/compose/compose.yaml \
  -f /absolute/path/to/aos-ui/.agents/skills/aos-deploy/compose/compose.<runtime>.yaml \
  config --quiet
```

When push and further overlays are active, validate with every file the unit uses, in its order:

```bash
docker compose --project-directory /absolute/path/to/aos-ui/.agents/skills/aos-deploy/compose \
  -f /absolute/path/to/aos-ui/.agents/skills/aos-deploy/compose/compose.yaml \
  -f /absolute/path/to/aos-ui/.agents/skills/aos-deploy/compose/compose.<runtime>.yaml \
  -f /absolute/path/to/aos-ui/.agents/skills/aos-deploy/compose/compose.push.yaml \
  -f /absolute/path/to/aos-ui/.agents/skills/aos-deploy/compose/compose.tailscale.yaml \
  -f /absolute/path/to/aos-ui/.agents/skills/aos-deploy/compose/compose.host.yaml \
  -f /etc/aos-ui/compose.service.yaml \
  config --quiet
```

Inspect both system and user units — review and dev gateways often run in user
scope:

```bash
systemctl list-units 'aos*'
systemctl --user list-units 'aos*'
```

Use the gateway's `readyz` (`/api/v1/readyz` on the operator listener's
direct port, `127.0.0.1:4100`) to confirm it is ready, not only `healthz`. The
web server's own `/healthz` (`127.0.0.1:3000`, or `4200` under host
networking) checks the web server.

## Gateway configuration and secrets

The service template runs this skill's Compose files, whose harness
overlay runs the harness-gw gateway image (`HARNESS_GW_IMAGE` overrides it).
Start from harness-gw's `examples/config.<runtime>.example.yaml` (summarized in
`docs/configuration.md`), store the host copy outside the checkout as a YAML
file, and point `HARNESS_GW_CONFIG_FILE` at that absolute path from
`/etc/aos-ui/aos-ui.env`. The file must be owned by the gateway user
(`AOS_UI_HOST_UID`) or by root and must not be group- or world-writable; a file
left at mode `0664` by `umask 002` fails startup. The `invite` command requires
`--config` or `HARNESS_GW_CONFIG_FILE`; it never discovers a path. The same
configuration defines the distinct operator and optional guest listeners, their
browser origins, and the one runtime.

Set the Compose secret-file variables for the Hermes token and guest invitation
signing key (`HARNESS_GW_HERMES_TOKEN_FILE` and
`HARNESS_GW_GUEST_INVITE_SIGNING_KEY_FILE`, the `compose.hermes.yaml` secrets
block), and, with `compose.tailscale.yaml`, `HARNESS_GW_TAILSCALE_STATE_DIR`
and `HARNESS_GW_TAILSCALE_AUTH_KEY_FILE`. For push, also add
`HARNESS_GW_PUSH_VAPID_SUBJECT` (a `mailto:` or `https:` contact URL) to
`/etc/aos-ui/aos-ui.env`; `compose/setup-push.sh` appends the three push
variables plus `AOS_UI_HOST_UID` and `AOS_UI_HOST_GID`, each only when missing,
when run with `--subject`. After the script succeeds, insert
`-f @AOS_CHECKOUT@/.agents/skills/aos-deploy/compose/compose.push.yaml` after the runtime overlay in `ExecStart`,
`ExecReload`, and `ExecStop`, then run
`systemctl daemon-reload && systemctl reload aos-ui`. APNs is optional: set
`HARNESS_GW_PUSH_APNS_PRIVATE_KEY_FILE`, `HARNESS_GW_PUSH_APNS_KEY_ID`,
`HARNESS_GW_PUSH_APNS_TEAM_ID`, and `HARNESS_GW_PUSH_APNS_TOPIC` together or
not at all. Create and protect those files with the
host's documented secret-management workflow. If encrypted credentials are
unavailable, use root-owned mode-0600 files mounted as Compose secrets; do not
put secret values in a world-readable unit, `.env`, shell profile, gateway
configuration file, or browser runtime JSON.

Published ports are commonly overridden in a host overlay; the operator
listener's ports remain loopback-only regardless. A public reverse proxy points
only at the guest listener's two ports, published with
`AOS_UI_GUEST_BIND_ADDRESS`, `AOS_UI_GUEST_PUBLISHED_PORT` and
`AOS_UI_GATEWAY_GUEST_PUBLISHED_PORT` (or `127.0.0.1:4201` and
`127.0.0.1:4101` under `compose.host.yaml`), and, for the MCP App
sandbox address and any stable hosts, at the sandbox port, published with
`AOS_UI_SANDBOX_BIND_ADDRESS` and `AOS_UI_SANDBOX_PUBLISHED_PORT` (or
`127.0.0.1:4200`); it never points at an operator port or the native runtime
port.

## Reverse proxy and optional Cloudflare Tunnel

Route the guest hostname to the guest listener only: `/api/v1` to the
gateway's guest port and everything else to the web server's guest port, which
answers 404 for `/auth` and every other path it does not serve; the gateway
answers 404 for operator-only routes and 421 for a `Host` it does not serve.
Keep the `Host` and `Origin` headers. Configure a separate guest virtual host
so an unmatched route cannot fall through to a private AOS or native runtime
host.

If the operator explicitly selected Cloudflare Tunnel, its ingress hostnames
may point only to the loopback guest ports, for the guest name (`/api/v1` to
the gateway's, the rest to the web app's), and to the loopback sandbox port,
for the MCP App sandbox name. Do not add `/hermes`, `/auth`, an operator port,
or the native runtime as tunnel ingress services.
DNS/tunnel credentials are operator-managed external state and require
confirmation before changing.

Verify unauthenticated `GET /api/v1/runtime` returns `401` through the guest
host and `POST /api/v1/guest-invitations` returns `404` there. Confirm the
guest host never reaches the operator listener and neither host proxies native
runtime routes.

## Tools MCP server and Hermes skills

The unit's Compose stack includes the `tools-mcp` service, so `ExecReload`
rebuilds and restarts it with the rest of the stack. Check it after a reload
with `curl --fail http://127.0.0.1:4110/health` (or the configured
`AOS_UI_TOOLS_MCP_PORT`); it stays on loopback whatever the operator bind.

Each Hermes profile that uses the tools registers
`http://127.0.0.1:4110/mcp` as `aos-ui` under `mcp_servers` in its own
`config.yaml`; `hermes -p PROFILE mcp test aos-ui` confirms it. The gateway
reads the chart, map, and stats views itself; from its container it uses
`mcpApps.fallback.servers.aos-ui.url: http://tools-mcp:4110/mcp` in the gateway
config instead of that loopback URL (under `compose.host.yaml` the
loopback URL works, and `tools-mcp` does not resolve). Restarting the
AOS unit does not require restarting Hermes. Skills are plain directories:
copy `shared/invite-link` or `shared/agent-creator` into the profile's
`skills/`, or list the checkout's `shared/` under `skills.external_dirs`, and
restart the managed Hermes gateway so its skills index reloads.
