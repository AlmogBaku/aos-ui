/**
 * The operator's preferences between the app's windows. Each window is its
 * own web view, and a change in one does not reach the other, so the settings
 * window tells the workspace window through the shell's events.
 */

const WORKSPACE_WINDOW = "main"

export type AppTheme = "light" | "system" | "dark"
export type AppLocale = "en" | "he"

const isAppTheme = (value: unknown): value is AppTheme =>
  value === "light" || value === "system" || value === "dark"
const isAppLocale = (value: unknown): value is AppLocale =>
  value === "en" || value === "he"

function announce(event: string, value: string) {
  void import("@tauri-apps/api/event")
    .then(({ emitTo }) => emitTo(WORKSPACE_WINDOW, event, value))
    .catch(() => undefined)
}

function onAnnounced<T>(
  name: string,
  accepts: (value: unknown) => value is T,
  handler: (value: T) => void
) {
  let stopped = false
  let unlisten: (() => void) | undefined
  void import("@tauri-apps/api/event")
    .then(({ listen }) =>
      listen<unknown>(name, (event) => {
        if (accepts(event.payload)) handler(event.payload)
      })
    )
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

/** From the settings window: the theme the operator chose. */
export const announceTheme = (theme: AppTheme) => announce("aos-theme", theme)

/** In the workspace window: each theme the settings window announces. */
export const onThemeAnnounced = (handler: (theme: AppTheme) => void) =>
  onAnnounced("aos-theme", isAppTheme, handler)

/** From the settings window: the language the operator chose. */
export const announceLocale = (locale: AppLocale) =>
  announce("aos-locale", locale)

/** In the workspace window: each language the settings window announces. */
export const onLocaleAnnounced = (handler: (locale: AppLocale) => void) =>
  onAnnounced("aos-locale", isAppLocale, handler)
