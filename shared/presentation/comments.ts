import { z } from "zod"

/**
 * Comment threads on an Artifact, kept by the `aos-ui` MCP server and keyed by
 * the gateway's file id, so a thread outlives the Session, page, and device
 * it was written on. A thread is a comment on a quoted passage, or an edit
 * that replaces one passage with another; a reply answers one thread, one
 * level deep. The artifact view calls the two app-only tools below, handing
 * each the identity the gateway signed for it, which alone says who writes
 * and from which Session.
 */

/** The bounds every write is held to. */
export const COMMENT_LIMITS = {
  /** The passage a comment quotes. */
  quote: 300,
  /** The text just before and after a quoted or edited passage. */
  context: 64,
  /** A comment's or a reply's text. */
  text: 2_000,
  /** Either side of an edit. */
  edit: 2_000,
  /** Writes in one `comments_save` call, and answers in one `present_artifact`. */
  batch: 50,
} as const

/** An item's id, which the server makes. */
export const commentIdSchema = z.string().min(1).max(64)

const text = z.string().min(1).max(COMMENT_LIMITS.text)
const context = {
  prefix: z.string().max(COMMENT_LIMITS.context).optional(),
  suffix: z.string().max(COMMENT_LIMITS.context).optional(),
}

/** One new item: a comment, an edit, or a reply to a comment or an edit. */
export const newCommentItemSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("comment"),
    quote: z.string().min(1).max(COMMENT_LIMITS.quote),
    ...context,
    text,
  }),
  z
    .strictObject({
      kind: z.literal("edit"),
      old: z.string().max(COMMENT_LIMITS.edit),
      new: z.string().max(COMMENT_LIMITS.edit),
      ...context,
    })
    .refine((edit) => edit.old !== edit.new, "An edit must change the text"),
  z.strictObject({ kind: z.literal("reply"), parentId: commentIdSchema, text }),
])

/**
 * One write: add an item; remove one the caller wrote, while it has no
 * replies and is not resolved; or resolve a comment or an edit, which anyone
 * whose identity names the file may.
 */
export const commentOpSchema = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("add"), item: newCommentItemSchema }),
  z.strictObject({ op: z.literal("remove"), id: commentIdSchema }),
  z.strictObject({ op: z.literal("resolve"), id: commentIdSchema }),
])

/**
 * Who a call is: `identity`, the token the gateway signed for the view, and
 * `file`, the name of the tool argument whose file the call is about, which
 * the identity maps to that file's id.
 */
const caller = {
  identity: z.string().min(1).max(16_384),
  file: z.string().min(1).max(256),
}

export const commentsListInputSchema = z.strictObject(caller)

export const commentsSaveInputSchema = z.strictObject({
  ...caller,
  items: z.array(commentOpSchema).min(1).max(COMMENT_LIMITS.batch),
})

/**
 * Who wrote an item, as the caller may see it: an operator by login when the
 * gateway named one, a guest by a short tag of its invite, never more, or the
 * Agent; and whether the caller wrote it.
 */
export const commentAuthorSchema = z.object({
  kind: z.enum(["operator", "guest", "agent"]),
  name: z.string().min(1).optional(),
  tag: z.string().min(1).optional(),
  self: z.boolean(),
})

/**
 * What every item carries: `session` and `sessionTitle` name the Session it
 * was written in, and only an operator sees them; an Agent's reply has none.
 */
const stored = {
  id: commentIdSchema,
  author: commentAuthorSchema,
  createdAt: z.iso.datetime(),
  session: z.string().min(1).optional(),
  sessionTitle: z.string().min(1).optional(),
}

/** Who resolved a thread, and when. */
const resolved = z
  .object({ by: commentAuthorSchema, at: z.iso.datetime() })
  .optional()

/** One item of a file's threads, as a caller sees it. */
export const commentItemSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("comment"),
    ...stored,
    quote: z.string().min(1),
    ...context,
    text: z.string().min(1),
    resolved,
  }),
  z.object({
    kind: z.literal("edit"),
    ...stored,
    old: z.string(),
    new: z.string(),
    ...context,
    resolved,
  }),
  z.object({
    kind: z.literal("reply"),
    ...stored,
    parentId: commentIdSchema,
    text: z.string().min(1),
  }),
])

/**
 * Both tools' result: `comments_list` gives every item of the file, oldest
 * first; `comments_save` the items its call added or resolved, in its order.
 */
export const commentItemsResultSchema = z.object({
  items: z.array(commentItemSchema),
})

/**
 * What `present_artifact` takes beside its file: the Agent's answers to the
 * file's threads, each a reply, a resolution, or both.
 */
export const commentAnswersSchema = z
  .array(
    z.strictObject({
      id: commentIdSchema,
      reply: text.optional(),
      resolved: z.boolean().optional(),
    })
  )
  .max(COMMENT_LIMITS.batch)

export type NewCommentItem = z.infer<typeof newCommentItemSchema>
export type CommentOp = z.infer<typeof commentOpSchema>
export type CommentAuthor = z.infer<typeof commentAuthorSchema>
export type CommentItem = z.infer<typeof commentItemSchema>
export type CommentItemsResult = z.infer<typeof commentItemsResultSchema>
export type CommentAnswer = z.infer<typeof commentAnswersSchema>[number]
