import type { AcpConnection } from "@harness-gw/sdk"

/** Which side of a refused connection has to be updated. */
export type OlderSide = "app" | "deployment"

/**
 * The side whose major is lower. A gateway that announced no
 * `major.minor.patch` version predates 1.0.0, so it is the older one.
 */
export function olderSide(
  gatewayVersion: string | undefined,
  clientVersion: string
): OlderSide {
  const major = (version: string) => Number(version.split(".")[0])
  return gatewayVersion === undefined ||
    major(gatewayVersion) < major(clientVersion)
    ? "deployment"
    : "app"
}

/**
 * Calls `listener` once the gateway has refused this connection because its
 * major version differs from the one this build speaks, with the side that
 * has to be updated; returns the unsubscribe function. The app answers that
 * with an update screen instead of a reload, which cannot fetch a newer
 * bundle.
 *
 * The SDK sets `versionMismatch` before the status turns `closed`, on the
 * first handshake or a reconnect's, and no other close sets it, so a closed
 * connection that carries it is the mismatch and nothing else.
 */
export function subscribeWireVersionMismatch(
  connection: Pick<AcpConnection, "subscribeStatus" | "versionMismatch">,
  listener: (older: OlderSide) => void
): () => void {
  let called = false
  const check = () => {
    const mismatch = connection.versionMismatch
    if (called || mismatch === undefined) return
    called = true
    listener(olderSide(mismatch.gatewayVersion, mismatch.clientVersion))
  }
  const unsubscribe = connection.subscribeStatus((status) => {
    if (status === "closed") check()
  })
  // A connection that was refused before this subscribed is already closed.
  check()
  return unsubscribe
}
