import { useEffect, useRef, type PointerEvent } from "react"

/**
 * How long the pointer rests on a row, or focus stays on it, before that
 * counts as intent: a sweep across a list passes each row sooner, and a
 * deliberate click usually lands later.
 */
const REST_MS = 300

/**
 * Calls `onRest` with a row's id once a mouse or pen has rested on the row, or
 * focus has stayed on it, for `restMs`; leaving the row, or its focus, sooner
 * asks nothing. A touch asks nothing either, since a tap acts on the row
 * anyway. Returns the handlers each row spreads; none without `onRest`.
 */
export function useRestHint(
  onRest: ((id: string) => void) | undefined,
  restMs = REST_MS
) {
  const pending = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(pending.current), [])
  return (id: string) => {
    if (!onRest) return {}
    const start = () => {
      clearTimeout(pending.current)
      pending.current = setTimeout(() => onRest(id), restMs)
    }
    const cancel = () => clearTimeout(pending.current)
    return {
      onPointerEnter: (event: PointerEvent) => {
        if (event.pointerType === "mouse" || event.pointerType === "pen")
          start()
      },
      onPointerLeave: cancel,
      onFocus: start,
      onBlur: cancel,
    }
  }
}
