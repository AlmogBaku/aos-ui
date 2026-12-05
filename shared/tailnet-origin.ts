import {
  HGW_API_PREFIX,
  TAILSCALE_STATE_PATH,
  TailscaleStateSchema,
} from "@harness-gw/sdk/protocol"

/**
 * How often a program re-reads the gateway's tailnet address while its last
 * read named one, so a renamed node is picked up without a restart.
 */
export const TAILNET_READ_INTERVAL_MS = 30_000

/**
 * How often a program re-reads the gateway's tailnet address while its last
 * read named none (the gateway unreachable, still starting, or its node not
 * `running` with a URL), so the address is learned soon after a restart.
 */
export const TAILNET_RETRY_INTERVAL_MS = 2_000

/**
 * The origin a valid Tailscale state body names: its `url`'s origin while the
 * node is `running` with one, `undefined` for any other valid state, and
 * `"invalid"` for a body that is no Tailscale state.
 */
export function tailnetOriginOf(body: unknown): string | undefined | "invalid" {
  const parsed = TailscaleStateSchema.safeParse(body)
  if (!parsed.success) return "invalid"
  const state = parsed.data
  return state.state === "running" && state.url !== undefined
    ? new URL(state.url).origin
    : undefined
}

/** The tailnet origin a gateway named, and the base URL it was read at. */
export type LearnedTailnetOrigin = { origin: string; base: string }

/**
 * The platform a watch runs on, which this platform-free module is handed:
 * how the state body at a URL is read (rejecting when it cannot be: the
 * gateway unreachable, an HTTP error, a timeout), timers, and a log.
 */
export type TailnetWatchPlatform = {
  readJson: (url: string) => Promise<unknown>
  setTimer: (run: () => void, ms: number) => unknown
  clearTimer: (timer: unknown) => void
  log: (message: string) => void
}

export type TailnetWatchOptions = TailnetWatchPlatform & {
  /**
   * The gateway base URLs to read `GET /api/v1/tailscale` at, its direct
   * ports, in order; the first that answers a valid state is the one read.
   * Only the operator listener answers it.
   */
  bases: readonly string[]
  /** Called with each learned value that differs from the last. */
  onChange: (learned: LearnedTailnetOrigin | undefined) => void
  /** The wait after a read that named an origin. */
  intervalMs?: number
  /** The wait after a read that named none, or that no base answered. */
  retryIntervalMs?: number
}

/**
 * Reads the gateway's tailnet address now and again after each read, and
 * hands each change to `onChange`: the node's origin while it is `running`,
 * and nothing once a gateway answers it is not. The next read comes after
 * `intervalMs` when this one named an origin, and after `retryIntervalMs`
 * otherwise. A read no base answers with a valid state keeps the last value
 * and is logged once, until a read succeeds again. `ready` settles after the
 * first read; `stop` ends the reads.
 */
export function watchTailnetOrigin({
  bases,
  onChange,
  intervalMs = TAILNET_READ_INTERVAL_MS,
  retryIntervalMs = TAILNET_RETRY_INTERVAL_MS,
  readJson,
  setTimer,
  clearTimer,
  log,
}: TailnetWatchOptions) {
  let current: LearnedTailnetOrigin | undefined
  let failing = false
  let stopped = false
  let timer: unknown

  const readAt = (base: string) =>
    readJson(`${base}${HGW_API_PREFIX}${TAILSCALE_STATE_PATH}`).then(
      tailnetOriginOf,
      () => "invalid" as const
    )

  /** Reads the address once; true when a base answered one. */
  async function read(): Promise<boolean> {
    for (const base of bases) {
      const origin = await readAt(base)
      if (origin === "invalid") continue
      failing = false
      const learned = origin === undefined ? undefined : { origin, base }
      if (
        learned?.origin !== current?.origin ||
        learned?.base !== current?.base
      ) {
        current = learned
        onChange(learned)
      }
      return learned !== undefined
    }
    if (!failing)
      log(
        `aos-ui: the gateway's tailnet address could not be read at ${bases.join(", ")}; keeping ${current?.origin ?? "none"}`
      )
    failing = true
    return false
  }

  async function loop() {
    const named = await read()
    if (!stopped)
      timer = setTimer(() => void loop(), named ? intervalMs : retryIntervalMs)
  }

  const ready = loop()
  return {
    ready,
    current: () => current,
    stop() {
      stopped = true
      clearTimer(timer)
    },
  }
}
