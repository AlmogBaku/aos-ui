import { z } from "zod"

/**
 * Comment threads on an Artifact, kept by the `aos-ui` MCP server and keyed by
 * the gateway's file id, so a thread outlives the Session, page, and device
 * it was written on. A thread is a comment on a quoted passage, or an edit
 * that replaces one passage with another; a reply answers one thread, one
 * level deep. Whoever can open a file's view reads and writes its comments:
 * the artifact view calls the two app-only tools below with the file id its
 * own `present_artifact` result gives. A person writes an item, or the Agent
 * does, and people have no names.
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
  /** A spreadsheet's sheet name. */
  sheet: 100,
} as const

/**
 * An item's id, which the server makes and numbers per file and kind: `c1`
 * for a comment, `e1` for an edit, `r1` for a reply.
 */
export const commentIdSchema = z.string().min(1).max(64)

const text = z.string().min(1).max(COMMENT_LIMITS.text)
const context = {
  prefix: z.string().max(COMMENT_LIMITS.context).optional(),
  suffix: z.string().max(COMMENT_LIMITS.context).optional(),
}

const count = (max: number) => z.number().int().max(max)

/**
 * Where in its file an item is: the page of a PDF, the line of code, the
 * sheet and cell of a spreadsheet (a CSV file's cell has no sheet, and its
 * header is row 1), and which of several blocks that read alike an edit was
 * made on, counted from 0 in reading order, which only draws it.
 */
export const commentPlaceSchema = z.strictObject({
  page: count(1_000_000).positive().optional(),
  line: count(10_000_000).positive().optional(),
  sheet: z.string().min(1).max(COMMENT_LIMITS.sheet).optional(),
  cell: z
    .string()
    .regex(/^[A-Z]{1,3}[1-9][0-9]{0,6}$/u)
    .optional(),
  block: count(1_000_000).nonnegative().optional(),
})

const place = { place: commentPlaceSchema.optional() }

/** One new item: a comment, an edit, or a reply to a comment or an edit. */
export const newCommentItemSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("comment"),
    quote: z.string().min(1).max(COMMENT_LIMITS.quote),
    ...context,
    ...place,
    text,
  }),
  z
    .strictObject({
      kind: z.literal("edit"),
      old: z.string().max(COMMENT_LIMITS.edit),
      new: z.string().max(COMMENT_LIMITS.edit),
      ...context,
      ...place,
    })
    .refine((edit) => edit.old !== edit.new, "An edit must change the text"),
  z.strictObject({ kind: z.literal("reply"), parentId: commentIdSchema, text }),
])

/**
 * One write: add an item; remove one while it has no replies and is not
 * resolved; or resolve a comment or an edit.
 */
export const commentOpSchema = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("add"), item: newCommentItemSchema }),
  z.strictObject({ op: z.literal("remove"), id: commentIdSchema }),
  z.strictObject({ op: z.literal("resolve"), id: commentIdSchema }),
])

/** The file a call is about, by the id its `present_artifact` result gives. */
const file = z.string().min(1).max(64)

export const commentsListInputSchema = z.strictObject({ file })

export const commentsSaveInputSchema = z.strictObject({
  file,
  items: z.array(commentOpSchema).min(1).max(COMMENT_LIMITS.batch),
})

/** Who wrote an item: a person, who has no name, or the Agent. */
export const commentAuthorSchema = z.object({
  kind: z.enum(["person", "agent"]),
})

/** What every item carries. */
const stored = {
  id: commentIdSchema,
  author: commentAuthorSchema,
  createdAt: z.iso.datetime(),
}

/** Who resolved a thread, and when. */
const resolved = z
  .object({ by: commentAuthorSchema, at: z.iso.datetime() })
  .optional()

/** One item of a file's threads. */
export const commentItemSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("comment"),
    ...stored,
    quote: z.string().min(1),
    ...context,
    ...place,
    text: z.string().min(1),
    resolved,
  }),
  z.object({
    kind: z.literal("edit"),
    ...stored,
    old: z.string(),
    new: z.string(),
    ...context,
    ...place,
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

export type CommentPlace = z.infer<typeof commentPlaceSchema>
export type NewCommentItem = z.infer<typeof newCommentItemSchema>
export type CommentOp = z.infer<typeof commentOpSchema>
export type CommentAuthor = z.infer<typeof commentAuthorSchema>
export type CommentItem = z.infer<typeof commentItemSchema>
export type CommentItemsResult = z.infer<typeof commentItemsResultSchema>
export type CommentAnswer = z.infer<typeof commentAnswersSchema>[number]
