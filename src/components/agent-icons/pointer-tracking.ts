// Shifts every mounted pair sensor slightly toward the pointer or, on an
// iPhone, the way the phone tilts. One shared source feeds at most one
// animation frame at a time, and none without motion the person accepts.

import { currentHost } from "@/host"

const sensors = new Set<HTMLElement>()
/** The sensors scrolled into view: a list can hold dozens that are not. */
const seen = new Set<Element>()
let watcher: IntersectionObserver | undefined
let pointerX = 0
let pointerY = 0
let queued = false
let stopSource: (() => void) | undefined

function queue(update: () => void) {
  if (queued) return
  queued = true
  requestAnimationFrame(() => {
    queued = false
    update()
  })
}

function lookAtPointer() {
  for (const sensor of sensors) {
    // The sensor's positioned stage spans its tile.
    const box = (sensor.offsetParent ?? sensor).getBoundingClientRect()
    const dx = pointerX - (box.left + box.width / 2)
    const dy = pointerY - (box.top + box.height / 2)
    const distance = Math.hypot(dx, dy) || 1
    const pull = Math.min(1, distance / 240)
    sensor.style.transform = `translate(${(dx / distance) * pull * 1.4}px, ${(dy / distance) * pull}px)`
  }
}

function followPointer() {
  const onPointerMove = (event: PointerEvent) => {
    pointerX = event.clientX
    pointerY = event.clientY
    queue(lookAtPointer)
  }
  window.addEventListener("pointermove", onPointerMove, { passive: true })
  return () => window.removeEventListener("pointermove", onPointerMove)
}

/** The pairs slide the way the phone tilts, as far as each face has room. */
function followTilt(
  listen: (leaned: (right: number, down: number) => void) => () => void
) {
  let right = 0
  let down = 0
  if (typeof IntersectionObserver === "function")
    watcher = new IntersectionObserver((entries) => {
      for (const { target, isIntersecting } of entries)
        if (isIntersecting) seen.add(target)
        else seen.delete(target)
    })
  const stop = listen((...lean) => {
    ;[right, down] = lean
    queue(() => {
      // The lean is the device's; an iPad on its side turns it.
      const turn = ((screen.orientation?.angle ?? 0) * Math.PI) / 180
      const x = right * Math.cos(turn) + down * Math.sin(turn)
      const y = down * Math.cos(turn) - right * Math.sin(turn)
      for (const sensor of sensors) {
        if (watcher && !seen.has(sensor)) continue
        const room = Math.abs(
          Number(sensor.style.getPropertyValue("--glance")) || 1.4
        )
        // The readings are a smooth motion already, and easing each of them
        // would keep every face animating for as long as the phone is held.
        sensor.style.transition = "none"
        sensor.style.transform = `translate(${x * room}px, ${y * 1.8}px)`
      }
    })
  })
  return () => {
    stop()
    watcher?.disconnect()
    watcher = undefined
    seen.clear()
  }
}

function source(): (() => () => void) | undefined {
  if (typeof window.matchMedia !== "function") return undefined
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches)
    return undefined
  if (window.matchMedia("(pointer: fine)").matches) return followPointer
  const host = currentHost()
  const listen = host.kind === "app" ? host.listenForTilt : undefined
  return listen && (() => followTilt(listen))
}

/**
 * A React 19 callback ref for a tile's pair sensor: subscribes the element and
 * returns its cleanup. The source stops with the last sensor.
 */
export function trackPairSensor(
  sensor: HTMLElement | null
): (() => void) | undefined {
  if (!sensor) return undefined
  const start = source()
  if (!start) return undefined
  if (sensors.size === 0) stopSource = start()
  sensors.add(sensor)
  watcher?.observe(sensor)
  return () => {
    sensors.delete(sensor)
    seen.delete(sensor)
    watcher?.unobserve(sensor)
    if (sensors.size === 0) stopSource?.()
  }
}
