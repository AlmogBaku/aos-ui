// @vitest-environment node
import { readdir, readFile } from "node:fs/promises"
import { join } from "node:path"
import { expect, it } from "vitest"

const CAPABILITIES = join("src-tauri", "capabilities")

/**
 * Every permission each window's page holds, and nothing else
 * (docs/native-app.md, "Security shape"). A permission added to a capability
 * is a change to what the page can do, so it changes this list in the same
 * commit and is reviewed as one.
 */
const GRANTED: Record<string, { windows: string[]; permissions: unknown[] }> = {
  main: {
    windows: ["main"],
    permissions: [
      "core:event:default",
      "core:app:allow-set-app-theme",
      "core:window:allow-start-dragging",
      "core:window:allow-internal-toggle-maximize",
      "allow-shell-status",
      "allow-connect",
      "allow-forget-address",
      "allow-socket-open",
      "allow-socket-send",
      "allow-socket-close",
      "allow-save-file",
      "allow-update-check",
      "allow-update-install",
      "allow-tailscale-start",
      "allow-tailscale-status",
      "allow-tailscale-device-servers",
      "allow-tailscale-sign-out",
      "allow-tailscale-sign-in-open",
      "allow-tailscale-sign-in-close",
      "allow-tailscale-node-name",
      "allow-tailscale-set-node-name",
      "allow-settings-open",
      "allow-mac-access-status",
      "allow-mac-access-set",
      "allow-mac-access-permit",
      "allow-approvals-macs",
      "allow-approvals-pair",
      "allow-approvals-remove",
      "allow-approvals-questions",
      "allow-approvals-answer",
      "allow-tilt-start",
      "allow-tilt-stop",
      "haptics:allow-impact-feedback",
      "haptics:allow-notification-feedback",
      "haptics:allow-selection-feedback",
      "deep-link:allow-get-current",
      "notifications:allow-is-permission-granted",
      "notifications:allow-request-permission",
      "notifications:allow-register-for-push-notifications",
      "notifications:allow-set-click-listener-active",
      "notifications:allow-register-listener",
      "notifications:allow-remove-listener",
      {
        identifier: "opener:allow-open-url",
        allow: [
          { url: "https://*" },
          {
            url: "x-apple.systempreferences:com.apple.Notifications-Settings.extension",
          },
          { url: "app-settings:" },
        ],
      },
    ],
  },
  settings: {
    windows: ["settings"],
    permissions: [
      "allow-shell-status",
      "allow-forget-address",
      "allow-tailscale-sign-out",
      "allow-tailscale-node-name",
      "allow-tailscale-set-node-name",
      "allow-socket-open",
      "allow-socket-send",
      "allow-socket-close",
      "allow-update-check",
      "allow-update-install",
      "allow-update-set-automatic",
      "allow-mac-access-status",
      "allow-mac-access-set",
      "allow-mac-access-set-hours",
      "allow-mac-access-permit",
      "allow-mac-access-invite",
      "allow-mac-access-disconnect",
      "allow-mac-access-pair",
      "allow-mac-access-unpair",
      "allow-settings-close",
      "core:window:allow-start-dragging",
      "core:event:allow-emit-to",
      "core:event:allow-listen",
      "core:event:allow-unlisten",
      "notifications:allow-is-permission-granted",
      "notifications:allow-request-permission",
      {
        identifier: "opener:allow-open-url",
        allow: [
          {
            url: "x-apple.systempreferences:com.apple.Notifications-Settings.extension",
          },
        ],
      },
    ],
  },
}

async function capabilities() {
  const files = (await readdir(CAPABILITIES)).filter((name) =>
    name.endsWith(".json")
  )
  return Promise.all(
    files.map(
      async (name) =>
        JSON.parse(await readFile(join(CAPABILITIES, name), "utf8")) as {
          identifier: string
          local?: boolean
          remote?: unknown
          windows: string[]
          permissions: unknown[]
        }
    )
  )
}

it("grants each window exactly its listed permissions, to local content only", async () => {
  const found = await capabilities()
  expect(found.map(({ identifier }) => identifier).sort()).toEqual(
    Object.keys(GRANTED).sort()
  )
  for (const capability of found) {
    expect(capability.local, capability.identifier).toBe(true)
    expect(capability.remote, capability.identifier).toBeUndefined()
    expect({
      windows: capability.windows,
      permissions: capability.permissions,
    }).toEqual(GRANTED[capability.identifier])
  }
})
