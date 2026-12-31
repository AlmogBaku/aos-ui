"use client"

import { useEffect, useRef, useState } from "react"

export type ClosedSessionTab = {
  agentId: string
  sessionId: string
  title: string
  selectedThreadId: string | null
  selectionChanged?: boolean
  previousLastSelectedThreadId?: string | null
  clearedLastSelected?: boolean
}

/** What the last action was, with what taking it back needs. */
export type UndoableAction =
  | ({ kind: "closed" } & ClosedSessionTab)
  | { kind: "archived"; agentId: string; sessionId: string; title: string }
  | { kind: "hidden"; agentId: string; title: string }

export function neighborAfterClose(
  ids: readonly string[],
  closed: string,
  selected: string | null
) {
  if (closed !== selected) return selected
  const index = ids.indexOf(closed)
  return ids[index + 1] ?? ids[index - 1] ?? null
}

export function restoreBackgroundLastSelected(
  lastSelected: Map<string, string | null>,
  closed: ClosedSessionTab
) {
  if (
    !closed.clearedLastSelected ||
    lastSelected.has(closed.agentId) ||
    closed.previousLastSelectedThreadId === undefined
  ) {
    return
  }
  lastSelected.set(closed.agentId, closed.previousLastSelectedThreadId)
}

export function useSessionTabUndo() {
  const [pending, setPending] = useState<UndoableAction | null>(null)
  const latest = useRef<UndoableAction | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])

  function remember(action: UndoableAction) {
    clearTimeout(timer.current)
    latest.current = action
    setPending(action)
    timer.current = setTimeout(() => {
      latest.current = null
      setPending(null)
    }, 8000)
  }

  function take() {
    clearTimeout(timer.current)
    const action = latest.current
    latest.current = null
    setPending(null)
    return action
  }

  return { pending, remember, take }
}
