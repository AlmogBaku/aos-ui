import { DatabaseSync, type SQLOutputValue } from "node:sqlite"

import {
  commentPlaceSchema,
  type CommentAnswer,
  type CommentAuthor,
  type CommentOp,
  type CommentPlace,
} from "../../../shared/presentation/comments"

/** The file the store keeps in its data directory. */
export const COMMENTS_FILE = "comments.sqlite"

/** How long a write waits for another process's to finish. */
const BUSY_TIMEOUT_MS = 5_000

/**
 * Every item of every file: a comment or an edit, each a thread, or a reply
 * to one of the same file, by an id unique within its file. `author` and
 * `resolved_by` say whether a person or the Agent wrote or resolved it;
 * `place`, as JSON, where in the file a comment or an edit is.
 * `numbers` keeps the highest number each kind of item has taken in a file.
 */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS items (
  id TEXT NOT NULL,
  file_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('comment', 'edit', 'reply')),
  parent_id TEXT,
  author TEXT NOT NULL CHECK (author IN ('person', 'agent')),
  quote TEXT,
  prefix TEXT,
  suffix TEXT,
  old_text TEXT,
  new_text TEXT,
  text TEXT,
  place TEXT,
  created_at TEXT NOT NULL,
  resolved_by TEXT CHECK (resolved_by IN ('person', 'agent')),
  resolved_at TEXT,
  PRIMARY KEY (file_id, id),
  FOREIGN KEY (file_id, parent_id) REFERENCES items (file_id, id),
  CHECK ((kind = 'reply') = (parent_id IS NOT NULL))
) STRICT;
CREATE INDEX IF NOT EXISTS replies_of_item ON items (file_id, parent_id);
CREATE TABLE IF NOT EXISTS numbers (
  file_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  n INTEGER NOT NULL,
  PRIMARY KEY (file_id, kind)
) STRICT;
`

/** The letter an item's id starts with, by its kind: `c1`, `e1`, `r1`. */
const ID_PREFIX = { comment: "c", edit: "e", reply: "r" } as const

/**
 * The store's database at `file`: in WAL mode, so readers never wait on a
 * writer, with a busy timeout, so a write waits out another process's, and
 * its schema in place.
 */
export function openCommentDatabase(file: string): DatabaseSync {
  const database = new DatabaseSync(file, { timeout: BUSY_TIMEOUT_MS })
  database.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;")
  database.exec(SCHEMA)
  return database
}

/** Who writes or resolves an item: a person or the Agent. */
type Writer = CommentAuthor["kind"]

/** One item as kept. */
export type StoredCommentItem = {
  id: string
  fileId: string
  kind: "comment" | "edit" | "reply"
  parentId: string | null
  author: Writer
  quote: string | null
  prefix: string | null
  suffix: string | null
  old: string | null
  new: string | null
  text: string | null
  place: CommentPlace | null
  createdAt: string
  resolvedBy: Writer | null
  resolvedAt: string | null
}

/** A call's writes, all saved, or none and why not. */
export type CommentSave = { items: StoredCommentItem[] } | { refused: string }

export type CommentStore = {
  /** Every item of `fileId`, oldest first. */
  list(fileId: string): StoredCommentItem[]
  /**
   * Applies a person's `ops` to `fileId`'s items, all or none: what each add
   * or resolve saved, in order, or why one op was refused.
   */
  save(fileId: string, ops: CommentOp[]): CommentSave
  /**
   * Writes the Agent's `answers` to `fileId`'s threads, and names each
   * answer whose id is no thread of that file, alike whether it is another
   * file's or none at all.
   */
  answer(fileId: string, answers: CommentAnswer[]): string[]
}

const COLUMNS = `id, file_id, kind, parent_id, author, quote, prefix, suffix,
  old_text, new_text, text, place, created_at, resolved_by, resolved_at`

type Row = Record<string, SQLOutputValue>

const nullable = (value: SQLOutputValue) =>
  value === null ? null : String(value)

/** A kept place, or none where it no longer reads as one. */
function placeOf(value: SQLOutputValue): CommentPlace | null {
  if (value === null) return null
  try {
    return commentPlaceSchema.safeParse(JSON.parse(String(value))).data ?? null
  } catch {
    return null
  }
}

function stored(row: Row): StoredCommentItem {
  return {
    id: String(row.id),
    fileId: String(row.file_id),
    kind: String(row.kind) as StoredCommentItem["kind"],
    parentId: nullable(row.parent_id),
    author: String(row.author) as Writer,
    quote: nullable(row.quote),
    prefix: nullable(row.prefix),
    suffix: nullable(row.suffix),
    old: nullable(row.old_text),
    new: nullable(row.new_text),
    text: nullable(row.text),
    place: placeOf(row.place),
    createdAt: String(row.created_at),
    resolvedBy: nullable(row.resolved_by) as Writer | null,
    resolvedAt: nullable(row.resolved_at),
  }
}

/** The fields an item of one kind leaves empty. */
const UNSET = {
  parentId: null,
  quote: null,
  prefix: null,
  suffix: null,
  old: null,
  new: null,
  text: null,
  place: null,
  resolvedBy: null,
  resolvedAt: null,
} as const

/** Why one op of a call is refused; the call saves nothing. */
class Refusal extends Error {}

/** The store over `database`, which `openCommentDatabase` opened. */
export function commentStore(database: DatabaseSync): CommentStore {
  const listOf = database.prepare(
    `SELECT ${COLUMNS} FROM items WHERE file_id = ? ORDER BY rowid`
  )
  const itemOf = database.prepare(
    `SELECT ${COLUMNS} FROM items WHERE id = ? AND file_id = ?`
  )
  const hasReplies = database.prepare(
    "SELECT 1 FROM items WHERE parent_id = ? AND file_id = ? LIMIT 1"
  )
  // One more than the highest a kind has taken in the file, inside the
  // write's own transaction, so no two saves take the same id.
  const nextNumber = database.prepare(
    `INSERT INTO numbers (file_id, kind, n) VALUES (?, ?, 1)
     ON CONFLICT (file_id, kind) DO UPDATE SET n = n + 1 RETURNING n`
  )
  const insert = database.prepare(
    `INSERT INTO items (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)`
  )
  const remove = database.prepare(
    "DELETE FROM items WHERE id = ? AND file_id = ?"
  )
  const resolve = database.prepare(
    "UPDATE items SET resolved_by = ?, resolved_at = ? WHERE id = ? AND file_id = ? AND resolved_at IS NULL"
  )

  const find = (fileId: string, id: string) => {
    const row = itemOf.get(id, fileId)
    return row ? stored(row) : undefined
  }
  /** A comment or an edit of `fileId`: what a reply or a resolution needs. */
  const thread = (fileId: string, id: string) => {
    const item = find(fileId, id)
    return item && item.kind !== "reply" ? item : undefined
  }
  /** Keeps a new item of `fileId` by `author`, made of `fields`. */
  const insertItem = (
    fileId: string,
    author: Writer,
    fields: Partial<StoredCommentItem> & Pick<StoredCommentItem, "kind">
  ) => {
    const item: StoredCommentItem = {
      ...UNSET,
      ...fields,
      id: `${ID_PREFIX[fields.kind]}${Number(nextNumber.get(fileId, fields.kind)!.n)}`,
      fileId,
      author,
      createdAt: new Date().toISOString(),
    }
    insert.run(
      item.id,
      item.fileId,
      item.kind,
      item.parentId,
      item.author,
      item.quote,
      item.prefix,
      item.suffix,
      item.old,
      item.new,
      item.text,
      item.place === null ? null : JSON.stringify(item.place),
      item.createdAt
    )
    return item
  }
  const resolveThread = (fileId: string, id: string, by: Writer) => {
    resolve.run(by, new Date().toISOString(), id, fileId)
    return find(fileId, id)!
  }
  /** Runs `write` in one transaction, which a throw rolls back. */
  const inTransaction = <T>(write: () => T): T => {
    database.exec("BEGIN IMMEDIATE")
    try {
      const result = write()
      database.exec("COMMIT")
      return result
    } catch (error) {
      database.exec("ROLLBACK")
      throw error
    }
  }

  /** Applies one of a person's `op`s to `fileId`'s items. */
  function apply(fileId: string, op: CommentOp): StoredCommentItem | undefined {
    if (op.op === "resolve") {
      if (!thread(fileId, op.id))
        throw new Refusal(`no comment ${op.id} on this file`)
      return resolveThread(fileId, op.id, "person")
    }
    if (op.op === "remove") {
      const item = find(fileId, op.id)
      if (!item) throw new Refusal(`no item ${op.id} on this file`)
      if (item.author !== "person")
        throw new Refusal(`${op.id} is the Agent's, so it stays`)
      if (item.resolvedAt !== null)
        throw new Refusal(`${op.id} is resolved, so it stays`)
      if (hasReplies.get(op.id, fileId))
        throw new Refusal(`${op.id} has replies, so it stays`)
      remove.run(op.id, fileId)
      return undefined
    }
    const { item } = op
    if (item.kind === "reply") {
      if (!thread(fileId, item.parentId))
        throw new Refusal(`no comment ${item.parentId} on this file`)
      return insertItem(fileId, "person", {
        kind: "reply",
        parentId: item.parentId,
        text: item.text,
      })
    }
    const context = {
      prefix: item.prefix ?? null,
      suffix: item.suffix ?? null,
      place: item.place ?? null,
    }
    return item.kind === "comment"
      ? insertItem(fileId, "person", {
          kind: "comment",
          quote: item.quote,
          ...context,
          text: item.text,
        })
      : insertItem(fileId, "person", {
          kind: "edit",
          old: item.old,
          new: item.new,
          ...context,
        })
  }

  return {
    list: (fileId) => listOf.all(fileId).map(stored),
    save(fileId, ops) {
      try {
        return inTransaction(() => ({
          items: ops.flatMap((op, index) => {
            try {
              return apply(fileId, op) ?? []
            } catch (error) {
              if (error instanceof Refusal)
                throw new Refusal(`items[${index}]: ${error.message}`)
              throw error
            }
          }),
        }))
      } catch (error) {
        if (error instanceof Refusal) return { refused: error.message }
        throw error
      }
    },
    answer(fileId, answers) {
      return inTransaction(() =>
        answers.flatMap(({ id, reply, resolved }) => {
          if (!thread(fileId, id)) return [`unknown comment id ${id}`]
          if (reply)
            insertItem(fileId, "agent", {
              kind: "reply",
              parentId: id,
              text: reply,
            })
          if (resolved) resolveThread(fileId, id, "agent")
          return []
        })
      )
    },
  }
}
