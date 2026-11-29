import { APP_PAGE_ORIGIN } from "./shell-contract"

/**
 * Whether this page is the app's: served at the app's page origin with the
 * Tauri bridge present. A browser can be at neither. Its own module, so the
 * first chunk a browser loads carries this check and nothing of the app.
 */
export function isAppPage(scope: typeof globalThis = globalThis): boolean {
  return (
    scope.location?.origin === APP_PAGE_ORIGIN &&
    typeof (scope as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ ===
      "object"
  )
}

/** The label of the app window this page is in ("main", "settings"), or undefined in a browser. */
export function appWindowLabel(
  scope: typeof globalThis = globalThis
): string | undefined {
  if (!isAppPage(scope)) return undefined
  const internals = (
    scope as {
      __TAURI_INTERNALS__?: {
        metadata?: { currentWindow?: { label?: unknown } }
      }
    }
  ).__TAURI_INTERNALS__
  const label = internals?.metadata?.currentWindow?.label
  return typeof label === "string" ? label : "main"
}

/** The label of the app's settings window, as the shell opens it. */
export const SETTINGS_WINDOW_LABEL = "settings"
