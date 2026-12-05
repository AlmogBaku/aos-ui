import { isMcpAppPolicyOrigin } from "@harness-gw/sdk/protocol"

import {
  GATEWAY_TARGET_SETTING,
  readDeploymentOrigins,
  withTailnetOrigin,
  type DeploymentOrigins,
  type Surface,
} from "../shared/listener-origins"
import {
  watchTailnetOrigin,
  type TailnetWatchOptions,
  type TailnetWatchPlatform,
} from "../shared/tailnet-origin"
import { createWebApp } from "./web"

type Getenv = (name: string) => string | undefined

export type WebListener = { surface: Surface; host: string; port: number }

export type WebServerConfig = {
  root: string
  runtimeConfigFile: string
  /** The deployment's origins, which every listener serves alike. */
  origins: DeploymentOrigins
  listeners: WebListener[]
  /**
   * The gateway operator listener's direct port, whose tailnet address the
   * operator listener adds to its origins, and those origins with a given
   * one added, by the rules a listed origin is checked by (throws when it
   * breaks one). Unset, no address is learned.
   */
  tailnet?: {
    gateway: string
    originsWith(origin: string): DeploymentOrigins
  }
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "::1"])
const WILDCARD_HOSTS = new Set(["0.0.0.0", "::"])

function port(name: string, value: string) {
  const parsed = Number(value)
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65_535)
    throw new Error(`${name} must be a port between 1 and 65535`)
  return parsed
}

/**
 * The gateway's listen rule: a loopback host, or a wildcard one only inside a
 * private container network, acknowledged with
 * `AOS_UI_WEB_EXPOSURE=private-container`. Any other address is refused.
 */
function host(name: string, value: string, getenv: Getenv) {
  if (LOOPBACK_HOSTS.has(value)) return value
  if (
    WILDCARD_HOSTS.has(value) &&
    getenv("AOS_UI_WEB_EXPOSURE") === "private-container"
  )
    return value
  throw new Error(
    WILDCARD_HOSTS.has(value)
      ? `${name}=${value} needs AOS_UI_WEB_EXPOSURE=private-container`
      : `${name} must be 127.0.0.1, ::1, 0.0.0.0 or ::`
  )
}

/**
 * Reads the web server's settings; the guest listener only when its port is
 * set and not empty.
 */
export function readWebServerConfig(getenv: Getenv): WebServerConfig {
  const guestPort = getenv("AOS_UI_GUEST_WEB_PORT") || undefined
  const operatorBind = {
    host: host(
      "AOS_UI_WEB_HOST",
      getenv("AOS_UI_WEB_HOST") ?? "127.0.0.1",
      getenv
    ),
    port: port("AOS_UI_WEB_PORT", getenv("AOS_UI_WEB_PORT") ?? "3000"),
  }
  const guestBind =
    guestPort === undefined
      ? undefined
      : {
          host: host(
            "AOS_UI_GUEST_WEB_HOST",
            getenv("AOS_UI_GUEST_WEB_HOST") ?? "127.0.0.1",
            getenv
          ),
          port: port("AOS_UI_GUEST_WEB_PORT", guestPort),
        }
  const listeners: WebListener[] = [{ surface: "operator", ...operatorBind }]
  if (guestBind) listeners.push({ surface: "guest", ...guestBind })
  const gateway = getenv(GATEWAY_TARGET_SETTING)?.trim()
  if (gateway && !isMcpAppPolicyOrigin(gateway))
    throw new Error(
      `${GATEWAY_TARGET_SETTING}: ${gateway} is not an exact origin, such as http://127.0.0.1:4100`
    )
  return {
    root: getenv("AOS_UI_STATIC_ROOT") ?? "/app/dist",
    runtimeConfigFile:
      getenv("AOS_UI_RUNTIME_CONFIG_FILE") ?? "/run/aos-ui/runtime-config.json",
    origins: readDeploymentOrigins(getenv),
    listeners,
    ...(gateway
      ? {
          tailnet: {
            gateway,
            originsWith: (origin: string) => withTailnetOrigin(getenv, origin),
          },
        }
      : {}),
  }
}

/** Seams for reading the gateway's tailnet address; production uses defaults. */
export type TailnetReadOptions = Partial<
  Pick<TailnetWatchPlatform, "readJson" | "log">
> &
  Pick<TailnetWatchOptions, "intervalMs" | "retryIntervalMs">

/** How long one read of the gateway's Tailscale state may take. */
const TAILNET_READ_TIMEOUT_MS = 5_000

/**
 * The platform a tailnet watch runs on here: `fetch` with a timeout,
 * following no redirect, the global timers, which keep no process alive, and
 * the console; `read` replaces the read and the log.
 */
function tailnetPlatform(read: TailnetReadOptions): TailnetWatchPlatform {
  return {
    async readJson(url) {
      const response = await fetch(url, {
        headers: { accept: "application/json" },
        redirect: "manual",
        signal: AbortSignal.timeout(TAILNET_READ_TIMEOUT_MS),
      })
      if (!response.ok) {
        void response.body?.cancel().catch(() => undefined)
        throw new Error(`HTTP ${response.status}`)
      }
      return response.json()
    },
    setTimer(run, ms) {
      const timer = setTimeout(run, ms)
      ;(timer as { unref?: () => void }).unref?.()
      return timer
    },
    clearTimer: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
    log: read.log ?? ((message) => console.warn(message)),
    ...(read.readJson ? { readJson: read.readJson } : {}),
  }
}

/**
 * The operator listener's origins: the configured ones, with the gateway's
 * tailnet address added while the gateway names a valid one. An address the
 * settings could not list is logged and left out.
 */
function operatorOrigins(
  config: WebServerConfig,
  read: TailnetReadOptions
): () => DeploymentOrigins {
  const { tailnet } = config
  if (!tailnet) return () => config.origins
  const platform = tailnetPlatform(read)
  const { log } = platform
  let origins = config.origins
  watchTailnetOrigin({
    ...platform,
    ...(read.intervalMs ? { intervalMs: read.intervalMs } : {}),
    ...(read.retryIntervalMs ? { retryIntervalMs: read.retryIntervalMs } : {}),
    bases: [tailnet.gateway],
    onChange(learned) {
      origins = config.origins
      if (!learned) return
      try {
        origins = tailnet.originsWith(learned.origin)
        log(
          `aos-ui: the operator listener also serves ${learned.origin}, the gateway's tailnet address`
        )
      } catch (error) {
        log(
          `aos-ui: ignoring the gateway's tailnet address ${learned.origin}: ${error instanceof Error ? error.message : String(error)}`
        )
      }
    },
  })
  return () => origins
}

type Serve = (options: {
  hostname: string
  port: number
  fetch(request: Request): Promise<Response>
}) => { stop(force?: boolean): void }

/**
 * Starts one listener per surface. Whichever receives the sandbox address, or
 * a stable host, serves the sandbox page, which every listener's pages may
 * frame. Only the operator listener adds the gateway's tailnet address.
 */
export function startWebServer(
  config: WebServerConfig,
  serve: Serve,
  read: TailnetReadOptions = {}
) {
  const operator = operatorOrigins(config, read)
  return config.listeners.map(({ surface, host, port }) =>
    serve({
      hostname: host,
      port,
      fetch: createWebApp({
        surface,
        root: config.root,
        runtimeConfigFile: config.runtimeConfigFile,
        origins: surface === "operator" ? operator : config.origins,
      }),
    })
  )
}

const bun = (globalThis as unknown as { Bun?: { serve: Serve } }).Bun

if ((import.meta as { main?: boolean }).main) {
  if (!bun) throw new Error("Bun runtime is required")
  startWebServer(
    readWebServerConfig((name) => process.env[name]),
    bun.serve.bind(bun)
  )
}
