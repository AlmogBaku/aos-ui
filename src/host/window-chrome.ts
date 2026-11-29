import { appWindowLabel, isAppPage } from "./detect"

/** The app's window as the stylesheet sees it: `data-app` on the root. */
type AppWindowKind = "macos" | "ios"

function appWindowKind(scope: typeof globalThis): AppWindowKind {
  // An iPad's web view calls itself a Mac; only a real one has no touch.
  const { userAgent, maxTouchPoints } = scope.navigator
  return /iPhone|iPad|iPod/u.test(userAgent) || maxTouchPoints > 0
    ? "ios"
    : "macos"
}

/** The band at the top of the window that drags it, in CSS pixels. */
export const WINDOW_DRAG_BAND = 52

/** What a press must not land on to drag the window. */
const INTERACTIVE =
  'a, button, input, textarea, select, summary, label, [role="button"], [role="tab"], [role="link"], [role="menuitem"], [contenteditable], [draggable="true"]'

/** Whether a press at `event` is on the window's bare top band. */
export function isWindowDragPress(event: MouseEvent): boolean {
  return (
    event.button === 0 &&
    event.clientY < WINDOW_DRAG_BAND &&
    event.target instanceof Element &&
    event.target.closest(INTERACTIVE) === null
  )
}

/**
 * Marks the page as the app's before anything renders, so the stylesheet
 * drops the inset frame (the window is the frame) and, on macOS, keeps the
 * corner under the window buttons clear. The macOS window has no title bar,
 * so a press on the bare top band of the page drags the window and a double
 * click there zooms it, as a title bar would. In full screen macOS hides the
 * buttons and the corner goes back to the page. Does nothing in a browser,
 * and nothing the second time.
 */
export function installAppWindowChrome(scope: typeof globalThis = globalThis) {
  if (!isAppPage(scope)) return
  const root = scope.document.documentElement
  if (root.dataset.app) return
  const kind = appWindowKind(scope)
  root.dataset.app = kind
  // Only the workspace window is without a title bar.
  if (kind !== "macos" || appWindowLabel(scope) !== "main") {
    if (kind === "macos") root.dataset.appWindow = "titled"
    return
  }

  const syncFullScreen = () => {
    root.toggleAttribute(
      "data-app-fullscreen",
      scope.innerHeight >= scope.screen.height
    )
  }
  syncFullScreen()
  scope.addEventListener("resize", syncFullScreen)

  // Loaded now: a drag has to start while the button is still down.
  const core = import("@tauri-apps/api/core")
  scope.document.addEventListener("mousedown", (event) => {
    if (!isWindowDragPress(event)) return
    const command =
      event.detail === 2
        ? "plugin:window|internal_toggle_maximize"
        : "plugin:window|start_dragging"
    if (event.detail > 2) return
    event.preventDefault()
    void core.then(({ invoke }) => invoke(command)).catch(() => undefined)
  })
}
