import { acpSocketUrl } from "@harness-gw/sdk"
import { HGW_ACP_PATH } from "@harness-gw/sdk/protocol"

import { currentHost } from "@/host"

/**
 * Where this page's ACP socket goes: the page's own origin in a browser,
 * with the browser's `WebSocket`; the stored deployment in the app, through
 * the shell.
 */
export function gatewaySocket() {
  const host = currentHost()
  if (host.kind === "browser")
    return { url: acpSocketUrl(HGW_ACP_PATH, globalThis.location.href) }
  const origin = host.deploymentOrigin()
  if (origin === null) throw new Error("No deployment address is stored")
  return {
    url: acpSocketUrl(HGW_ACP_PATH, origin),
    socketConstructor: host.socketConstructor(),
  }
}

/** How the operator workspace names itself on its ACP connection. */
export const OPERATOR_CLIENT_INFO = { name: "aos-ui", version: "1" }
