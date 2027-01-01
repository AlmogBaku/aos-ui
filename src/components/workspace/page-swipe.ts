import { spring } from "motion"

/** Movement below this reads as neither a swipe nor a scroll yet. */
const CLAIM_DISTANCE = 10
/** The share of the width past which a released swipe completes. */
const COMPLETE_SHARE = 0.35
/** A flick completes however short it was, in px per ms. */
const FLICK_VELOCITY = 0.5
/** A finger held still this long before it lifts is no longer flicking. */
const FLICK_HOLD_MS = 80
/** What lies beneath a page moves this share of what the page does. */
export const SWIPE_PARALLAX = 0.3
/** How dark that is while the page covers it whole. */
export const SWIPE_SHADE = 0.16
export const PAGE_SLIDE_MS = 500

/** Whether pages move: not under reduced motion, nor where none can be asked. */
export function slides() {
  return (
    typeof window.matchMedia === "function" &&
    !window.matchMedia("(prefers-reduced-motion: reduce)").matches
  )
}

/** How a page moves by itself. */
export type Slide = { duration: number; ease: string }
/** At once, as under a finger. */
const AT_ONCE: Slide = { duration: 0, ease: "linear" }
/** After a tap. */
export const TAP_SLIDE: Slide = {
  duration: PAGE_SLIDE_MS,
  ease: "cubic-bezier(0.32, 0.72, 0, 1)",
}

/** Goes on for `distance` px at the speed a finger let go, in px per ms. */
export function releaseSlide(distance: number, velocity: number): Slide {
  if (!slides() || distance < 1) return AT_ONCE
  const [duration = "", ...ease] = spring({
    keyframes: [0, 1],
    // Any faster would carry the page past its end, or there too soon to see.
    velocity: Math.min((velocity * 1000) / distance, 12.5),
    visualDuration: 0.4,
    bounce: 0,
    restDelta: 0.01,
    restSpeed: 0.2,
  })
    .toString()
    .split(" ")
  return { duration: parseFloat(duration), ease: ease.join(" ") }
}

/** Moves an element sideways by `x` px. */
export function slideTo(
  element: HTMLElement,
  x: number,
  { duration, ease } = AT_ONCE
) {
  element.style.transition = duration
    ? `transform ${duration}ms ${ease}`
    : "none"
  element.style.transform = `translateX(${x}px)`
}

/** How far an element is off its place now, even while it slides. */
export function slidBy(element: HTMLElement) {
  return Math.abs(new DOMMatrix(getComputedStyle(element).transform).e)
}

/** What floats over a page, which stays put while the page moves. */
export function heldControls(page: HTMLElement) {
  return [...page.querySelectorAll<HTMLElement>("[data-hold]")]
}

/** Moves a page and keeps what floats over it where it is. */
export function slidePage(page: HTMLElement, x: number, slide = AT_ONCE) {
  slideTo(page, x, slide)
  for (const control of heldControls(page)) {
    slideTo(control, -x, slide)
    // One that turns into the next page's fades as the page goes.
    if (slide.duration && control.dataset.hold)
      control.style.transition += `, opacity ${slide.duration}ms ${slide.ease}`
  }
}

/** How far the page a bar belongs to is gone, 0 to 1: its glyphs change over
    to those of the page beneath. */
export function changeBar(
  bar: HTMLElement,
  gone: number,
  { duration } = AT_ONCE
) {
  bar.style.setProperty("--bar-gone", String(gone))
  bar.style.setProperty("--bar-time", `${duration}ms`)
}

/** Hands an element back to its stylesheet. */
export function stopSliding(element: HTMLElement) {
  for (const property of [
    "transition",
    "transform",
    "--bar-gone",
    "--bar-time",
  ])
    element.style.removeProperty(property)
}

/** A released swipe completes past a third of the width or on a flick, unless
    it was flicked back. */
export function completesSwipe(
  offset: number,
  width: number,
  velocity: number
): boolean {
  return (
    (offset > width * COMPLETE_SHARE && velocity > -FLICK_VELOCITY) ||
    (offset > 0 && velocity > FLICK_VELOCITY)
  )
}

/** Whether something under the finger scrolls sideways first. */
export function scrollsSideways(target: Element) {
  for (
    let node: Element | null = target;
    node && node !== document.body;
    node = node.parentElement
  )
    if (
      node.scrollWidth > node.clientWidth + 1 &&
      Math.abs(node.scrollLeft) > 1
    )
      return true
  return false
}

/**
 * Follows a finger that moves mostly sideways toward `sign` (1 is right, -1
 * left). It listens on the window, which captures before the drawer's own
 * document listener does, and keeps a claimed swipe from the drawer and from
 * scrolling. The offset starts at 0 where the swipe was claimed, so what
 * follows it does not jump.
 */
export function listenForSwipe({
  sign,
  accepts,
  onClaim,
  onMove,
  onRelease,
}: {
  sign: 1 | -1
  accepts: (target: Element) => boolean
  onClaim: () => void
  onMove: (offset: number) => void
  onRelease: (offset: number, velocity: number) => void
}): () => void {
  let gesture: {
    x: number
    y: number
    target: Element
    claimed: boolean
    offset: number
    time: number
    velocity: number
  } | null = null
  // A claimed swipe stops its moves here, so a row waiting for a long press
  // never sees the finger move; a touchcancel sent to where the touch began
  // ends that wait, and this listener lets its own one pass.
  let cancelling = false
  const cancelTouch = (target: Element) => {
    cancelling = true
    try {
      target.dispatchEvent(
        new TouchEvent("touchcancel", { bubbles: true, cancelable: false })
      )
    } finally {
      cancelling = false
    }
  }
  const onStart = (event: TouchEvent) => {
    // A second finger ends a swipe where it is rather than leaving it there.
    if (gesture?.claimed) onRelease(gesture.offset, 0)
    gesture = null
    const touch = event.touches[0]
    if (!touch || event.touches.length !== 1) return
    if (!(event.target instanceof Element) || !accepts(event.target)) return
    gesture = {
      target: event.target,
      x: touch.clientX,
      y: touch.clientY,
      claimed: false,
      offset: 0,
      time: event.timeStamp,
      velocity: 0,
    }
  }
  const onTouchMove = (event: TouchEvent) => {
    const touch = event.touches[0]
    if (!gesture || !touch) return
    const toward = sign * (touch.clientX - gesture.x)
    if (!gesture.claimed) {
      const dy = touch.clientY - gesture.y
      if (Math.hypot(toward, dy) < CLAIM_DISTANCE) return
      if (toward <= Math.abs(dy) * 2) {
        gesture = null
        return
      }
      gesture.claimed = true
      cancelTouch(gesture.target)
      onClaim()
    }
    if (event.cancelable) event.preventDefault()
    event.stopPropagation()
    const offset = Math.max(0, toward - CLAIM_DISTANCE)
    gesture.velocity =
      (offset - gesture.offset) / Math.max(1, event.timeStamp - gesture.time)
    gesture.offset = offset
    gesture.time = event.timeStamp
    onMove(offset)
  }
  const onEnd = (event: TouchEvent) => {
    if (cancelling) return
    const released = gesture
    gesture = null
    if (!released?.claimed) return
    event.stopPropagation()
    onRelease(
      released.offset,
      event.type === "touchcancel" ||
        event.timeStamp - released.time > FLICK_HOLD_MS
        ? 0
        : released.velocity
    )
  }
  const options = { capture: true, passive: false }
  window.addEventListener("touchstart", onStart, options)
  window.addEventListener("touchmove", onTouchMove, options)
  window.addEventListener("touchend", onEnd, options)
  window.addEventListener("touchcancel", onEnd, options)
  return () => {
    window.removeEventListener("touchstart", onStart, options)
    window.removeEventListener("touchmove", onTouchMove, options)
    window.removeEventListener("touchend", onEnd, options)
    window.removeEventListener("touchcancel", onEnd, options)
  }
}
