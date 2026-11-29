import { HgwRemoteClient, type HgwRemoteClientOptions } from "@harness-gw/sdk"

import { currentHost } from "@/host"

/**
 * The gateway's REST client for this page. An MCP App view fetches its files
 * with relative addresses that resolve against the deployment's origin: the
 * page's own in a browser, the stored one in the app, whose requests all go
 * through the shell's http plugin.
 */
export function createGatewayClient(
  options: Omit<HgwRemoteClientOptions, "origin"> = {}
) {
  const host = currentHost()
  if (host.kind === "browser")
    return new HgwRemoteClient({ ...options, origin: host.deploymentOrigin() })
  const origin = host.deploymentOrigin()
  if (origin === null) throw new Error("No deployment address is stored")
  return new HgwRemoteClient({ fetcher: host.fetcher(), ...options, origin })
}
