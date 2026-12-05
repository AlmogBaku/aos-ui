import {
  HGW_API_PREFIX,
  MAX_MCP_APP_FILE_BYTES,
  isMcpAppPolicyOrigin,
} from "@harness-gw/sdk/protocol"
import {
  ProtocolError,
  ProtocolErrorCode,
  ResourceNotFoundError,
  ResourceTemplate,
  type McpServer,
  type ReadResourceResult,
} from "@modelcontextprotocol/server"

import { listedPublicOrigins } from "../../shared/listener-origins"
import {
  watchTailnetOrigin,
  type LearnedTailnetOrigin,
  type TailnetWatchOptions,
  type TailnetWatchPlatform,
} from "../../shared/tailnet-origin"
import {
  refusalReason,
  type FileReadReason,
} from "../../shared/presentation/file-reads"

/**
 * The optional setting that maps a page origin to the base URL this server
 * reaches that origin's gateway listener at, its direct port, for an origin
 * whose own address it cannot reach or that serves no `/api/v1`, such as a
 * loopback one from inside a container: `<page origin>=<base URL>`, comma
 * separated, such as `http://localhost:3000=http://gateway:4100`.
 */
export const UPSTREAMS_SETTING = "AOS_UI_TOOLS_MCP_UPSTREAMS"

/** How long one file read may take, its body included. */
const FILE_READ_TIMEOUT_MS = 30_000

/**
 * How many reads fetch at once, how many more wait their turn, and how long
 * one waits before it is refused.
 */
const FILE_READ_CONCURRENCY = 4
const FILE_READ_QUEUE = 32
const FILE_READ_WAIT_MS = 30_000

/** The `fetch` a read is made with. */
export type FetchFile = (address: URL, init: RequestInit) => Promise<Response>

/** What the server answers file reads with. */
export type FileReadOptions = {
  /** The public page origins, the only ones a file address may name. */
  origins: readonly string[]
  /** The base URL an origin's listener is reached at, when not its own. */
  upstreams?: ReadonlyMap<string, string>
  /**
   * The gateway's tailnet origin as it stands now, and the upstream that named
   * it: one more origin a file address may name, read at that upstream unless
   * `upstreams` maps it already.
   */
  tailnet?: () => LearnedTailnetOrigin | undefined
  limit?: number
  timeoutMs?: number
  concurrency?: number
  queue?: number
  waitMs?: number
  fetch?: FetchFile
}

/** The gateway's file route below its API prefix, every id one segment. */
const FILE_ROUTE =
  /^\/agents\/[^/]+\/sessions\/[^/]+\/(?:tool-calls|artifacts)\/[^/]+\/app\/files\/[^/]+$/u

/**
 * The file address `uri` is, when it is one this server reads: an absolute
 * http(s) URL without credentials on one of `origins`, whose path is the
 * gateway's file route and whose query carries a token. Anything else is no
 * file address, so no read reaches any other host or path, nor one the listener
 * would judge by a login instead of a token.
 */
export function fileAddress(
  uri: string,
  origins: readonly string[]
): URL | undefined {
  let url: URL
  try {
    url = new URL(uri)
  } catch {
    return undefined
  }
  const { pathname } = url
  return (url.protocol === "https:" || url.protocol === "http:") &&
    url.username === "" &&
    url.password === "" &&
    origins.includes(url.origin) &&
    Boolean(url.searchParams.get("token")) &&
    pathname.startsWith(`${HGW_API_PREFIX}/`) &&
    FILE_ROUTE.test(pathname.slice(HGW_API_PREFIX.length))
    ? url
    : undefined
}

/** `uri` without its query, which may carry a token. */
function withoutQuery(uri: URL) {
  const named = new URL(uri.href)
  named.search = ""
  return named.href
}

/** Where an address points, without the query that carries its token. */
const withoutToken = (url: URL) => `${url.origin}${url.pathname}`

/**
 * The whole body, or nothing once it proves larger than `limit`: by its
 * declared length before any byte is read, else by counting what arrives.
 */
async function readBody(response: Response, limit: number) {
  if (Number(response.headers.get("content-length")) > limit) {
    void response.body?.cancel().catch(() => undefined)
    return undefined
  }
  const chunks: Uint8Array[] = []
  let size = 0
  if (response.body)
    for (const reader = response.body.getReader(); ;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.length
      if (size > limit) {
        void reader.cancel().catch(() => undefined)
        return undefined
      }
      chunks.push(value)
    }
  return Buffer.concat(chunks, size)
}

/**
 * The file at `target`, read whole, up to `limit` bytes, with `fetchFile`,
 * keeping nothing, sending no credentials, and following no redirect, so a
 * read reaches only the address it was given; or why it was not.
 */
async function readFile(
  fetchFile: FetchFile,
  target: URL,
  init: RequestInit,
  limit: number
): Promise<{ blob: string; mimeType: string } | { reason: FileReadReason }> {
  try {
    const response = await fetchFile(target, {
      ...init,
      cache: "no-store",
      credentials: "omit",
      redirect: "manual",
    })
    if (!response.ok) {
      void response.body?.cancel().catch(() => undefined)
      return { reason: refusalReason(response.status) }
    }
    const bytes = await readBody(response, limit)
    if (!bytes) return { reason: "tooLarge" }
    return {
      blob: bytes.toString("base64"),
      mimeType:
        response.headers.get("content-type") ?? "application/octet-stream",
    }
  } catch {
    return { reason: "unreachable" }
  }
}

/**
 * Turns to hold, `concurrency` at once, handed out first come, first served:
 * `take` resolves to the function that gives a turn back, or to `undefined`
 * when `queue` callers already wait, or after waiting `waitMs` for one.
 */
function turns(concurrency: number, queue: number, waitMs: number) {
  let held = 0
  const waiting: Array<(giveBack: () => void) => void> = []
  const turn = () => {
    let given = false
    return () => {
      if (given) return
      given = true
      const next = waiting.shift()
      if (next) next(turn())
      else held -= 1
    }
  }
  return function take(): Promise<(() => void) | undefined> {
    if (held < concurrency) {
      held += 1
      return Promise.resolve(turn())
    }
    if (waiting.length >= queue) return Promise.resolve(undefined)
    return new Promise((resolve) => {
      const admit = (giveBack: () => void) => {
        clearTimeout(timer)
        resolve(giveBack)
      }
      const timer = setTimeout(() => {
        waiting.splice(waiting.indexOf(admit), 1)
        resolve(undefined)
      }, waitMs)
      waiting.push(admit)
    })
  }
}

/**
 * The upstreams from `UPSTREAMS_SETTING`, each page origin and base URL an
 * exact origin. Throws naming the setting.
 */
function readUpstreams(value: string | undefined) {
  const upstreams = new Map<string, string>()
  for (const entry of (value ?? "").split(",")) {
    if (!entry.trim()) continue
    const [origin = "", upstream = "", ...rest] = entry
      .split("=")
      .map((part) => part.trim())
    if (
      rest.length > 0 ||
      !isMcpAppPolicyOrigin(origin) ||
      !isMcpAppPolicyOrigin(upstream)
    )
      throw new Error(
        `${UPSTREAMS_SETTING}: ${entry.trim()} is not <page origin>=<base URL>, such as http://localhost:3000=http://gateway:4100`
      )
    upstreams.set(origin, upstream)
  }
  return upstreams
}

/**
 * What the server answers file reads with, from its settings: the `http(s)`
 * origins `AOS_UI_PUBLIC_ORIGIN` lists, none while it is unset, and the
 * upstreams `AOS_UI_TOOLS_MCP_UPSTREAMS` names; `note` says which. The
 * app's page origin, which that list may name too, is no listener's: nothing is
 * served from it, so no file address is on it. Throws naming a setting it
 * refuses.
 */
export function fileReadSettings(
  environment: Readonly<Record<string, string | undefined>>
): { options: FileReadOptions; note: string } {
  const origins = listedPublicOrigins((name) => environment[name]).filter(
    isMcpAppPolicyOrigin
  )
  const upstreams = readUpstreams(environment[UPSTREAMS_SETTING])
  if (origins.length === 0)
    return {
      options: { origins, upstreams },
      note:
        upstreams.size > 0
          ? "The artifact view's file reads are answered only at the gateway's tailnet address, once learned: AOS_UI_PUBLIC_ORIGIN is unset."
          : "The artifact view's file reads are refused: AOS_UI_PUBLIC_ORIGIN is unset.",
    }
  const answered = origins.map((origin) => {
    const upstream = upstreams.get(origin)
    return upstream ? `${origin} (at ${upstream})` : origin
  })
  return {
    options: { origins, upstreams },
    note: `The artifact view's file reads are answered at ${answered.join(", ")}.`,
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
 * Learns the gateway's tailnet origin for file reads: reads it at every
 * distinct upstream, of which only the operator listener's answers, now and
 * on an interval, and answers it, mapped to the upstream that named it, while
 * it is an exact origin, as a listed one must be. An origin that is not is
 * logged and left out. No upstreams, nothing is learned.
 */
export function learnTailnetOrigin(
  upstreams: ReadonlyMap<string, string>,
  read: TailnetReadOptions = {}
): (() => LearnedTailnetOrigin | undefined) | undefined {
  const bases = [...new Set(upstreams.values())]
  if (bases.length === 0) return undefined
  const platform = tailnetPlatform(read)
  const { log } = platform
  let current: LearnedTailnetOrigin | undefined
  watchTailnetOrigin({
    ...platform,
    ...(read.intervalMs ? { intervalMs: read.intervalMs } : {}),
    ...(read.retryIntervalMs ? { retryIntervalMs: read.retryIntervalMs } : {}),
    bases,
    onChange(learned) {
      current = undefined
      if (!learned) return
      if (!isMcpAppPolicyOrigin(learned.origin)) {
        log(
          `aos-ui: ignoring the gateway's tailnet address ${learned.origin}: it is not an exact origin`
        )
        return
      }
      current = learned
      log(
        `aos-ui: the artifact view's file reads are also answered at ${learned.origin} (at ${learned.base}), the gateway's tailnet address`
      )
    },
  })
  return () => current
}

/** A read of one file address, or of anything else, which is not found. */
export type FileReader = (uri: URL) => Promise<ReadResourceResult>

/**
 * Reads a file address (`fileAddress`) as the file the address serves, one
 * base64 `blob` typed by the response, up to its limit. It reads the address
 * once, from its origin's upstream when one is named, under the origin's own
 * `Host`, so the gateway listener checks it as its own. At most `concurrency`
 * reads fetch at once, for every server the reader answers; up to `queue`
 * more wait their turn, each for at most `waitMs`, and any other is refused as
 * `unreachable`. A read that fails is a JSON-RPC error whose `data.reason`
 * names why (`FileReadReason`); any other URI is not found. An address's query
 * carries its token, so nothing here repeats or logs one.
 */
export function fileReader({
  origins,
  upstreams = new Map(),
  limit = MAX_MCP_APP_FILE_BYTES,
  timeoutMs = FILE_READ_TIMEOUT_MS,
  concurrency = FILE_READ_CONCURRENCY,
  queue = FILE_READ_QUEUE,
  waitMs = FILE_READ_WAIT_MS,
  fetch: fetchFile = fetch,
  tailnet = () => undefined,
}: FileReadOptions): FileReader {
  const take = turns(concurrency, queue, waitMs)
  const refuse = (address: URL, reason: FileReadReason) => {
    console.warn(
      `aos-ui: the file read at ${withoutToken(address)} failed: ${reason}`
    )
    return new ProtocolError(
      ProtocolErrorCode.InternalError,
      `The file could not be read: ${reason}`,
      { reason }
    )
  }
  return async (uri) => {
    const learned = tailnet()
    const address = fileAddress(
      uri.href,
      learned && !origins.includes(learned.origin)
        ? [...origins, learned.origin]
        : origins
    )
    if (!address) throw new ResourceNotFoundError(withoutQuery(uri))
    const giveBack = await take()
    if (!giveBack) throw refuse(address, "unreachable")
    const upstream =
      upstreams.get(address.origin) ??
      (address.origin === learned?.origin ? learned.base : undefined)
    const read = await readFile(
      fetchFile,
      upstream
        ? new URL(`${address.pathname}${address.search}`, upstream)
        : address,
      {
        signal: AbortSignal.timeout(timeoutMs),
        ...(upstream ? { headers: { host: address.host } } : {}),
      },
      limit
    ).finally(giveBack)
    if ("reason" in read) throw refuse(address, read.reason)
    return { contents: [{ uri: address.href, ...read }] }
  }
}

/**
 * Answers `resources/read` with `read` for every URI no other resource
 * answers: registered after every other one, it sees only those.
 */
export function registerFileReads(server: McpServer, read: FileReader) {
  server.registerResource(
    "aos-ui file",
    new ResourceTemplate("{+address}", { list: undefined }),
    {
      description:
        "A file the artifact view shows, read at the address its page hands it.",
    },
    read
  )
}
