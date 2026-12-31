import { feel } from "@/host"

/** A quick tap still shows its swell this long. */
const PRESS_SHOWN_MS = 170
/** How long the glow takes to leave after that. */
const GLOW_LEAVES_MS = 500
/** Glass follows the finger this share of the way, and never further than. */
const PULL_SHARE = 0.14
const PULL_MOST = 7
const TAPPABLE =
  "button, a[href], summary, label, select, input:is([type=checkbox], [type=radio], [type=range]), [role=button], [role=tab], [role=switch], [role=option], [role^=menuitem]"
/** A finger that moves this far is scrolling, not holding. */
const HOLD_SLACK = 10

/**
 * Answers a finger the way iOS does. Glass (`--glass-control` in its
 * stylesheet) swells, lights up where it is touched, and leans after the
 * finger; what a long press lifts (`data-lifts`) sinks while it is held.
 * `globals.css` draws both. `:active` cannot: a quick tap ends before it shows.
 * Whatever a finger taps is also felt.
 */
export function answerTouches(): () => void {
  let glass: {
    element: HTMLElement
    x: number
    y: number
    since: number
  } | null = null
  let held: { element: HTMLElement; x: number; y: number } | null = null
  let touched = false
  const timers = new Set<number>()
  const later = (run: () => void, ms: number) => {
    const timer = window.setTimeout(() => {
      timers.delete(timer)
      run()
    }, ms)
    timers.add(timer)
  }
  const isGlass = (element: HTMLElement) =>
    getComputedStyle(element).getPropertyValue("--glass-control").trim() === "1"

  const letGo = () => {
    held?.element.removeAttribute("data-holding")
    held = null
    if (!glass) return
    const { element, since } = glass
    glass = null
    later(
      () => {
        if (glass?.element === element) return
        element.removeAttribute("data-pressed")
        for (const property of ["--pull-x", "--pull-y"])
          element.style.removeProperty(property)
        later(() => {
          if (!element.hasAttribute("data-pressed"))
            element.removeAttribute("data-press-glass")
        }, GLOW_LEAVES_MS)
      },
      Math.max(0, PRESS_SHOWN_MS - (performance.now() - since))
    )
  }
  const light = (element: HTMLElement, x: number, y: number) => {
    const box = element.getBoundingClientRect()
    element.style.setProperty("--press-x", `${x - box.left}px`)
    element.style.setProperty("--press-y", `${y - box.top}px`)
  }
  const onDown = (event: PointerEvent) => {
    touched = event.pointerType === "touch"
    if (event.pointerType !== "touch" || !(event.target instanceof Element))
      return
    letGo()
    const { clientX: x, clientY: y } = event
    const lifts = event.target.closest<HTMLElement>("[data-lifts]")
    if (lifts) {
      held = { element: lifts, x, y }
      lifts.setAttribute("data-holding", "")
    }
    const button = event.target.closest<HTMLElement>("button")
    if (!button || (button as HTMLButtonElement).disabled || !isGlass(button))
      return
    glass = { element: button, x, y, since: performance.now() }
    light(button, x, y)
    button.setAttribute("data-press-glass", "")
    // Read once, so the glow fades in from nothing.
    void button.offsetWidth
    button.setAttribute("data-pressed", "")
  }
  const onMove = (event: PointerEvent) => {
    const { clientX: x, clientY: y } = event
    if (held && Math.hypot(x - held.x, y - held.y) > HOLD_SLACK) {
      held.element.removeAttribute("data-holding")
      held = null
    }
    if (!glass) return
    const pull = (by: number) =>
      `${Math.max(-PULL_MOST, Math.min(PULL_MOST, by * PULL_SHARE))}px`
    light(glass.element, x, y)
    glass.element.style.setProperty("--pull-x", pull(x - glass.x))
    glass.element.style.setProperty("--pull-y", pull(y - glass.y))
  }
  const onClick = (event: MouseEvent) => {
    if (!touched || !(event.target instanceof Element)) return
    touched = false
    if (event.target.closest(TAPPABLE)) feel("tick")
  }
  const options = { capture: true, passive: true }
  window.addEventListener("click", onClick, options)
  window.addEventListener("pointerdown", onDown, options)
  window.addEventListener("pointermove", onMove, options)
  window.addEventListener("pointerup", letGo, options)
  window.addEventListener("pointercancel", letGo, options)
  return () => {
    letGo()
    timers.forEach((timer) => window.clearTimeout(timer))
    window.removeEventListener("click", onClick, options)
    window.removeEventListener("pointerdown", onDown, options)
    window.removeEventListener("pointermove", onMove, options)
    window.removeEventListener("pointerup", letGo, options)
    window.removeEventListener("pointercancel", letGo, options)
  }
}
