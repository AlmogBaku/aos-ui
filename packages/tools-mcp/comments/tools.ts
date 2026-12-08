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
import {
  COMMENTS_FILE,
  commentStore,
  openCommentDatabase,
  type CommentStore,
  type StoredCommentItem,
} from "./store"

/** The setting naming the directory the store's file is kept in. */
export const DATA_DIR_SETTING = "AOS_UI_TOOLS_MCP_DATA_DIR"

/**
 * The comment store from the server's settings, or none while
 * `AOS_UI_TOOLS_MCP_DATA_DIR` is unset. Otherwise it opens the store in that
 * directory, making it if need be. `note` says which.
 */
export function commentSettings(
  environment: Readonly<Record<string, string | undefined>>
): { comments?: CommentStore; note: string } {
  const directory = environment[DATA_DIR_SETTING]?.trim()
  if (!directory)
    return { note: `Artifact comments are off: ${DATA_DIR_SETTING} is unset.` }
  mkdirSync(directory, { recursive: true })
  const file = path.join(directory, COMMENTS_FILE)
  return {
    comments: commentStore(openCommentDatabase(file)),
    note: `Artifact comments are kept in ${file}.`,
  }
}

/** `item` as both tools answer it. */
function presentItem(item: StoredCommentItem): CommentItem {
  const shared = {
    id: item.id,
    author: { kind: item.author },
    createdAt: item.createdAt,
  }
  const context = {
    ...(item.prefix ? { prefix: item.prefix } : {}),
    ...(item.suffix ? { suffix: item.suffix } : {}),
    ...(item.place ? { place: item.place } : {}),
  }
  const resolved =
    item.resolvedBy !== null && item.resolvedAt !== null
      ? {
          resolved: { by: { kind: item.resolvedBy }, at: item.resolvedAt },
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
 * Registers `comments_list` and `comments_save`, which only a view may call,
 * each on the file whose id is its `file`: whoever can open a file's view reads
 * and writes its comments, and every write is a person's.
 */
export function registerCommentTools(server: McpServer, store: CommentStore) {
  const ui = { visibility: ["app" as const] }

  registerAppTool(
    server,
    "comments_list",
    {
      description: "Lists the comment threads of the file whose id is `file`.",
      inputSchema: commentsListInputSchema,
      outputSchema: commentItemsResultSchema,
      annotations: { readOnlyHint: true },
      _meta: { ui },
    },
    ({ file }) => itemsResult({ items: store.list(file).map(presentItem) })
  )

  registerAppTool(
    server,
    "comments_save",
    {
      description:
        "Adds, removes, and resolves comments, edits, and replies on the file whose id is `file`, all or none.",
      inputSchema: commentsSaveInputSchema,
      outputSchema: commentItemsResultSchema,
      _meta: { ui },
    },
    ({ file, items }) => {
      const saved = store.save(file, items)
      if ("refused" in saved) return refusal(saved.refused)
      return itemsResult({ items: saved.items.map(presentItem) })
    }
  )
}
