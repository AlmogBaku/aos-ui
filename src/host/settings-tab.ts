import {
  SETTINGS_TAB_EVENT,
  SETTINGS_TABS,
  type SettingsTab,
} from "./shell-contract"

const isSettingsTab = (value: unknown): value is SettingsTab =>
  SETTINGS_TABS.includes(value as SettingsTab)

/**
 * The tab a new settings window was opened at: the shell loads the page as
 * `index.html?tab=agents` (`src-tauri/src/menu.rs`). Undefined for none or
 * an unknown name.
 */
export function requestedSettingsTab(search: string): SettingsTab | undefined {
  const tab = new URLSearchParams(search).get("tab")
  return isSettingsTab(tab) ? tab : undefined
}

/**
 * In the settings window: each tab the workspace window asks for while this
 * window is already open. Returns the unsubscribe function.
 */
export function onSettingsTabRequested(handler: (tab: SettingsTab) => void) {
  let stopped = false
  let unlisten: (() => void) | undefined
  void import("@tauri-apps/api/event")
    .then(({ listen }) =>
      listen<unknown>(SETTINGS_TAB_EVENT, (event) => {
        if (isSettingsTab(event.payload)) handler(event.payload)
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
