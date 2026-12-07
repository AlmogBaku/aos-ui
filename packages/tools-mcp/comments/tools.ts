import { mkdirSync } from "node:fs"
import path from "node:path"
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server"
import type { CallToolResult, McpServer } from "@modelcontextprotocol/server"

import {
  commentItemsResultSchema,
  commentsListInputSchema,
  commentsSaveInputSchema,
  type CommentItem,
  type CommentItemsResult,
} from "../../../shared/presentation/comments"
import type { FileReadOptions } from "../file-reads"
import {
  identityKeyUrls,
  isOperatorSub,
  isViewerSub,
  presentAuthor,
  unreleasedViewIdentityVerifier,
  type VerifyViewIdentity,
  type ViewIdentityClaims,
  type ViewIdentityVerifierFactory,
} from "./identity"
import {
  COMMENTS_FILE,
  commentStore,
  openCommentDatabase,
  type CommentStore,
  type StoredCommentItem,
} from "./store"

/** What the comment tools keep their threads in and verify callers with. */
export type CommentToolsOptions = {
  store: CommentStore
  verify: VerifyViewIdentity
}

/** The setting naming the directory the store's file is kept in. */
export const DATA_DIR_SETTING = "AOS_UI_TOOLS_MCP_DATA_DIR"

/**
 * The comment tools from the server's settings, or none: while
 * `AOS_UI_TOOLS_MCP_DATA_DIR` is unset, or no URL is left to read the view
 * identity keys at (`identityKeyUrls`), since no caller could be verified.
 * Otherwise it opens the store in that directory, making it if need be, and
 * the verifier `createVerifier` makes for the key URLs. `note` says which.
 */
export function commentSettings(
  environment: Readonly<Record<string, string | undefined>>,
  fileReads: Pick<FileReadOptions, "origins" | "upstreams">,
  createVerifier: ViewIdentityVerifierFactory = unreleasedViewIdentityVerifier
): { comments?: CommentToolsOptions; note: string } {
  const directory = environment[DATA_DIR_SETTING]?.trim()
  if (!directory)
    return { note: `Artifact comments are off: ${DATA_DIR_SETTING} is unset.` }
  const keyUrls = identityKeyUrls(fileReads)
  if (keyUrls.length === 0)
    return {
      note: "Artifact comments are off: neither AOS_UI_TOOLS_MCP_UPSTREAMS nor AOS_UI_PUBLIC_ORIGIN names a gateway to verify their callers at.",
    }
  const verify = createVerifier(keyUrls)
  mkdirSync(directory, { recursive: true })
  const file = path.join(directory, COMMENTS_FILE)
  return {
    comments: { store: commentStore(openCommentDatabase(file)), verify },
    note: `Artifact comments are kept in ${file}, their callers verified by the keys at ${keyUrls.join(", ")}.`,
  }
}

/**
 * `item` as `callerSub` sees it: its author never as the raw principal, and
 * its Session only to an operator.
 */
function presentItem(item: StoredCommentItem, callerSub: string): CommentItem {
  const shared = {
    id: item.id,
    author: presentAuthor(item.author, callerSub),
    createdAt: item.createdAt,
    ...(isOperatorSub(callerSub) && item.session !== null
      ? {
          session: item.session,
          ...(item.sessionTitle ? { sessionTitle: item.sessionTitle } : {}),
        }
      : {}),
  }
  const context = {
    ...(item.prefix ? { prefix: item.prefix } : {}),
    ...(item.suffix ? { suffix: item.suffix } : {}),
  }
  const resolved =
    item.resolvedBy !== null && item.resolvedAt !== null
      ? {
          resolved: {
            by: presentAuthor(item.resolvedBy, callerSub),
            at: item.resolvedAt,
          },
        }
      : {}
  switch (item.kind) {
    case "reply":
      return {
        kind: "reply",
        ...shared,
        parentId: item.parentId!,
        text: item.text!,
      }
    case "comment":
      return {
        kind: "comment",
        ...shared,
        quote: item.quote!,
        ...context,
        text: item.text!,
        ...resolved,
      }
    case "edit":
      return {
        kind: "edit",
        ...shared,
        old: item.old!,
        new: item.new!,
        ...context,
        ...resolved,
      }
  }
}

/** A result the view reads as structured content and a harness as text. */
function itemsResult(result: CommentItemsResult): CallToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(result) }],
    structuredContent: result,
  }
}

const refusal = (text: string): CallToolResult => ({
  content: [{ type: "text", text }],
  isError: true,
})

/**
 * The caller `identity` verifies as, and the id of the file it names as
 * `file`; or why the call is refused. The token is never repeated or logged,
 * and a verifier that fails refuses the call as one that rejects it does.
 */
async function callerOf(
  verify: VerifyViewIdentity,
  identity: string,
  file: string
): Promise<
  { claims: ViewIdentityClaims; fileId: string } | { refused: string }
> {
  const claims = await verify(identity).catch(() => undefined)
  if (!claims || !isViewerSub(claims.sub))
    return { refused: "The identity could not be verified." }
  const fileId = claims.files[file]
  if (typeof fileId !== "string" || fileId === "")
    return { refused: "The identity names no such file." }
  return { claims, fileId }
}

/**
 * Registers `comments_list` and `comments_save`, which only a view may call:
 * each verifies its caller's identity, and its every write takes the author
 * and the Session from that identity alone.
 */
export function registerCommentTools(
  server: McpServer,
  { store, verify }: CommentToolsOptions
) {
  const ui = { visibility: ["app" as const] }

  registerAppTool(
    server,
    "comments_list",
    {
      description:
        "Lists the comment threads of a file the caller's identity names.",
      inputSchema: commentsListInputSchema,
      outputSchema: commentItemsResultSchema,
      annotations: { readOnlyHint: true },
      _meta: { ui },
    },
    async ({ identity, file }) => {
      const caller = await callerOf(verify, identity, file)
      if ("refused" in caller) return refusal(caller.refused)
      const { claims, fileId } = caller
      return itemsResult({
        items: store.list(fileId).map((item) => presentItem(item, claims.sub)),
      })
    }
  )

  registerAppTool(
    server,
    "comments_save",
    {
      description:
        "Adds, removes, and resolves comments, edits, and replies on a file the caller's identity names, all or none.",
      inputSchema: commentsSaveInputSchema,
      outputSchema: commentItemsResultSchema,
      _meta: { ui },
    },
    async ({ identity, file, items }) => {
      const caller = await callerOf(verify, identity, file)
      if ("refused" in caller) return refusal(caller.refused)
      const { claims, fileId } = caller
      const saved = store.save(
        fileId,
        {
          author: claims.sub,
          session: claims.session,
          sessionTitle: claims.sessionTitle ?? null,
        },
        items
      )
      if ("refused" in saved) return refusal(saved.refused)
      return itemsResult({
        items: saved.items.map((item) => presentItem(item, claims.sub)),
      })
    }
  )
}
