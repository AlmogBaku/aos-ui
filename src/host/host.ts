import type { WebSocketConstructor } from "@agentclientprotocol/sdk/experimental/ws-client"
import type { APP_PAGE_ORIGIN as FRAMING_APP_ORIGIN } from "@shared/listener-origins"

import { notificationLink, resolveAppLink } from "./app-links"
export { isAppPage } from "./detect"
import { isOnDeployment, nativeFetcher, type Fetcher } from "./native-fetch"
import {
  type APP_PAGE_ORIGIN,
  NOTIFICATION_COMMANDS,
  NOTIFICATION_EVENTS,
  NOTIFICATION_PLUGIN,
  NOTIFICATION_SETTINGS_URLS,
  PAIR_MAC_LINK,
  HAPTICS,
  SHELL_COMMANDS,
  type ConnectionMode,
  type ConnectError,
  type ConnectErrorCode,
  type ConnectResult,
  type ForgetResult,
  type ShellStatus,
  type ShellUpdateStatus,
  type Feel,
  type MacAccessHours,
  type MacPermission,
  type ShellMacAccess,
  type ShellMacInvite,
  type ShellMacQuestion,
  type ShellPairedMac,
  type ShellUpdateEvent,
  type SettingsTab,
  type TailscaleNodeName,
  type TailscaleNodeNameSet,
  type TailscaleSignIn,
  type TailscaleStatus,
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
  /** The stored address's mode, or null while none is stored. */
  mode(): ConnectionMode | null
  /**
   * The built-in Tailscale node's state and login, and whether the device
   * has its own Tailscale connection, as the shell reported them at launch.
   */
  readonly tailscaleAtLaunch: Pick<
    ShellStatus,
    "signIn" | "login" | "deviceTailscale"
  >
  /** The built-in Tailscale node. */
  readonly tailscale: AppTailscale
  /**
   * The deployment's runtime config as the shell fetched it at launch (JSON
   * text) or the reason it could not, for a stored origin; null for both
   * while none is stored.
   */
  launch(): { runtimeConfig: string | null; launchError: ConnectError | null }
  /**
   * Asks the shell to validate `address`, reached in `mode`, and, only on
   * success, store and grant it. Rejects with a `ConnectError`; nothing is
   * stored then.
   */
  connect(address: string, mode: ConnectionMode): Promise<ConnectResult>
  /**
   * Asks the shell to clear the stored origin and end its grant; on macOS
   * the app then restarts. Afterwards `connect` may take a new address.
   */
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
  /** Agents using this Mac, on macOS only; the settings window only. */
  readonly macAccess: AppMacAccess | undefined
  /** Answering for paired Macs, on iOS only. */
  readonly approvals: AppApprovals | undefined
  /**
   * Hands on how the phone leans from the way it is held, as parts to the
   * device's right and down from -1 to 1; iOS only. Never asks for a
   * permission. One listener at a time; returns the unsubscribe function.
   */
  readonly listenForTilt:
    | ((leaned: (right: number, down: number) => void) => () => void)
    | undefined
  /** Taps the phone once, on iOS only. */
  readonly feel: ((kind: Feel) => void) | undefined
  /** The settings window, on macOS only; undefined on iOS. */
  readonly settingsWindow: AppSettingsWindow | undefined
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
   * Hands each custom-scheme link, and each tapped notification's Session,
   * to `navigate` as the workspace path it names (`resolveAppLink`), and
   * drops every other link and every link that arrives while no address is
   * stored. A tap that launched the app is delivered once this listens.
   * Returns the unsubscribe function.
   */
  listenForLinks(navigate: (pathname: string) => void): () => void
  /** The OS's notifications and this device's APNs registration. */
  readonly notifications: AppNotifications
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

/** The OS's answer about notifications; `unsupported` when it gave none. */
export type AppNotificationPermission =
  | "granted"
  | "denied"
  | "default"
  | "unsupported"

export type AppNotifications = {
  /** The APNs environment that issues this build's device tokens. */
  readonly environment: ShellStatus["apnsEnvironment"]
  /** Whether the OS lets the app notify; never prompts. */
  permission(): Promise<AppNotificationPermission>
  /** Raises the OS prompt while it has not asked; otherwise answers as `permission`. */
  requestPermission(): Promise<AppNotificationPermission>
  /**
   * Registers with APNs and answers the device token as hex. Prompts while
   * the OS has not asked, so call it only once notifications are granted.
   */
  deviceToken(): Promise<string>
  /**
   * Opens where the OS lets the operator undo a refusal: System Settings'
   * Notifications pane on macOS, the app's Settings page on iOS.
   */
  openSystemSettings(): Promise<void>
}

export type AppTailscale = {
  /** Starts the built-in node (it asks for a sign-in the first time). */
  start(): Promise<TailscaleStatus>
  /** Its state, login and the online servers of its tailnet. */
  status(): Promise<TailscaleStatus>
  /**
   * Its state alone, without asking the tailnet's servers (the shell's
   * status read): cheap enough to poll while the workspace is open.
   */
  signIn(): Promise<TailscaleSignIn>
  /**
   * The servers of the device's own Tailscale app; macOS only, undefined on
   * iOS, where the person types the server's name.
   */
  readonly deviceServers: (() => Promise<TailscaleStatus>) | undefined
  /**
   * The built-in node's sign-in page in an in-app sheet that keeps the
   * person's Safari sign-ins, and its close for once the node is signed in;
   * iOS only, undefined on macOS, where the page opens in the browser.
   */
  readonly signInSheet:
    | { open(): Promise<boolean>; close(): Promise<void> }
    | undefined
  /** Signs the built-in node out and deletes its state. */
  signOut(): Promise<TailscaleStatus>
  /** The built-in node's name on the tailnet, and its default. */
  nodeName(): Promise<TailscaleNodeName>
  /** Sets the node's name; null is the default. */
  setNodeName(name: string | null): Promise<TailscaleNodeNameSet>
}

export type AppApprovals = {
  macs(): Promise<ShellPairedMac[]>
  /** Pairs with the Mac whose link `listenForMacs` gave. */
  pair(link: string): Promise<ShellPairedMac[]>
  remove(id: string): Promise<ShellPairedMac[]>
  /** What agents ask of the paired Macs that answer. */
  questions(): Promise<ShellMacQuestion[]>
  /** Answers one of them; a yes asks for Face ID first. */
  answer(question: string, yes: boolean): Promise<void>
  /**
   * Hands on the link of each Mac's QR code the Camera opened the app with;
   * nothing is paired until `pair`. Returns the unsubscribe function.
   */
  listenForMacs(found: (link: string) => void): () => void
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

export type AppMacAccess = {
  status(): Promise<ShellMacAccess>
  /** Turns it on or off; off ends a running permission. */
  set(enabled: boolean): Promise<ShellMacAccess>
  /** Has macOS ask for a permission, or opens its page in System Settings. */
  permit(permission: MacPermission, settings: boolean): Promise<void>
  /** Sets how long one yes can last. */
  setHours(hours: MacAccessHours): Promise<ShellMacAccess>
  /** What this agent connects with; brings the workspace window forward. */
  invite(agent: { id: string; name: string }): Promise<ShellMacInvite>
  /**
   * Cancels an agent's key and ends what it is doing; with `chat` it brings
   * the workspace window forward.
   */
  disconnect(id: string, chat: boolean): Promise<ShellMacAccess>
  /** The link that pairs one iPhone, for a QR code. */
  pair(): Promise<string>
  /** Removes a paired iPhone. */
  unpair(id: string): Promise<ShellMacAccess>
}

/** The macOS settings window, which iOS does not have. */
export type AppSettingsWindow = {
  /**
   * From the workspace window: opens the settings window at `tab`, or brings
   * the open one forward and moves it there.
   */
  open(tab: SettingsTab): Promise<void>
  /** From the settings window: closes it. */
  close(): Promise<void>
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
  "no_identity",
  "not_operator",
  "tailscale_sign_in",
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
  let mode = status.mode
  let proxyUrl = status.proxyUrl
  let tilting: Promise<unknown> = Promise.resolve()
  let launch = {
    runtimeConfig: status.runtimeConfig,
    launchError: status.launchError,
  }
  const stored = () => {
    if (origin === null) throw new Error("No deployment address is stored")
    return origin
  }
  // Every link the app was opened with, the one that launched it included.
  const listenForUrls = (found: (url: string) => void) => {
    let stopped = false
    let unlisten: (() => void) | undefined
    const deliver = (urls: string[] | null) => {
      if (!stopped) for (const url of urls ?? []) found(url)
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
  }
  const host: AppHost = {
    kind: "app",
    os: status.os,
    appVersion: status.appVersion,
    deploymentOrigin: () => origin,
    mode: () => mode,
    tailscaleAtLaunch: {
      signIn: status.signIn,
      login: status.login,
      deviceTailscale: status.deviceTailscale,
    },
    tailscale: {
      start: () =>
        bridge.invoke<TailscaleStatus>(SHELL_COMMANDS.tailscaleStart),
      status: () =>
        bridge.invoke<TailscaleStatus>(SHELL_COMMANDS.tailscaleStatus),
      signIn: async () =>
        (await bridge.invoke<ShellStatus>(SHELL_COMMANDS.status)).signIn,
      deviceServers:
        status.os === "macos"
          ? () =>
              bridge.invoke<TailscaleStatus>(
                SHELL_COMMANDS.tailscaleDeviceServers
              )
          : undefined,
      signInSheet:
        status.os === "ios"
          ? {
              open: () =>
                bridge.invoke<boolean>(SHELL_COMMANDS.tailscaleSignInOpen),
              close: () =>
                bridge.invoke<void>(SHELL_COMMANDS.tailscaleSignInClose),
            }
          : undefined,
      signOut: () =>
        bridge.invoke<TailscaleStatus>(SHELL_COMMANDS.tailscaleSignOut),
      nodeName: () =>
        bridge.invoke<TailscaleNodeName>(SHELL_COMMANDS.tailscaleNodeName),
      setNodeName: (name) =>
        bridge.invoke<TailscaleNodeNameSet>(
          SHELL_COMMANDS.tailscaleSetNodeName,
          { name }
        ),
    },
    launch: () => launch,
    async connect(address, connectionMode) {
      try {
        const result = await bridge.invoke<ConnectResult>(
          SHELL_COMMANDS.connect,
          { address, mode: connectionMode }
        )
        origin = result.origin
        mode = result.mode
        proxyUrl = result.proxyUrl
        launch = { runtimeConfig: result.runtimeConfig, launchError: null }
        return result
      } catch (error) {
        throw asConnectError(error)
      }
    },
    async forget() {
      const result = await bridge.invoke<ForgetResult>(SHELL_COMMANDS.forget)
      origin = null
      mode = null
      launch = { runtimeConfig: null, launchError: null }
      return result
    },
    fetcher: () => nativeFetcher(bridge, stored(), proxyUrl),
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
    macAccess:
      status.os === "macos"
        ? {
            status: () =>
              bridge.invoke<ShellMacAccess>(SHELL_COMMANDS.macAccessStatus),
            set: (enabled) =>
              bridge.invoke<ShellMacAccess>(SHELL_COMMANDS.macAccessSet, {
                enabled,
              }),
            setHours: (hours) =>
              bridge.invoke<ShellMacAccess>(SHELL_COMMANDS.macAccessSetHours, {
                hours,
              }),
            permit: (permission, settings) =>
              bridge.invoke<void>(SHELL_COMMANDS.macAccessPermit, {
                permission,
                settings,
              }),
            invite: ({ id, name }) =>
              bridge.invoke<ShellMacInvite>(SHELL_COMMANDS.macAccessInvite, {
                id,
                name,
              }),
            disconnect: (id, chat) =>
              bridge.invoke<ShellMacAccess>(
                SHELL_COMMANDS.macAccessDisconnect,
                { id, chat }
              ),
            pair: () => bridge.invoke<string>(SHELL_COMMANDS.macAccessPair),
            unpair: (id) =>
              bridge.invoke<ShellMacAccess>(SHELL_COMMANDS.macAccessUnpair, {
                id,
              }),
          }
        : undefined,
    approvals:
      status.os === "ios"
        ? {
            macs: () => bridge.invoke(SHELL_COMMANDS.approvalsMacs),
            pair: (link) =>
              bridge.invoke(SHELL_COMMANDS.approvalsPair, { link }),
            remove: (id) =>
              bridge.invoke(SHELL_COMMANDS.approvalsRemove, { id }),
            questions: () => bridge.invoke(SHELL_COMMANDS.approvalsQuestions),
            answer: (question, yes) =>
              bridge.invoke(SHELL_COMMANDS.approvalsAnswer, { question, yes }),
            listenForMacs: (found) =>
              listenForUrls((url) => {
                if (url.startsWith(PAIR_MAC_LINK)) found(url)
              }),
          }
        : undefined,
    listenForTilt:
      status.os === "ios"
        ? (leaned) => {
            // In order, so the stop of one listener cannot end the next.
            const run = (step: () => Promise<unknown>) => {
              tilting = tilting.then(step).catch(() => undefined)
            }
            run(async () =>
              bridge.invoke(SHELL_COMMANDS.tiltStart, {
                onLean: await bridge.channel<[number, number]>((lean) =>
                  leaned(...lean)
                ),
              })
            )
            return () => run(() => bridge.invoke(SHELL_COMMANDS.tiltStop))
          }
        : undefined,
    feel:
      status.os === "ios"
        ? (kind) => {
            const [command, args] = HAPTICS[kind]
            void bridge.invoke(command, args).catch(() => undefined)
          }
        : undefined,
    settingsWindow:
      status.os === "macos"
        ? {
            open: (tab) =>
              bridge.invoke<void>(SHELL_COMMANDS.settingsOpen, { tab }),
            close: () => bridge.invoke<void>(SHELL_COMMANDS.settingsClose),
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
      const response = await nativeFetcher(bridge, origin, proxyUrl)(url)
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
      const unlisten: Array<() => void> = []
      const deliver = (urls: string[] | null) => {
        if (stopped || origin === null) return
        for (const url of urls ?? []) {
          const pathname = resolveAppLink(url)
          if (pathname !== undefined) navigate(pathname)
        }
      }
      const keep = (stop: () => void) => {
        if (stopped) stop()
        else unlisten.push(stop)
      }
      keep(listenForUrls((url) => deliver([url])))
      // A tap opens its Session as the link naming it would.
      void bridge
        .pluginListener(
          NOTIFICATION_PLUGIN,
          NOTIFICATION_EVENTS.tapped,
          (tap) => {
            const link = notificationLink(tap)
            if (link !== undefined) deliver([link])
          }
        )
        .then(async (stop) => {
          keep(stop)
          // Only now may the plugin hand over a tap that launched the app.
          if (!stopped)
            await bridge.invoke(NOTIFICATION_COMMANDS.tapListenerActive, {
              active: true,
            })
        })
        .catch(() => undefined)
      return () => {
        stopped = true
        for (const stop of unlisten.splice(0)) stop()
      }
    },
    notifications: {
      environment: status.apnsEnvironment,
      async permission() {
        try {
          const granted = await bridge.invoke<boolean | null>(
            NOTIFICATION_COMMANDS.permission
          )
          return granted === null ? "default" : granted ? "granted" : "denied"
        } catch {
          return "unsupported"
        }
      },
      async requestPermission() {
        try {
          const answer = await bridge.invoke<string>(
            NOTIFICATION_COMMANDS.requestPermission
          )
          return answer === "granted" || answer === "denied"
            ? answer
            : "default"
        } catch {
          return "unsupported"
        }
      },
      deviceToken: () =>
        bridge.invoke<string>(NOTIFICATION_COMMANDS.deviceToken),
      openSystemSettings: () =>
        bridge.openUrl(NOTIFICATION_SETTINGS_URLS[status.os]),
    },
  }
  return host
}

/** What one touch sets off, a button and the menu it opens, is one tap. */
const FEEL_ONCE_MS = 120
let feltAt = -Infinity

/** Taps the phone once where it can; anywhere else nothing happens. */
export function feel(kind: Feel): void {
  const host = currentHost()
  if (host.kind !== "app" || !host.feel) return
  const now = performance.now()
  if (now - feltAt < FEEL_ONCE_MS) return
  feltAt = now
  host.feel(kind)
}
