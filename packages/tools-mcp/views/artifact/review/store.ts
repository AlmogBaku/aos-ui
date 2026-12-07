import type { CallToolResult } from "@modelcontextprotocol/client"

import {
  COMMENT_LIMITS,
  commentItemsResultSchema,
  type CommentItem,
  type CommentOp,
} from "../../../../../shared/presentation/comments"
import type { ViewApp } from "../../view"

/** The text the server refuses an identity with. */
const IDENTITY_REFUSED = "The identity could not be verified."

/** A comment tool's refusal; `identity` when the server could not verify the caller. */
export class CommentsRefusedError extends Error {
  constructor(
    message: string,
    readonly identity: boolean
  ) {
    super(message)
    this.name = "CommentsRefusedError"
  }
}

function itemsOf(result: CallToolResult): CommentItem[] {
  if (result.isError) {
    const text = result.content
      .flatMap((block) => (block.type === "text" ? [block.text] : []))
      .join("\n")
    throw new CommentsRefusedError(text, text === IDENTITY_REFUSED)
  }
  const parsed = commentItemsResultSchema.safeParse(result.structuredContent)
  if (!parsed.success)
    throw new CommentsRefusedError(
      "The comment tool answered out of shape",
      false
    )
  return parsed.data.items
}

/**
 * The comment store's two tools, called through the page for the artifact
 * named `path`, as the identity the gateway signed for the view.
 */
export function commentTools(
  app: Pick<ViewApp, "callServerTool">,
  token: string
) {
  const call = async (name: string, args: Record<string, unknown>) =>
    itemsOf(
      await app.callServerTool({
        name,
        arguments: { identity: token, file: "path", ...args },
      })
    )
  return {
    /** Every item of the file, oldest first. */
    list: () => call("comments_list", {}),
    /**
     * Applies `ops`, at most the store's batch in each call; what a later
     * call refuses undoes the adds of the calls before it. Answers the added
     * and resolved items in op order.
     */
    async save(ops: readonly CommentOp[]) {
      const saved: CommentItem[] = []
      const added: string[] = []
      for (let at = 0; at < ops.length; at += COMMENT_LIMITS.batch) {
        const part = ops.slice(at, at + COMMENT_LIMITS.batch)
        let items: CommentItem[]
        try {
          items = await call("comments_save", { items: part })
        } catch (error) {
          await this.remove(added)
          throw error
        }
        const answered = part.filter((op) => op.op !== "remove")
        items.forEach((item, i) => {
          if (answered[i]?.op === "add") added.push(item.id)
        })
        saved.push(...items)
      }
      return saved
    },
    /** Removes items the caller wrote; a removal that fails leaves them. */
    async remove(ids: readonly string[]) {
      for (let at = 0; at < ids.length; at += COMMENT_LIMITS.batch)
        await call("comments_save", {
          items: ids
            .slice(at, at + COMMENT_LIMITS.batch)
            .map((id) => ({ op: "remove", id })),
        }).catch(() => undefined)
    },
  }
}

export type CommentTools = ReturnType<typeof commentTools>
