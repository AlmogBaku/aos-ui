import type { AcpConnection } from "@harness-gw/sdk"

/**
 * Calls `listener` once the gateway has refused this connection because its
 * hgw extension version differs from the one this build speaks; returns the
 * unsubscribe function. The app answers that with "update the app" instead of
 * a reload, which cannot fetch a newer bundle.
 *
 * The SDK sets `versionMismatch` before the status turns `closed`, on the
 * first handshake or a reconnect's, and no other close sets it, so a closed
 * connection that carries it is the mismatch and nothing else.
 */
export function subscribeWireVersionMismatch(
  connection: Pick<AcpConnection, "subscribeStatus" | "versionMismatch">,
  listener: () => void
): () => void {
  let called = false
  const check = () => {
    if (called || connection.versionMismatch === undefined) return
    called = true
    listener()
  }
  const unsubscribe = connection.subscribeStatus((status) => {
    if (status === "closed") check()
  })
  // A connection that was refused before this subscribed is already closed.
  check()
  return unsubscribe
}
