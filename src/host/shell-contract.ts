/**
 * The contract between the bundled UI and the native shell (`src-tauri`).
 *
 * The shell implements these commands and events; the host module is their
 * only caller. Names and shapes here are the single source for both sides:
 * the Rust commands in `src-tauri/src` use the same command names (snake
 * case), argument names (camel case, as Tauri maps them) and serialized
 * shapes.
 *
 * The shell, not the page, owns the deployment address. It stores it,
 * validates it, grants the http plugin exactly that origin at run time, and is
 * the only way to open a socket.
 */

/** The page origin of the bundled UI inside the app on macOS and iOS. */
export const APP_PAGE_ORIGIN = "tauri://localhost"

/**
 * How the app reaches the stored address:
 * - `tailscale`: the app's built-in Tailscale node. The shell's local HTTP
 *   CONNECT proxy (on `127.0.0.1`) sends the stored gateway host, on its port
 *   and the MCP App sandbox port, over the tailnet, and every other host over
 *   the normal network. The webviews, the page's http plugin (`proxyUrl`),
 *   and the shell's own requests and socket go through it.
 * - `device`: the device's own Tailscale connection; the normal network, no
 *   proxy.
 * - `address`: a plain address on the normal network, no proxy.
 * The address file always carries the mode; a file without one is refused
 * and the app shows onboarding again.
 */
export type ConnectionMode = "tailscale" | "device" | "address"

/** The built-in Tailscale node's state. */
export type TailscaleSignIn =
  /** Not started in this run, or signed out. */
  | "off"
  | "starting"
  /** Waiting for someone to open `signInUrl`. */
  | "needs_login"
  /** Signed in; a tailnet admin must approve the device. */
  | "needs_approval"
  | "running"
  | "stopped"

/** One online node of a tailnet. */
export type TailnetServer = {
  /** The MagicDNS name, without the trailing dot (`aos.tail1234.ts.net`). */
  name: string
  hostName: string
  /**
   * A Harness Gateway: it answered the shell's `GET /api/v1/healthz` with
   * `service: "harness-gw"`. No tag is needed.
   */
  gateway: boolean
  os: string
}

/**
 * `tailscale_start()`, `tailscale_status()`, `tailscale_device_servers()`
 * and `tailscale_sign_out()` answer this. `servers` holds online nodes only:
 * gateways first, then the other nodes, each by name. The shell finds the
 * gateways by asking each online node, so a running status takes up to a
 * couple of seconds.
 */
export type TailscaleStatus = {
  signIn: TailscaleSignIn
  /** The URL to open to sign in, while `signIn` is `needs_login`. */
  signInUrl: string | null
  /** The signed-in login (`dana@example.com`). */
  login: string | null
  servers: TailnetServer[]
}

/**
 * `tailscale_node_name()` answers this: the built-in node's name on the
 * tailnet. Unless the operator set one, it is `defaultName`, made from the
 * device's host name by the gateway's rule with `-aos-app` at the end
 * (`danas-macbook-pro-aos-app`; `iphone-aos-app` on iOS, which names no
 * device to apps).
 */
export type TailscaleNodeName = {
  name: string
  defaultName: string
  /** The operator set `name`; false while it is `defaultName`. */
  custom: boolean
}

/**
 * `tailscale_set_node_name({ name })` answers this. `now`: the running node
 * took the name (its LocalAPI prefs edit, reported to the coordination
 * server at once), or the node is not started and starts with it.
 * `after_restart`: the running node could not take it; it does when the app
 * restarts. The shell never signs the node out to rename it.
 */
export type TailscaleNodeNameSet = TailscaleNodeName & {
  applied: "now" | "after_restart"
}

/** `shell_status`: what the shell knows at launch. */
export type ShellStatus = {
  /** The stored deployment origin (`https://host[:port]`), or null. */
  storedOrigin: string | null
  /**
   * The deployment's runtime config as fetched and validated at launch for a
   * stored origin (JSON text), or null when nothing is stored or the fetch
   * failed. `launchError` says why it failed.
   */
  runtimeConfig: string | null
  launchError: ConnectError | null
  os: "macos" | "ios"
  appVersion: string
  /** The stored address's mode, or null while none is stored. */
  mode: ConnectionMode | null
  /** The built-in Tailscale node's state, and its login once signed in. */
  signIn: TailscaleSignIn
  login: string | null
  /**
   * The device has its own Tailscale connection (one of its addresses is in
   * `100.64.0.0/10` or `fd7a:115c:a1e0::/48`).
   */
  deviceTailscale: boolean
  /**
   * The local proxy every request to the deployment goes through, in the
   * `tailscale` mode (`http://127.0.0.1:<port>`); null otherwise.
   */
  proxyUrl: string | null
  /**
   * The APNs environment that issues this build's device tokens, as its
   * `aps-environment` entitlement names it: `sandbox` for a debug build,
   * `production` for a release build, unless the build set
   * `AOS_UI_APNS_ENVIRONMENT`.
   */
  apnsEnvironment: "sandbox" | "production"
}

/**
 * Why `connect` refused, or why the launch-time read of the stored
 * deployment's `/runtime-config.json` failed. A `connect` refusal stores
 * nothing and grants nothing, except when storing the address fails
 * (`shell_error`): the origin then stays granted for the rest of the run. At
 * launch the stored origin is granted again before that read, and a failed
 * read leaves it stored and granted.
 */
export type ConnectErrorCode =
  /** Not a bare `https://host[:port]` origin: wrong scheme, a path, a query, credentials, a pattern character. */
  | "invalid_address"
  /** DNS, TCP or TLS failure, or a timeout. */
  | "unreachable"
  /** `/runtime-config.json` was missing, not JSON, or not a config this app can use. */
  | "invalid_config"
  /** A response redirected to another host; it was not followed. */
  | "redirect_refused"
  /** The gateway answered 421: the deployment does not accept this address as its public origin. */
  | "wrong_host"
  /** The gateway read failed in another way; `detail` carries the HTTP status. */
  | "gateway_error"
  /**
   * The app must be closed and reopened first: this address was forgotten
   * earlier in this run (its grant cannot be given back until the app
   * restarts), another origin is already granted, or the `tailscale` mode
   * was chosen in a run whose window opened without the proxy.
   */
  | "restart_required"
  /** The shell itself failed (storing the address, granting it, or building its client). */
  | "shell_error"
  /** The gateway answered 401: no Tailscale identity reached it (for instance, not through the tailnet). */
  | "no_identity"
  /** The gateway answered 403: the signed-in login is not an operator. */
  | "not_operator"
  /**
   * In the `tailscale` mode, the deployment could not be reached because the
   * built-in node needs a person: it was signed out (removed from the
   * tailnet, its key expired; `TailscaleSignIn` `needs_login`) or waits for
   * approval (`needs_approval`). The UI signs it in again and keeps the
   * stored address.
   */
  | "tailscale_sign_in"

export type ConnectError = {
  code: ConnectErrorCode
  /** A short technical detail for the diagnostics line; never shown as the main message. */
  detail: string
}

/** `connect({ address })` resolves with this, or rejects with a `ConnectError`. */
export type ConnectResult = {
  /** The normalized origin that is now stored and granted. */
  origin: string
  /** The deployment's runtime config (JSON text), as fetched by the shell. */
  runtimeConfig: string
  mode: ConnectionMode
  /** As `ShellStatus.proxyUrl`. */
  proxyUrl: string | null
}

/**
 * `forget_address()` clears the stored origin and ends its http grant in this
 * run: the shell tells the http plugin to deny that origin to every window,
 * ends the page's open requests and every shell socket, and reports no
 * stored origin, so `socket_open` refuses until a new address connects with
 * its own grant. The forgotten origin cannot be connected to again until the
 * app restarts (`restart_required`). On macOS the app then restarts
 * ("restarting"). On iOS it resolves with "forgotten", and the UI goes to the
 * address entry, reloading the page when the workspace was open.
 */
export type ForgetResult = "restarting" | "forgotten"

/**
 * Events of one shell socket, delivered on the `Channel` passed to
 * `socket_open({ url, onEvent })`. `url` must be `wss://` on exactly the
 * stored host and port; the shell refuses anything else. `socket_open`
 * resolves with the socket id once the upgrade completed.
 */
export type ShellSocketEvent =
  | { kind: "text"; data: string }
  /** A binary frame, base64. The gateway's ACP wire is text; this is here so a frame is never dropped silently. */
  | { kind: "binary"; data: string }
  /** The peer's close frame, unchanged. */
  | { kind: "close"; code: number | null; reason: string | null }
  | { kind: "error"; message: string }
  /** The stream ended without a close frame. */
  | { kind: "ended" }

/**
 * A newer release on macOS: `available` until it installs (on Update now, or
 * by itself when updates are automatic), `installing`, then `installed`,
 * which runs after a restart. The page never sees or sets the update address
 * or key.
 */
export type ShellUpdate = {
  version: string
  state: "available" | "installing" | "installed"
}

/**
 * `update_check()` and `update_set_automatic({ automatic })` on macOS:
 * whether updates install by themselves (on unless the operator turned them
 * off), and the newer release, or null. The shell looks at launch and every
 * few hours, and answers an update it already found without asking again.
 * With updates automatic it installs what it finds and restarts the app once
 * no window has focus and no socket frame has passed for a while.
 */
export type ShellUpdateStatus = {
  automatic: boolean
  update: ShellUpdate | null
}

/**
 * Events of `update_install({ onEvent })`, which downloads the found update,
 * verifies its signature, installs it over the app and restarts; with one
 * already installed it only restarts. It resolves only if the restart did not
 * happen, and rejects when the download, the check or the install failed; the
 * update stays found for another try.
 */
export type ShellUpdateEvent =
  | { kind: "started"; contentLength: number | null }
  | { kind: "progress"; chunkLength: number }
  | { kind: "finished" }

/**
 * `mac_access_status()` and `mac_access_set({ enabled })` on macOS: whether
 * agents may ask to use this Mac, and which connected. `url` is null
 * while this Mac is not on Tailscale. Turning it off ends what they are
 * doing and keeps them. No command allows a request: only the shell's own
 * dialog and a paired iPhone do.
 *
 * `mac_access_invite({ id, name })` makes what one agent connects with, and
 * `mac_access_disconnect({ id, chat })` cancels its key; `chat` shows the
 * workspace window, where the agent is asked to remove this Mac.
 *
 * `mac_access_pair()` answers the link that pairs one iPhone, once, within ten
 * minutes; it fails while an agent may use this Mac. `mac_access_unpair({ id })`
 * removes one.
 *
 * `mac_access_permit({ permission, settings })` has macOS ask the person for
 * one permission, or with `settings` opens its page in System Settings.
 */
export type MacPermission = "control" | "screen"

/** What `mac_access_set_hours` takes. */
export const MAC_ACCESS_HOURS = [1, 2, 4, 8] as const
export type MacAccessHours = (typeof MAC_ACCESS_HOURS)[number]

/** An agent that connected to this Mac, or is about to. */
export type ShellMacAgent = {
  id: string
  name: string
  /**
   * `connecting` while its code waits, `disconnected` until it reaches the Mac
   * with its key, `using` while it may use the Mac.
   */
  state: "connecting" | "disconnected" | "connected" | "using"
  /** The machine its key works from; null before it connected. */
  machine: string | null
  /** When it last used this Mac, in Unix seconds; null when it has not. */
  usedAt: number | null
}

/** An iPhone that may answer when an agent asks. */
export type ShellMacPhone = {
  id: string
  name: string
  /** When it was paired, in Unix seconds. */
  paired: number
}

/** What one agent needs to connect. The code works once, for ten minutes. */
export type ShellMacInvite = {
  /** Where the code is swapped for the agent's key. */
  connect: string
  code: string
}

export type ShellMacAccess = {
  enabled: boolean
  /** This Mac's name among an agent's MCP servers, and its address there. */
  name: string
  url: string | null
  agents: ShellMacAgent[]
  phones: ShellMacPhone[]
  /** What macOS lets AOS do now: use other apps, and see their windows. */
  permissions: Record<MacPermission, boolean>
  /** How long one yes can last. */
  hours: MacAccessHours
}

/** iOS: a Mac this iPhone answers for (`src-tauri/src/approvals.rs`). */
export type ShellPairedMac = {
  id: string
  name: string
  /**
   * How it took the last look for questions, null before the first:
   * `removed` once it no longer knows this iPhone.
   */
  state: "ready" | "away" | "removed" | null
}

/** iOS: what an agent asks of a paired Mac. */
export type ShellMacQuestion = {
  macId: string
  mac: string
  id: string
  agent: string
  hours: MacAccessHours
  /** The Mac is locked, so it takes no yes now. */
  locked: boolean
}

/**
 * A small tap of the phone, named for what it says: a held row's
 * menu lifted, the person's words left, a button's menu opened or a swipe
 * reached where letting go acts, an Agent finished, or something was allowed.
 */
export type Feel = "lift" | "send" | "tick" | "done" | "success"

/**
 * What the haptics plugin plays for each. iOS plays none of it while the
 * person has System Haptics turned off.
 */
export const HAPTICS = {
  lift: ["plugin:haptics|impact_feedback", { style: "medium" }],
  send: ["plugin:haptics|impact_feedback", { style: "light" }],
  tick: ["plugin:haptics|selection_feedback", {}],
  done: ["plugin:haptics|impact_feedback", { style: "soft" }],
  success: ["plugin:haptics|notification_feedback", { type: "success" }],
} as const satisfies Record<
  Feel,
  readonly [command: string, args: Record<string, unknown>]
>

/** Command names, as registered in the shell's app manifest. */
export const SHELL_COMMANDS = {
  status: "shell_status",
  /**
   * `connect({ address, mode })`. The `tailscale` mode is refused with
   * `restart_required` in a run whose window opened without the proxy (a
   * stored `device` or `address` mode).
   */
  connect: "connect",
  forget: "forget_address",
  socketOpen: "socket_open",
  /** `socket_send({ id, text })` */
  socketSend: "socket_send",
  /** `socket_close({ id, code, reason })` */
  socketClose: "socket_close",
  /**
   * `save_file`: the raw IPC body is the file's bytes and the `file-name`
   * header its suggested name. The shell shows the system save dialog and
   * writes the bytes itself; it resolves with true when saved and false when
   * the operator cancelled. The page gets no fs or dialog permission.
   */
  saveFile: "save_file",
  /** `update_check()`, macOS only. */
  updateCheck: "update_check",
  /** `update_install({ onEvent })`, macOS only. */
  updateInstall: "update_install",
  /** `update_set_automatic({ automatic })`, macOS settings window only. */
  updateSetAutomatic: "update_set_automatic",
  /** `mac_access_status()`, macOS: Settings and onboarding. */
  macAccessStatus: "mac_access_status",
  /** `mac_access_set({ enabled })`, macOS: Settings and onboarding. */
  macAccessSet: "mac_access_set",
  /** `mac_access_set_hours({ hours })`, macOS settings window only. */
  macAccessSetHours: "mac_access_set_hours",
  /** `mac_access_permit({ permission, settings })`, macOS: Settings and onboarding. */
  macAccessPermit: "mac_access_permit",
  /** `mac_access_invite({ id, name })`, macOS settings window only. */
  macAccessInvite: "mac_access_invite",
  /** `mac_access_disconnect({ id, chat })`, macOS settings window only. */
  macAccessDisconnect: "mac_access_disconnect",
  /** `mac_access_pair()`, macOS settings window only. */
  macAccessPair: "mac_access_pair",
  /** `mac_access_unpair({ id })`, macOS settings window only. */
  macAccessUnpair: "mac_access_unpair",
  /** `approvals_macs()`, iOS only, as are the next four. */
  approvalsMacs: "approvals_macs",
  /**
   * `approvals_pair({ link })`: the link of a Mac's QR code. Fails with one
   * of `PAIR_REFUSED` when the Mac says no, else because it was not reached.
   */
  approvalsPair: "approvals_pair",
  /** `approvals_remove({ id })` */
  approvalsRemove: "approvals_remove",
  /** `approvals_questions()`: what waits on every paired Mac. */
  approvalsQuestions: "approvals_questions",
  /** `approvals_answer({ question, yes })`: a yes asks for Face ID. */
  approvalsAnswer: "approvals_answer",
  /** `tilt_start({ onLean })`, iOS only: a channel of `[right, down]`. */
  tiltStart: "tilt_start",
  tiltStop: "tilt_stop",
  /** `tailscale_start()`: starts the built-in node; answers its status. */
  tailscaleStart: "tailscale_start",
  /** `tailscale_status()`: the built-in node's state and its tailnet's servers. */
  tailscaleStatus: "tailscale_status",
  /**
   * `tailscale_device_servers()`, macOS: the servers of the device's own
   * Tailscale app, through its local API. Rejects on iOS.
   */
  tailscaleDeviceServers: "tailscale_device_servers",
  /**
   * `tailscale_sign_out()`: signs the built-in node out (its key expires at
   * the coordination server, waited for a few seconds; the device stays in
   * the tailnet's machine list until an admin removes it) and deletes its
   * state. The stored address stays here; the Settings UI forgets it next.
   */
  tailscaleSignOut: "tailscale_sign_out",
  /**
   * `tailscale_sign_in_open()`, iOS: shows the built-in node's own sign-in
   * page in an in-app sheet that shares Safari's sign-ins; false when the
   * node has no page to show.
   */
  tailscaleSignInOpen: "tailscale_sign_in_open",
  /** `tailscale_sign_in_close()`, iOS: closes that sheet, if it is open. */
  tailscaleSignInClose: "tailscale_sign_in_close",
  /** `tailscale_node_name()`: the built-in node's name on the tailnet. */
  tailscaleNodeName: "tailscale_node_name",
  /**
   * `tailscale_set_node_name({ name })`: stores the operator's name for the
   * built-in node, one DNS label (1 to 63 of `a-z`, `0-9` and `-`, no `-` at
   * either end), or null for the default; the shell refuses anything else.
   */
  tailscaleSetNodeName: "tailscale_set_node_name",
  /**
   * `settings_open({ tab })`, macOS workspace window: opens the settings
   * window at `tab`, or brings the open one forward and sends it
   * `SETTINGS_TAB_EVENT`.
   */
  settingsOpen: "settings_open",
  /** `settings_close()`, macOS settings window: closes it. */
  settingsClose: "settings_close",
} as const

/** The settings window's tabs, as `settings_open` and its page name them. */
export const SETTINGS_TABS = [
  "general",
  "server",
  "agents",
  "computer",
  "notifications",
] as const
export type SettingsTab = (typeof SETTINGS_TABS)[number]

/** The shell's event that moves the open settings window to a tab. */
export const SETTINGS_TAB_EVENT = "aos-settings-tab"

/**
 * The notifications plugin (`tauri-plugin-notifications`, registered in
 * `src-tauri/src/lib.rs`), called by command name since its JS package is not
 * a dependency. Its `push-notifications` feature registers with APNs.
 */
export const NOTIFICATION_PLUGIN = "notifications"

export const NOTIFICATION_COMMANDS = {
  /** `is_permission_granted()`: true, false, or null while the OS has not asked. Never prompts. */
  permission: "plugin:notifications|is_permission_granted",
  /** `request_permission()`: raises the OS prompt the first time; `granted`, `denied` or `prompt`. */
  requestPermission: "plugin:notifications|request_permission",
  /**
   * `register_for_push_notifications()`: registers with APNs and answers the
   * device token as hex. Prompts first while the OS has not asked.
   */
  deviceToken: "plugin:notifications|register_for_push_notifications",
  /**
   * `set_click_listener_active({ active })`: the plugin holds a tap that
   * launched the app until a listener says it is there.
   */
  tapListenerActive: "plugin:notifications|set_click_listener_active",
} as const

export const NOTIFICATION_EVENTS = {
  /**
   * A tap on a notification's body: `{ id, data }`, where `data` holds the
   * notification's top-level string fields. An APNs notification from the
   * gateway carries `agentId`, `sessionId`, `category` and `occurredAt`.
   */
  tapped: "notificationClicked",
} as const

/**
 * Where the OS lets the operator undo a refusal: the Notifications pane of
 * System Settings on macOS, the app's own page of Settings on iOS.
 */
export const NOTIFICATION_SETTINGS_URLS = {
  macos: "x-apple.systempreferences:com.apple.Notifications-Settings.extension",
  ios: "app-settings:",
} as const

/**
 * Plugins the page calls directly, each through a capability bound to the
 * main window and local content:
 * - http (`@tauri-apps/plugin-http` `fetch`): scope granted at run time by
 *   `connect`, for the stored origin only. Every request sets `Origin: ""`
 *   so that no `Origin` header is sent, and in the `tailscale` mode names
 *   the local proxy (`proxy: { all: proxyUrl }`).
 * - opener (`openUrl`): `https:` links, and the OS's notification settings
 *   (`NOTIFICATION_SETTINGS_URLS`).
 * - notifications: the commands and event above.
 * - deep-link (`getCurrent`, `onOpenUrl`): the custom scheme below.
 * The websocket plugin's `connect` is never granted to the page.
 */
export const APP_LINK_SCHEME = "aos"

/** Why a Mac refused to pair: its code ended, or an agent may use it now. */
export const PAIR_REFUSED = { code: "code", inUse: "in-use" } as const

/** How the link of a Mac's QR code starts, which `approvals_pair` takes. */
export const PAIR_MAC_LINK = "aos://pair-mac/?"
