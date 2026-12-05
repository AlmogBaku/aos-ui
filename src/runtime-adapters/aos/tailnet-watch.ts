"use client"

import { useEffect, useMemo, useState } from "react"
import type { AcpConnection } from "@harness-gw/sdk"

import type { TailnetState } from "@/runtime-adapters/contracts"

import { createGatewayClient } from "./gateway-client"

/** How often a node still on its way to the tailnet is read again. */
export const TAILNET_POLL_MS = 5_000

type ReadTailnet = (signal: AbortSignal) => Promise<TailnetState>
type SubscribeReady = (listener: () => void) => () => void

/**
 * Reads the gateway's Tailscale node and hands each state to `onState`: when
 * `subscribeReady` signals (the connection coming up, and every time it comes
 * back), or once at once without one. A node that is `starting` or waits for a
 * sign-in is read again every `pollMs` until it settles. A failed read, such as
 * a guest's listener or an older gateway answering 404, reports no state and
 * waits for the next signal. Returns the stop.
 */
export function watchTailnet({
  read,
  onState,
  subscribeReady,
  pollMs = TAILNET_POLL_MS,
}: {
  read: ReadTailnet
  onState: (state: TailnetState | undefined) => void
  subscribeReady?: SubscribeReady
  pollMs?: number
}): () => void {
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let inflight: AbortController | undefined

  const refresh = () => {
    if (stopped) return
    clearTimeout(timer)
    timer = undefined
    inflight?.abort()
    const controller = new AbortController()
    inflight = controller
    read(controller.signal).then(
      (state) => {
        if (stopped || controller.signal.aborted) return
        onState(state)
        if (state.state === "needs_login" || state.state === "starting")
          timer = setTimeout(refresh, pollMs)
      },
      () => {
        if (stopped || controller.signal.aborted) return
        onState(undefined)
      }
    )
  }

  let unsubscribe: (() => void) | undefined
  if (subscribeReady) unsubscribe = subscribeReady(refresh)
  else refresh()
  return () => {
    stopped = true
    clearTimeout(timer)
    inflight?.abort()
    unsubscribe?.()
  }
}

/** Signals when the connection is ready now, and each time it becomes ready again. */
export function onConnectionReady(
  connection: Pick<AcpConnection, "status" | "subscribeStatus">,
  listener: () => void
): () => void {
  let ready = connection.status === "ready"
  if (ready) listener()
  return connection.subscribeStatus((status) => {
    if (status === "ready" && !ready) listener()
    ready = status === "ready"
  })
}

/** The latest state `watchTailnet` reported, while `read` is given. */
export function useTailnetState(
  read: ReadTailnet | undefined,
  subscribeReady?: SubscribeReady
): TailnetState | undefined {
  // Kept beside the read that produced it, so a state never outlives its read.
  const [latest, setLatest] = useState<{
    read: ReadTailnet
    state: TailnetState | undefined
  }>()
  useEffect(() => {
    if (!read) return
    return watchTailnet({
      read,
      onState: (state) => setLatest({ read, state }),
      subscribeReady,
    })
  }, [read, subscribeReady])
  return read && latest?.read === read ? latest.state : undefined
}

/**
 * The app's settings window reads the node over its own REST client while
 * `enabled`; it holds no socket for it, so it reads once and polls.
 */
export function useGatewayTailnet(enabled: boolean): TailnetState | undefined {
  const read = useMemo<ReadTailnet | undefined>(() => {
    if (!enabled) return undefined
    let rest: ReturnType<typeof createGatewayClient>
    try {
      rest = createGatewayClient()
    } catch {
      // No deployment address is stored, so there is no gateway to ask.
      return undefined
    }
    return (signal) => rest.tailscale(signal)
  }, [enabled])
  return useTailnetState(read)
}
