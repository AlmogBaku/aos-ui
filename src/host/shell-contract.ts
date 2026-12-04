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
   * The app must be closed and reopened first: an address was forgotten in
   * this run on a platform that cannot restart itself, or another origin is
   * already granted in this run.
   */
  | "restart_required"
  /** The shell itself failed (storing the address, granting it, or building its client). */
  | "shell_error"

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
}

/**
 * `forget_address()` clears the stored origin and restarts the app, which is
 * what drops the http grant. Where the platform cannot restart an app
 * (expected on iOS), it resolves with "restart_required" and the UI asks the
 * operator to close and reopen the app; until then the shell refuses every
 * socket and reports no stored origin.
 */
export type ForgetResult = "restarting" | "restart_required"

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

/** Command names, as registered in the shell's app manifest. */
export const SHELL_COMMANDS = {
  status: "shell_status",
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
} as const

/**
 * Plugins the page calls directly, each through a capability bound to the
 * main window and local content:
 * - http (`@tauri-apps/plugin-http` `fetch`): scope granted at run time by
 *   `connect`, for the stored origin only. Every request sets `Origin: ""`
 *   so that no `Origin` header is sent.
 * - opener (`openUrl`): `https:` links only.
 * - deep-link (`getCurrent`, `onOpenUrl`): the custom scheme below.
 * The websocket plugin's `connect` is never granted to the page.
 */
export const APP_LINK_SCHEME = "aos"
