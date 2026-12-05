import type { HttpFetchInit, ShellBridge } from "./shell-bridge"

/** The `fetch` shape the gateway client and the page's file reads take. */
export type Fetcher = (
  input: RequestInfo | URL,
  init?: RequestInit
) => Promise<Response>

/**
 * The address a request names, resolved against the deployment rather than
 * the page: in the app the page is `tauri://localhost`, so a relative path
 * such as the gateway client's `/api/v1/…` means the stored deployment's.
 */
export function deploymentUrl(input: RequestInfo | URL, origin: string): URL {
  if (typeof input === "string" || input instanceof URL)
    return new URL(input, origin)
  return new URL(input.url, origin)
}

/**
 * Whether `url` is on the stored deployment origin, over `https:`, without
 * credentials. A bug guard only: the shell grants the http plugin that one
 * origin and refuses everything else whatever the page asks.
 */
export function isOnDeployment(url: URL, origin: string): boolean {
  return (
    url.protocol === "https:" &&
    url.origin === origin &&
    url.username === "" &&
    url.password === ""
  )
}

/**
 * The page's `fetch` for the deployment in the app, through the shell's http
 * plugin. Every request names the stored origin, and sets `Origin` to the
 * empty string, which is how the plugin sends no `Origin` header (measured on
 * the Mac; otherwise it sends `tauri://localhost`, which the gateway refuses).
 * A `Request` input keeps only its address: the gateway client passes a path
 * and an init, never a prepared request. With `proxyUrl` (the `tailscale`
 * mode) every request goes through the shell's local proxy.
 */
export function nativeFetcher(
  bridge: ShellBridge,
  origin: string,
  proxyUrl: string | null = null
): Fetcher {
  return async (input, init) => {
    const url = deploymentUrl(input, origin)
    if (!isOnDeployment(url, origin))
      throw new TypeError(`Not on the deployment's origin: ${url.origin}`)
    const headers = new Headers(init?.headers)
    headers.set("Origin", "")
    const request: HttpFetchInit = { ...init, headers }
    if (proxyUrl !== null) request.proxy = { all: proxyUrl }
    return bridge.httpFetch(url.href, request)
  }
}
