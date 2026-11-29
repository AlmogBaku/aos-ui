import type { AcpConnection } from "@harness-gw/sdk"

/**
 * Calls `listener` once the gateway has refused this connection because its
 * ACP wire version differs from the one this build speaks; returns the
 * unsubscribe function. The app answers that with "update the app" instead of
 * a reload, which cannot fetch a newer bundle.
 *
 * The published SDK (`@harness-gw/sdk` 0.17.0) reports a mismatch only as a
 * `closed` status and a plain `Error` from `initialized`, which no type or
 * code tells apart from any other failed start, so today this never calls
 * `listener`. Once the SDK reports the mismatch as its own outcome, this is
 * the one place that reads it.
 */
export function subscribeWireVersionMismatch(
  connection: Pick<AcpConnection, "subscribeStatus">,
  listener: () => void
): () => void {
  void connection
  void listener
  return () => {}
}
