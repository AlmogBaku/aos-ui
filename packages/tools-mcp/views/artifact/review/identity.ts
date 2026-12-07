import { z } from "zod"

/** What the page reports as `aos/identity`: the token the gateway signed for the view. */
export const viewIdentitySchema = z.object({
  token: z.string().min(1),
  expiresAt: z.string().optional(),
})

const claimsSchema = z.object({
  sub: z.string().min(1),
  agent: z.string().optional(),
  session: z.string().optional(),
  sessionTitle: z.string().optional(),
  files: z.record(z.string(), z.string()),
})

export type ViewIdentity = {
  token: string
  /** Whether the view was opened in the guest lane. */
  guest: boolean
  /** The file id the identity names for the artifact's `path`. */
  fileId: string
  session?: string | undefined
}

/**
 * The identity in the page's host context, read for display and keys alone:
 * its payload is decoded, never verified, since the server verifies every
 * call. `undefined` when there is none, it does not read, or it names no file
 * for `path`, so the view shows no layer.
 */
export function readIdentity(value: unknown): ViewIdentity | undefined {
  const parsed = viewIdentitySchema.safeParse(value)
  if (!parsed.success) return undefined
  const payload = parsed.data.token.split(".")[1]
  if (!payload) return undefined
  try {
    const json = new TextDecoder().decode(
      Uint8Array.from(
        atob(payload.replaceAll("-", "+").replaceAll("_", "/")),
        (ch) => ch.charCodeAt(0)
      )
    )
    const claims = claimsSchema.safeParse(JSON.parse(json))
    const fileId = claims.success ? claims.data.files.path : undefined
    if (!claims.success || !fileId) return undefined
    return {
      token: parsed.data.token,
      guest: claims.data.sub.startsWith("guest:"),
      fileId,
      session: claims.data.session,
    }
  } catch {
    return undefined
  }
}
