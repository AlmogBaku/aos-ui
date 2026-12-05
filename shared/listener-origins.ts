import {
  isMcpAppFramingOrigin,
  isMcpAppPolicyOrigin,
  MCP_APP_BUNDLED_PAGE_ORIGIN,
} from "@harness-gw/sdk/protocol"

import {
  MCP_APP_STABLE_ORIGINS_SETTING,
  stableOriginsOf,
} from "./mcp-app-sandbox"

/** The two listeners AOS UI serves, operator and guest. */
export type Surface = "operator" | "guest"

/**
 * Where MCP App views show, as every surface's `/runtime-config.json` carries
 * them: the origins people open AOS UI at, operator and guest alike, the only
 * pages that may frame the sandbox, which its page's header publishes anyway,
 * and the deployment's one sandbox origin, which every view loads from.
 */
export type DeploymentOrigins = {
  publicOrigins: readonly string[]
  mcpAppSandboxOrigin: string
  /**
   * The stable origins' wildcard, `<scheme>://*.<domain>[:port]`: a view whose
   * `domain` is one key label directly below its domain loads from that host,
   * with its scheme and port, instead of the one sandbox. Unset, none does.
   */
  mcpAppStableOrigins?: string
}

/**
 * The page origin of AOS UI bundled in the native app (`src-tauri`), the one
 * non-network origin a deployment may list among the pages people open AOS UI
 * at, so that its sandbox lets that page frame MCP App views. It is never a
 * host anything is served from: it is no sandbox origin, no stable origin, no
 * tools MCP upstream origin, and never loopback. `src/host/shell-contract.ts` names the
 * same literal for the app side.
 */
export const APP_PAGE_ORIGIN = MCP_APP_BUNDLED_PAGE_ORIGIN

/**
 * Whether `value` may be listed as a page that opens AOS UI and frames its
 * sandbox: an exact `http(s)` origin, or exactly the app's page origin, by
 * the same rule the SDK builds the sandbox policy with
 * (`isMcpAppFramingOrigin`). `tauri://evil`, `foo://localhost` and `null` are
 * not.
 */
export const isFramingPageOrigin: (value: string) => boolean =
  isMcpAppFramingOrigin

/** The setting every origin people open AOS UI at is read from. */
export const PUBLIC_ORIGIN_SETTING = "AOS_UI_PUBLIC_ORIGIN"

/**
 * The optional setting naming the gateway operator listener's direct port,
 * such as `http://127.0.0.1:4100`, which Vite forwards `/api/v1` to and the
 * web server reads the gateway's tailnet address at.
 */
export const GATEWAY_TARGET_SETTING = "AOS_UI_GATEWAY_TARGET"

/** The setting the deployment's one MCP App sandbox origin is read from. */
export const MCP_APP_SANDBOX_ORIGIN_SETTING = "AOS_UI_MCP_APP_SANDBOX_ORIGIN"

type Getenv = (name: string) => string | undefined

const EXAMPLE = "such as https://agents.example"

/**
 * `localhost`, a name below it, or an IPv4 address in 127.0.0.0/8, which an
 * exact origin already writes as four decimal parts. The app's page origin
 * names `localhost` but is no network address, so it is never loopback.
 */
function isLoopback(origin: string) {
  if (origin === APP_PAGE_ORIGIN) return false
  const { hostname } = new URL(origin)
  return (
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    /^127(?:\.\d{1,3}){3}$/u.test(hostname)
  )
}

/**
 * The host and port a request names an origin by, and routing compares: an
 * `http:` and an `https:` origin on default ports share one.
 */
const hostOf = (origin: string) => new URL(origin).host

/** The pages served from a network host: every listed origin but the app's. */
const servedPages = (publicOrigins: readonly string[]) =>
  publicOrigins.filter((origin) => origin !== APP_PAGE_ORIGIN)

/**
 * Whether a page at `origin` is a secure context, which frames no `http:`
 * page: an `https:` page, or the app's page.
 */
const isSecurePage = (origin: string) =>
  origin.startsWith("https:") || origin === APP_PAGE_ORIGIN

function exactOrigin(name: string, value: string) {
  if (!isMcpAppPolicyOrigin(value))
    throw new Error(`${name}: ${value} is not an exact origin, ${EXAMPLE}`)
  return value
}

/** A listed page's origin: an exact origin, or the app's page origin. */
function pageOrigin(name: string, value: string) {
  if (!isFramingPageOrigin(value))
    throw new Error(
      `${name}: ${value} is not an exact origin, ${EXAMPLE}, nor the app's ${APP_PAGE_ORIGIN}`
    )
  return value
}

/**
 * The origins `AOS_UI_PUBLIC_ORIGIN` lists, comma-separated, each once and an
 * exact origin (`isMcpAppPolicyOrigin`) or the app's page origin
 * (`isFramingPageOrigin`); none while it is unset. Throws naming the setting.
 */
export function listedPublicOrigins(getenv: Getenv): string[] {
  const setting = PUBLIC_ORIGIN_SETTING
  return [
    ...new Set(
      (getenv(setting) ?? "")
        .split(",")
        .map((value) => value.trim())
        .filter(Boolean)
    ),
  ].map((value) => pageOrigin(setting, value))
}

/**
 * Every origin people open AOS UI at, from its comma-separated setting, each
 * an exact origin (`isMcpAppPolicyOrigin`). It may be empty only while the
 * gateway is named, whose tailnet address the operator listener then adds.
 * Throws naming the setting.
 */
function readPublicOrigins(getenv: Getenv): string[] {
  const setting = PUBLIC_ORIGIN_SETTING
  const publicOrigins = listedPublicOrigins(getenv)
  if (publicOrigins.length === 0 && !getenv(GATEWAY_TARGET_SETTING)?.trim())
    throw new Error(
      `${setting} must list every origin AOS UI is opened at, operator and guest alike, ${EXAMPLE}`
    )
  return publicOrigins
}

/**
 * Refuses what `setting` names for the pages to frame unless it is loopback
 * exactly when they are, so a page on one side never frames one on the
 * other, and `https:` when any of them is, since such a page frames no
 * `http:` one.
 */
function assertFramable(
  setting: string,
  framed: string,
  publicOrigins: readonly string[]
) {
  const loopback = isLoopback(framed)
  const mismatched = publicOrigins.find(
    (origin) => isLoopback(origin) !== loopback
  )
  if (mismatched !== undefined)
    throw new Error(
      `${setting} is ${loopback ? "" : "not "}a loopback origin, but ${PUBLIC_ORIGIN_SETTING} lists ${mismatched}, which is${loopback ? " not" : ""}`
    )
  const secure = publicOrigins.find(isSecurePage)
  if (secure !== undefined && framed.startsWith("http:"))
    throw new Error(
      `${setting} must be https:, since ${PUBLIC_ORIGIN_SETTING} lists ${secure}, whose page cannot frame an http: one`
    )
}

/**
 * The deployment's one sandbox origin, which every page frames: an exact
 * origin whose host and port are no page's, framable by them all
 * (`assertFramable`), and, on loopback, a name below `localhost`, since the
 * gateway answers `localhost` and loopback addresses on every port. Throws
 * naming the setting it refuses.
 */
function readSandboxOrigin(
  getenv: Getenv,
  publicOrigins: readonly string[]
): string {
  const setting = MCP_APP_SANDBOX_ORIGIN_SETTING
  const value = getenv(setting)?.trim()
  if (!value)
    throw new Error(
      `${setting} must name the MCP App sandbox origin, such as https://mcp-apps.example.com`
    )
  const sandbox = exactOrigin(setting, value)
  if (
    servedPages(publicOrigins).some(
      (origin) => hostOf(origin) === hostOf(sandbox)
    )
  )
    throw new Error(
      `${setting} must differ in host and port from every origin in ${PUBLIC_ORIGIN_SETTING}`
    )
  assertFramable(setting, sandbox, publicOrigins)
  if (isLoopback(sandbox) && !new URL(sandbox).hostname.endsWith(".localhost"))
    throw new Error(
      `${setting} must be a name below localhost, such as http://sandbox.localhost:3000: the gateway answers localhost and loopback addresses on every port`
    )
  return sandbox
}

/**
 * The stable origins' wildcard, lowercased, or `undefined` while it is unset:
 * a `<scheme>://*.<domain>[:port]` (`stableOriginsOf`) framable by every page
 * (`assertFramable`), whose domain has no page's host at or below it and no
 * sandbox host below it, since every host there is a stable one or refused.
 * The sandbox may sit at the domain itself, as `sandboxAt` matches it first.
 * Throws naming the setting it refuses.
 */
function readStableOrigins(
  getenv: Getenv,
  publicOrigins: readonly string[],
  sandbox: string
): string | undefined {
  const setting = MCP_APP_STABLE_ORIGINS_SETTING
  const value = getenv(setting)?.trim().toLowerCase()
  if (!value) return undefined
  const stable = stableOriginsOf(value)
  if (stable === undefined)
    throw new Error(
      `${setting}: ${value} is not a wildcard origin, such as https://*.mcp-apps.example.com`
    )
  const isBelow = (origin: string) =>
    new URL(origin).hostname.endsWith(`.${stable.domain}`)
  const claimed = servedPages(publicOrigins).find(
    (origin) => new URL(origin).hostname === stable.domain || isBelow(origin)
  )
  if (claimed !== undefined)
    throw new Error(
      `${setting} must name a domain that no origin in ${PUBLIC_ORIGIN_SETTING} is at or below, but ${claimed} is`
    )
  if (isBelow(sandbox))
    throw new Error(
      `${setting} must name a domain that ${MCP_APP_SANDBOX_ORIGIN_SETTING} is not below, but ${sandbox} is`
    )
  assertFramable(setting, value, publicOrigins)
  return value
}

/**
 * The deployment's origins from its settings, which every surface's runtime
 * configuration carries: every origin people open AOS UI at, the one sandbox
 * origin, and the stable origins' wildcard, each checked against those pages.
 * The wildcard's key is there even while it is unset, so it writes over any
 * the configuration file names. Throws naming the setting it refuses.
 */
export function readDeploymentOrigins(getenv: Getenv): DeploymentOrigins {
  const publicOrigins = readPublicOrigins(getenv)
  const mcpAppSandboxOrigin = readSandboxOrigin(getenv, publicOrigins)
  return {
    publicOrigins,
    mcpAppSandboxOrigin,
    mcpAppStableOrigins: readStableOrigins(
      getenv,
      publicOrigins,
      mcpAppSandboxOrigin
    ),
  }
}

/**
 * The deployment's origins with the gateway's tailnet `origin` among the
 * listed pages, checked by the very rules a listed origin is
 * (`readDeploymentOrigins`), so an origin the settings could not list is
 * refused the same way. The configured origins all stay. Throws naming why.
 */
export function withTailnetOrigin(
  getenv: Getenv,
  origin: string
): DeploymentOrigins {
  const listed = getenv(PUBLIC_ORIGIN_SETTING) ?? ""
  return readDeploymentOrigins((name) =>
    name === PUBLIC_ORIGIN_SETTING
      ? [listed, origin].filter((value) => value.trim()).join(",")
      : getenv(name)
  )
}
