import type { WebSocketConstructor } from "@agentclientprotocol/sdk/experimental/ws-client"
import type { APP_PAGE_ORIGIN as FRAMING_APP_ORIGIN } from "@shared/lane-origins"

import { resolveAppLink } from "./app-links"
export { isAppPage } from "./detect"
import { isOnDeployment, nativeFetcher, type Fetcher } from "./native-fetch"
import {
  type APP_PAGE_ORIGIN,
  SHELL_COMMANDS,
  type ConnectError,
  type ConnectErrorCode,
  type ConnectResult,
  type ForgetResult,
  type ShellStatus,
  type ShellUpdateStatus,
  type ShellUpdateEvent,
} from "./shell-contract"
import { tauriBridge, type ShellBridge } from "./shell-bridge"
import { shellSocketConstructor } from "./shell-socket"

// The deployment's settings and the shell name the app's page by the same
// literal; this line stops compiling if either changes alone.
export type AppPageOriginsAgree = [typeof FRAMING_APP_ORIGIN] extends [
  typeof APP_PAGE_ORIGIN,
]
  ? [typeof APP_PAGE_ORIGIN] extends [typeof FRAMING_APP_ORIGIN]
    ? true
    : never
  : never
const agree: AppPageOriginsAgree = true
void agree

/**
 * The host module: the one place that knows whether AOS UI runs in a browser
 * tab or inside the native app (`src-tauri`), and the only code that talks to
 * the shell. Everything else asks `currentHost()`; outside the app every
 * answer is the browser's, and the code that asked keeps doing what it always
 * did.
 */
export type Host = BrowserHost | AppHost

export type BrowserHost = {
  readonly kind: "browser"
  /** The deployment is the page's own origin. */
  deploymentOrigin(): string
  /** An `http(s)` link to another origin, which opens a new tab. */
  isExternalLink(href: string | undefined): boolean
}

export type AppHost = {
  readonly kind: "app"
  readonly os: ShellStatus["os"]
  readonly appVersion: string
  /** The stored deployment origin, or null while none is stored. */
  deploymentOrigin(): string | null
  /**
   * The deployment's runtime config as the shell fetched it at launch (JSON
   * text) or the reason it could not, for a stored origin; null for both
   * while none is stored.
   */
  launch(): { runtimeConfig: string | null; launchError: ConnectError | null }
  /**
   * Asks the shell to validate `address` and, only on success, store and
   * grant it. Rejects with a `ConnectError`; nothing is stored then.
   */
  connect(address: string): Promise<ConnectResult>
  /** Asks the shell to clear the stored origin and restart. */
  forget(): Promise<ForgetResult>
  /** `fetch` to the stored deployment through the shell's http plugin. */
  fetcher(): Fetcher
  /** The `WebSocket` the SDK's connection opens through the shell. */
  socketConstructor(): WebSocketConstructor
  /** An `https:` link to anywhere but this page, which the system browser opens. */
  isExternalLink(href: string | undefined): boolean
  /** Opens an `https:` link in the system browser; false for anything else. */
  openExternal(url: string): boolean
  /**
   * The app updating itself, on macOS only; undefined on iOS, where the App
   * Store updates apps.
   */
  readonly updates: AppUpdates | undefined
  /**
   * Saves `data` through the shell's save dialog: true once saved, false when
   * the operator cancelled.
   */
  saveFile(
    data: Blob | ArrayBuffer | Uint8Array,
    name: string
  ): Promise<boolean>
  /**
   * The file at `address` through the shell's http plugin, or `undefined`
   * without any request when `address` is not on the stored deployment
   * origin, or when the deployment does not answer it.
   */
  readDeploymentFile(address: string): Promise<Blob | undefined>
  /**
   * Saves the file at `address`, which must be on the stored deployment
   * origin; false, without asking the shell, for any other address.
   */
  saveDeploymentFile(address: string, name: string): Promise<boolean>
  /**
   * Hands each custom-scheme link to `navigate` as the workspace path it
   * names (`resolveAppLink`), and drops every other link and every link that
   * arrives while no address is stored. Returns the unsubscribe function.
   */
  listenForLinks(navigate: (pathname: string) => void): () => void
  /**
   * Keeps every link click inside the app or hands it to the system
   * browser: a click on a link to anywhere but this page is cancelled, and an
   * `https:` one opens through the opener. The shell cannot block a main-frame
   * navigation without blocking the sandbox frame too, so this is what keeps
   * the window on the app. A link that downloads (`download`) is left to the
   * code that rendered it. Returns the function that removes the guard.
   */
  guardLinks(
    target: Pick<Document, "addEventListener" | "removeEventListener">
  ): () => void
}

export type AppUpdates = {
  /** Whether updates are automatic, and the newer release, or null. */
  check(): Promise<ShellUpdateStatus>
  /**
   * Downloads, verifies and installs the found update, then the app
   * restarts; an installed update only restarts it. Rejects when any step
   * failed; the update stays found.
   */
  install(onEvent: (event: ShellUpdateEvent) => void): Promise<void>
  /** Turns automatic updates on or off; the settings window only. */
  setAutomatic(automatic: boolean): Promise<ShellUpdateStatus>
}

const browserHost: BrowserHost = {
  kind: "browser",
  deploymentOrigin: () => globalThis.location.origin,
  isExternalLink(href) {
    if (!href) return false
    try {
      const url = new URL(href, globalThis.location.href)
      return (
        /^https?:$/u.test(url.protocol) &&
        url.origin !== globalThis.location.origin
      )
    } catch {
      return false
    }
  },
}

let started: AppHost | undefined

/**
 * The host this page runs in: the started app host inside the app, the
 * browser otherwise. Inside the app it is the browser's only until
 * `startAppHost` has resolved, which the app waits for before it renders
 * anything that asks.
 */
export function currentHost(): Host {
  return started ?? browserHost
}

/** Reads the shell's status and makes the app host every later caller gets. */
export async function startAppHost(
  bridge: ShellBridge = tauriBridge()
): Promise<AppHost> {
  const status = await bridge.invoke<ShellStatus>(SHELL_COMMANDS.status)
  started = createAppHost(bridge, status)
  return started
}

/** Replaces the started host; tests only. `undefined` returns to the browser. */
export function setHostForTesting(host: AppHost | undefined) {
  started = host
}

const CONNECT_ERROR_CODES = new Set<ConnectErrorCode>([
  "invalid_address",
  "unreachable",
  "invalid_config",
  "redirect_refused",
  "wrong_host",
  "gateway_error",
  "restart_required",
  "shell_error",
])

/**
 * The shell's refusal as a `ConnectError`; anything else it rejects with (an
 * IPC failure, a missing command) reads as `shell_error`, with its text as
 * the detail.
 */
export function asConnectError(error: unknown): ConnectError {
  if (
    typeof error === "object" &&
    error !== null &&
    CONNECT_ERROR_CODES.has((error as ConnectError).code)
  ) {
    const { code, detail } = error as ConnectError
    return { code, detail: typeof detail === "string" ? detail : "" }
  }
  return { code: "shell_error", detail: String(error) }
}

/**
 * The `file-name` header the shell's `save_file` reads the suggested name
 * from. An IPC header carries Latin-1 only, so the name travels
 * percent-encoded as UTF-8, as the http plugin sends its own config header.
 */
export const saveFileHeaders = (name: string) => ({
  "file-name": encodeURIComponent(name),
})

async function bytesOf(data: Blob | ArrayBuffer | Uint8Array) {
  if (data instanceof Blob) return new Uint8Array(await data.arrayBuffer())
  return data instanceof Uint8Array ? data : new Uint8Array(data)
}

export function createAppHost(
  bridge: ShellBridge,
  status: ShellStatus
): AppHost {
  let origin = status.storedOrigin
  let launch = {
    runtimeConfig: status.runtimeConfig,
    launchError: status.launchError,
  }
  // Once forgotten, no address is stored until the app restarts, and the
  // shell refuses every socket meanwhile.
  let forgotten = false
  const stored = () => {
    if (origin === null) throw new Error("No deployment address is stored")
    return origin
  }
  const host: AppHost = {
    kind: "app",
    os: status.os,
    appVersion: status.appVersion,
    deploymentOrigin: () => origin,
    launch: () => launch,
    async connect(address) {
      // The shell refuses this too; asking it would only say the same.
      if (forgotten)
        throw asConnectError({ code: "restart_required", detail: "" })
      try {
        const result = await bridge.invoke<ConnectResult>(
          SHELL_COMMANDS.connect,
          { address }
        )
        origin = result.origin
        launch = { runtimeConfig: result.runtimeConfig, launchError: null }
        return result
      } catch (error) {
        throw asConnectError(error)
      }
    },
    async forget() {
      const result = await bridge.invoke<ForgetResult>(SHELL_COMMANDS.forget)
      forgotten = true
      origin = null
      launch = { runtimeConfig: null, launchError: null }
      return result
    },
    fetcher: () => nativeFetcher(bridge, stored()),
    socketConstructor: () => shellSocketConstructor(bridge, stored()),
    isExternalLink(href) {
      if (!href) return false
      try {
        const url = new URL(href, globalThis.location.href)
        return url.protocol === "https:"
      } catch {
        return false
      }
    },
    openExternal(url) {
      let parsed: URL
      try {
        parsed = new URL(url)
      } catch {
        return false
      }
      if (parsed.protocol !== "https:") return false
      bridge.openUrl(parsed.href).catch(() => undefined)
      return true
    },
    updates:
      status.os === "macos"
        ? {
            check: () =>
              bridge.invoke<ShellUpdateStatus>(SHELL_COMMANDS.updateCheck),
            install: async (onEvent) =>
              bridge.invoke<void>(SHELL_COMMANDS.updateInstall, {
                onEvent: await bridge.channel(onEvent),
              }),
            setAutomatic: (automatic) =>
              bridge.invoke<ShellUpdateStatus>(
                SHELL_COMMANDS.updateSetAutomatic,
                { automatic }
              ),
          }
        : undefined,
    async saveFile(data, name) {
      return bridge.invoke<boolean>(
        SHELL_COMMANDS.saveFile,
        await bytesOf(data),
        { headers: saveFileHeaders(name) }
      )
    },
    async readDeploymentFile(address) {
      if (origin === null) return undefined
      let url: URL
      try {
        url = new URL(address)
      } catch {
        return undefined
      }
      if (!isOnDeployment(url, origin)) return undefined
      const response = await nativeFetcher(bridge, origin)(url)
      return response.ok ? response.blob() : undefined
    },
    async saveDeploymentFile(address, name) {
      const file = await host.readDeploymentFile(address)
      return file ? host.saveFile(file, name) : false
    },
    guardLinks(target) {
      const onClick = (event: Event) => {
        if (event.defaultPrevented || !(event instanceof MouseEvent)) return
        const anchor =
          event.target instanceof Element
            ? event.target.closest("a[href]")
            : null
        if (
          !(anchor instanceof HTMLAnchorElement) ||
          anchor.hasAttribute("download")
        )
          return
        let url: URL
        try {
          url = new URL(anchor.href, globalThis.location.href)
        } catch {
          event.preventDefault()
          return
        }
        if (url.origin === globalThis.location.origin) return
        event.preventDefault()
        host.openExternal(url.href)
      }
      target.addEventListener("click", onClick)
      return () => target.removeEventListener("click", onClick)
    },
    listenForLinks(navigate) {
      let stopped = false
      let unlisten: (() => void) | undefined
      const deliver = (urls: string[] | null) => {
        if (stopped || origin === null) return
        for (const url of urls ?? []) {
          const pathname = resolveAppLink(url)
          if (pathname !== undefined) navigate(pathname)
        }
      }
      void bridge.deepLinks
        .current()
        .then(deliver)
        .catch(() => undefined)
      void bridge.deepLinks
        .listen(deliver)
        .then((stop) => {
          if (stopped) stop()
          else unlisten = stop
        })
        .catch(() => undefined)
      return () => {
        stopped = true
        unlisten?.()
      }
    },
  }
  return host
}
