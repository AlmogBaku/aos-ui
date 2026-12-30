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

/** The settings window's band: its title and its tabs. */
const SETTINGS_DRAG_BAND = 88

/** What a press must not land on to drag the window. */
const INTERACTIVE =
  'a, button, input, textarea, select, summary, label, [role="button"], [role="tab"], [role="link"], [role="menuitem"], [contenteditable], [draggable="true"]'

/** Whether a press at `event` is on the window's bare top band. */
export function isWindowDragPress(
  event: MouseEvent,
  band = WINDOW_DRAG_BAND
): boolean {
  return (
    event.button === 0 &&
    event.clientY < band &&
    event.target instanceof Element &&
    event.target.closest(INTERACTIVE) === null
  )
}

/**
 * Marks the page as the app's before anything renders, so the stylesheet
 * drops the inset frame (the window is the frame) and, on macOS, keeps the
 * corner under the window buttons clear. The macOS windows have no title bar,
 * so a press on the bare top band of the page drags the window, and a double
 * click there zooms the workspace window, as a title bar would. In full
 * screen macOS hides the buttons and the corner goes back to the page. Does
 * nothing in a browser, and nothing the second time.
 */
export function installAppWindowChrome(scope: typeof globalThis = globalThis) {
  if (!isAppPage(scope)) return
  const root = scope.document.documentElement
  if (root.dataset.app) return
  const kind = appWindowKind(scope)
  root.dataset.app = kind
  if (kind === "ios") {
    keepAboveKeyboard(scope, root)
    return
  }
  const settings = appWindowLabel(scope) !== "main"
  if (settings) root.dataset.appWindow = "settings"

  // `data-app-fullscreen` comes from the shell (`src-tauri/src/full_screen.rs`):
  // under a camera housing a full screen window is shorter than the screen,
  // so the page cannot tell by its size.

  // Loaded now: a drag has to start while the button is still down.
  const core = import("@tauri-apps/api/core")
  scope.document.addEventListener("mousedown", (event) => {
    if (!isWindowDragPress(event, settings ? SETTINGS_DRAG_BAND : undefined))
      return
    const command =
      event.detail === 2
        ? "plugin:window|internal_toggle_maximize"
        : "plugin:window|start_dragging"
    // The settings window does not zoom.
    if (event.detail > (settings ? 1 : 2)) return
    event.preventDefault()
    void core.then(({ invoke }) => invoke(command)).catch(() => undefined)
  })
}

/**
 * iOS lays the keyboard over the web view instead of resizing the page, then
 * pans the page to reveal the focused field, which carries the header off the
 * screen. The visible height is published as `--app-viewport-height` (and
 * `data-app-keyboard` while the keyboard is up); the page is pinned to that
 * height, so the workspace ends where the keyboard begins and there is
 * nothing to pan.
 */
function keepAboveKeyboard(scope: typeof globalThis, root: HTMLElement) {
  const viewport = scope.visualViewport
  if (!viewport) return
  // The keyboard-free height, to tell the keyboard from a rotation.
  let tallest = 0
  let width = 0
  const sync = () => {
    const height = Math.round(viewport.height)
    if (Math.round(viewport.width) !== width) {
      width = Math.round(viewport.width)
      tallest = height
    }
    tallest = Math.max(tallest, height)
    root.style.setProperty("--app-viewport-height", `${height}px`)
    root.toggleAttribute("data-app-keyboard", tallest - height > 80)
    if (viewport.offsetTop > 0 || scope.scrollY > 0) scope.scrollTo(0, 0)
    scope.requestAnimationFrame(redrawCaret)
  }
  // The system draws the caret where the field was before the page changed
  // height; setting the same selection again makes it look once more.
  const redrawCaret = () => {
    const field = scope.document.activeElement
    if (
      !(field instanceof HTMLTextAreaElement) &&
      !(field instanceof HTMLInputElement)
    )
      return
    try {
      field.setSelectionRange(field.selectionStart, field.selectionEnd)
    } catch {
      // Not a text field with a selection.
    }
  }
  viewport.addEventListener("resize", sync)
  viewport.addEventListener("scroll", sync)
  sync()
}
