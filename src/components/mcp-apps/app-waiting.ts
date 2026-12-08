import { z } from "zod"

import type { McpAppTarget } from "@/runtime-adapters/contracts"

/** The most one view may keep waiting. */
export const MAX_WAITING_BYTES = 256 * 1024

/**
 * `aos/waiting`: a view keeps what waits to be sent from it, or asks for what
 * it kept. With `items` the page keeps them, replacing what was there, and an
 * empty list forgets them; without, it answers what it kept.
 */
export const AppWaitingRequestSchema = z.object({
  method: z.literal("aos/waiting"),
  params: z.object({ items: z.array(z.unknown()).optional() }),
})

/**
 * What waits to be sent from each view, kept in `storage` so a reload gives
 * it back. Each view, by its Agent, Session, and tool call or Artifact, has
 * its own entry, and the page reaches only the one of the view it answers. A
 * list over `MAX_WAITING_BYTES` is refused, and a storage that refuses a
 * write keeps nothing new.
 */
export function createWaitingStore(storage: Storage) {
  const key = (view: McpAppTarget) =>
    `aos-ui.waiting:${view.agentId}:${view.sessionId}:${"toolCallId" in view ? view.toolCallId : view.artifactId}`
  return {
    take(view: McpAppTarget): unknown[] {
      try {
        const parsed: unknown = JSON.parse(storage.getItem(key(view)) ?? "[]")
        return Array.isArray(parsed) ? parsed : []
      } catch {
        return []
      }
    },
    keep(view: McpAppTarget, items: readonly unknown[]): boolean {
      if (items.length === 0) {
        storage.removeItem(key(view))
        return true
      }
      const json = JSON.stringify(items)
      if (new Blob([json]).size > MAX_WAITING_BYTES) return false
      try {
        storage.setItem(key(view), json)
        return true
      } catch {
        return false
      }
    },
  }
}
