import type { McpAppFiles } from "@harness-gw/sdk/protocol"
import { z } from "zod"

/** A view's signed identity, as the gateway sends it beside the view's files. */
export type ViewIdentity = { token: string; expiresAt: string }

/** The identity that rides with a view's files, when the gateway signed one. */
export function filesIdentity(
  files: McpAppFiles | undefined
): ViewIdentity | undefined {
  return (files as (McpAppFiles & { identity?: ViewIdentity }) | undefined)
    ?.identity
}

/** The most a view may keep waiting for one file in one Session. */
export const MAX_WAITING_BYTES = 256 * 1024

/**
 * `aos/waiting`: a view keeps what waits to be sent for one of its files, or
 * asks for what it kept. With `items` the page keeps them, replacing what was
 * there, and an empty list forgets them; without, it answers what it kept.
 */
export const AppWaitingRequestSchema = z.object({
  method: z.literal("aos/waiting"),
  params: z.object({
    fileId: z.string().min(1).max(64),
    items: z.array(z.unknown()).optional(),
  }),
})

const IdentityFilesSchema = z.object({
  files: z.record(z.string(), z.string()),
})

/**
 * The file ids a view's identity names. The page only reads them, to keep each
 * view's waiting items under its own files; the view's server verifies the
 * token itself. Anything that is not a readable token names none.
 */
export function identityFileIds(token: string): ReadonlySet<string> {
  const payload = token.split(".")[1]
  if (payload === undefined) return new Set()
  try {
    const json = atob(payload.replaceAll("-", "+").replaceAll("_", "/"))
    const parsed = IdentityFilesSchema.safeParse(JSON.parse(json))
    return new Set(parsed.success ? Object.values(parsed.data.files) : [])
  } catch {
    return new Set()
  }
}

/**
 * Where a view keeps what waits for `fileId`: its Session's entry for that
 * file, but only when the view has an identity and the identity names the
 * file, so no view keeps anything under another's file.
 */
export function waitingScope(
  token: string | undefined,
  target: { agentId: string; sessionId: string },
  fileId: string
): WaitingScope | undefined {
  if (!token || !identityFileIds(token).has(fileId)) return undefined
  return { agentId: target.agentId, sessionId: target.sessionId, fileId }
}

/**
 * What waits for one file in one Session, kept in `storage` so a reload gives
 * it back. Each Agent, Session, and file has its own entry. A list over
 * `MAX_WAITING_BYTES` is refused, and a storage that refuses a write keeps
 * nothing new.
 */
export function createWaitingStore(storage: Storage) {
  const key = (scope: WaitingScope) =>
    `aos-ui.waiting:${scope.agentId}:${scope.sessionId}:${scope.fileId}`
  return {
    take(scope: WaitingScope): unknown[] {
      try {
        const parsed: unknown = JSON.parse(storage.getItem(key(scope)) ?? "[]")
        return Array.isArray(parsed) ? parsed : []
      } catch {
        return []
      }
    },
    keep(scope: WaitingScope, items: readonly unknown[]): boolean {
      if (items.length === 0) {
        storage.removeItem(key(scope))
        return true
      }
      const json = JSON.stringify(items)
      if (new Blob([json]).size > MAX_WAITING_BYTES) return false
      try {
        storage.setItem(key(scope), json)
        return true
      } catch {
        return false
      }
    },
  }
}

export type WaitingScope = {
  agentId: string
  sessionId: string
  fileId: string
}
