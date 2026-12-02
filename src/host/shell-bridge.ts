/**
 * What the host module needs from the Tauri runtime, as one seam: the shell's
 * commands, a `Channel`, and the three plugins the page calls directly. The
 * real bridge loads the `@tauri-apps/*` packages lazily, so neither the
 * browser bundle's first chunks nor any test depends on a Tauri runtime; tests
 * hand the host a fake bridge instead.
 *
 * Only `src/host/` imports `@tauri-apps/*`
 * (`test/architecture/host-boundary.test.ts`).
 */

/** An IPC argument: named arguments, or a raw body. */
export type ShellArgs = Record<string, unknown> | Uint8Array | ArrayBuffer

export type ShellBridge = {
  invoke<T>(
    command: string,
    args?: ShellArgs,
    options?: { headers: Record<string, string> }
  ): Promise<T>
  /**
   * A channel to pass as a command argument, opaque to the caller;
   * `onEvent` receives each message the shell writes to it.
   */
  channel<T>(onEvent: (message: T) => void): Promise<unknown>
  /** The http plugin's `fetch`, whose scope the shell grants at run time. */
  httpFetch(input: string, init?: RequestInit): Promise<Response>
  /** The opener plugin's `openUrl`. */
  openUrl(url: string): Promise<void>
  /** The deep-link plugin: the links the app was opened with, and later ones. */
  deepLinks: {
    current(): Promise<string[] | null>
    listen(handler: (urls: string[]) => void): Promise<() => void>
  }
}

/** The bridge to the real Tauri runtime, each package loaded on first use. */
export function tauriBridge(): ShellBridge {
  const core = () => import("@tauri-apps/api/core")
  const deepLink = () => import("@tauri-apps/plugin-deep-link")
  return {
    invoke: async (command, args, options) =>
      (await core()).invoke(command, args, options),
    channel: async <T>(onEvent: (message: T) => void) =>
      new (await core()).Channel<T>(onEvent),
    httpFetch: async (input, init) =>
      (await import("@tauri-apps/plugin-http")).fetch(input, init),
    openUrl: async (url) =>
      (await import("@tauri-apps/plugin-opener")).openUrl(url),
    deepLinks: {
      current: async () => (await deepLink()).getCurrent(),
      listen: async (handler) => (await deepLink()).onOpenUrl(handler),
    },
  }
}
