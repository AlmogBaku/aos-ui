import { HGW_API_PREFIX } from "@harness-gw/sdk/protocol"

import type { CommentAuthor } from "../../../shared/presentation/comments"
import type { FileReadOptions } from "../file-reads"

/**
 * What the gateway signs into the identity it hands a view, its frozen
 * claims. A local mirror until `@harness-gw/sdk` ships
 * `ViewIdentityClaimsSchema`, which replaces it.
 */
export type ViewIdentityClaims = {
  iss: string
  aud: "aos-ui"
  /** `operator`, `operator:<login>`, or `guest:<tokenId>`. */
  sub: string
  agent: string
  /** An opaque 16-hex Session key. */
  session: string
  sessionTitle?: string
  /** The file id of each file argument the view's tool call names. */
  files: Record<string, string>
  iat: number
  exp: number
}

/**
 * The claims of `token` when it is an identity the gateway signed for
 * `aos-ui` with a key it publishes and it has not expired; else `undefined`.
 */
export type VerifyViewIdentity = (
  token: string
) => Promise<ViewIdentityClaims | undefined>

/** Makes the verifier that trusts only the keys at `keyUrls`. */
export type ViewIdentityVerifierFactory = (
  keyUrls: readonly string[]
) => VerifyViewIdentity

/** Where the gateway publishes the keys it signs view identities with. */
const KEYS_PATH = `${HGW_API_PREFIX}/mcp-apps/keys`

/**
 * The URLs the view identity keys are read at: each distinct upstream base
 * when any is set, the gateway listeners this server reaches directly, else
 * each listed page origin, whose `/api/v1` is the gateway's. Never a URL a
 * token names. None, and no identity can be verified.
 */
export function identityKeyUrls({
  origins,
  upstreams = new Map(),
}: Pick<FileReadOptions, "origins" | "upstreams">): string[] {
  const bases = upstreams.size > 0 ? new Set(upstreams.values()) : origins
  return [...bases].map((base) => new URL(KEYS_PATH, base).href)
}

/**
 * The production verifier factory until `@harness-gw/sdk` releases its own:
 * refuses to make one, so a deployment that turns comments on stops at start
 * instead of refusing every caller.
 */
export const unreleasedViewIdentityVerifier: ViewIdentityVerifierFactory =
  () => {
    throw new Error(
      "Artifact comments need the view identity verifier @harness-gw/sdk does not ship yet; unset AOS_UI_TOOLS_MCP_DATA_DIR until it does."
    )
  }

/** The principal an Agent's own writes are kept under, which no `sub` is. */
export const AGENT_PRINCIPAL = "agent"

const VIEWER_SUB = /^(?:operator(?::.+)?|guest:.+)$/su

/** Whether `sub` is one a viewer may write as. */
export const isViewerSub = (sub: unknown): sub is string =>
  typeof sub === "string" && VIEWER_SUB.test(sub)

/** Whether `sub` sees the Sessions items were written in. */
export const isOperatorSub = (sub: string) =>
  sub === "operator" || sub.startsWith("operator:")

/** How many of a guest's token id characters its tag shows. */
const GUEST_TAG_LENGTH = 4

/**
 * `principal` as `callerSub` sees it: never the raw principal, and never a
 * guest's whole token id.
 */
export function presentAuthor(
  principal: string,
  callerSub: string
): CommentAuthor {
  const self = principal === callerSub
  if (principal === AGENT_PRINCIPAL) return { kind: "agent", self }
  if (isOperatorSub(principal)) {
    const login = principal.slice("operator:".length)
    return { kind: "operator", ...(login ? { name: login } : {}), self }
  }
  const tag = principal.slice(
    "guest:".length,
    "guest:".length + GUEST_TAG_LENGTH
  )
  return { kind: "guest", tag, self }
}
