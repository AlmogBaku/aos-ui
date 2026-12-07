import { randomUUID } from "node:crypto"
import { DatabaseSync, type SQLOutputValue } from "node:sqlite"

import type {
  CommentAnswer,
  CommentOp,
} from "../../../shared/presentation/comments"
import { AGENT_PRINCIPAL } from "./identity"

/** The file the store keeps in its data directory. */
export const COMMENTS_FILE = "comments.sqlite"

/** How long a write waits for another process's to finish. */
const BUSY_TIMEOUT_MS = 5_000

/**
 * Every item of every file: a comment or an edit, each a thread, or a reply
 * to one of the same file. `author` is the writer's principal, and `session`
 * and `session_title` the Session it wrote from; an Agent's reply has none.
 */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS items (
  id TEXT PRIMARY KEY,
  file_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('comment', 'edit', 'reply')),
  parent_id TEXT REFERENCES items (id),
  author TEXT NOT NULL,
  session TEXT,
  session_title TEXT,
  quote TEXT,
  prefix TEXT,
  suffix TEXT,
  old_text TEXT,
  new_text TEXT,
  text TEXT,
  created_at TEXT NOT NULL,
  resolved_by TEXT,
  resolved_at TEXT,
  CHECK ((kind = 'reply') = (parent_id IS NOT NULL))
) STRICT;
CREATE INDEX IF NOT EXISTS items_of_file ON items (file_id);
CREATE INDEX IF NOT EXISTS replies_of_item ON items (parent_id);
`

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

/** One item as kept. */
export type StoredCommentItem = {
  id: string
  fileId: string
  kind: "comment" | "edit" | "reply"
  parentId: string | null
  author: string
  session: string | null
  sessionTitle: string | null
  quote: string | null
  prefix: string | null
  suffix: string | null
  old: string | null
  new: string | null
  text: string | null
  createdAt: string
  resolvedBy: string | null
  resolvedAt: string | null
}

/** Who writes, as the verified identity alone says. */
export type CommentWriter = {
  author: string
  session: string | null
  sessionTitle: string | null
}

/** A call's writes, all saved, or none and why not. */
export type CommentSave = { items: StoredCommentItem[] } | { refused: string }

export type CommentStore = {
  /** Every item of `fileId`, oldest first. */
  list(fileId: string): StoredCommentItem[]
  /**
   * Applies `ops` to `fileId`'s items as `writer`, all or none: what each
   * add or resolve saved, in order, or why one op was refused.
   */
  save(fileId: string, writer: CommentWriter, ops: CommentOp[]): CommentSave
  /**
   * Writes the Agent's `answers` to `fileId`'s threads, and names each
   * answer whose id is no thread of that file, alike whether it is another
   * file's or none at all.
   */
  answer(fileId: string, answers: CommentAnswer[]): string[]
}

const COLUMNS = `id, file_id, kind, parent_id, author, session, session_title,
  quote, prefix, suffix, old_text, new_text, text, created_at, resolved_by,
  resolved_at`

type Row = Record<string, SQLOutputValue>

const nullable = (value: SQLOutputValue) =>
  value === null ? null : String(value)

function stored(row: Row): StoredCommentItem {
  return {
    id: String(row.id),
    fileId: String(row.file_id),
    kind: String(row.kind) as StoredCommentItem["kind"],
    parentId: nullable(row.parent_id),
    author: String(row.author),
    session: nullable(row.session),
    sessionTitle: nullable(row.session_title),
    quote: nullable(row.quote),
    prefix: nullable(row.prefix),
    suffix: nullable(row.suffix),
    old: nullable(row.old_text),
    new: nullable(row.new_text),
    text: nullable(row.text),
    createdAt: String(row.created_at),
    resolvedBy: nullable(row.resolved_by),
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
  resolvedBy: null,
  resolvedAt: null,
} as const

/** The Agent, which writes from no Session the store knows of. */
const AGENT_WRITER: CommentWriter = {
  author: AGENT_PRINCIPAL,
  session: null,
  sessionTitle: null,
}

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
    "SELECT 1 FROM items WHERE parent_id = ? LIMIT 1"
  )
  const insert = database.prepare(
    `INSERT INTO items (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)`
  )
  const remove = database.prepare("DELETE FROM items WHERE id = ?")
  const resolve = database.prepare(
    "UPDATE items SET resolved_by = ?, resolved_at = ? WHERE id = ? AND resolved_at IS NULL"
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
  /** Keeps a new item of `fileId` by `writer`, made of `fields`. */
  const insertItem = (
    fileId: string,
    writer: CommentWriter,
    fields: Partial<StoredCommentItem> & Pick<StoredCommentItem, "kind">
  ) => {
    const item: StoredCommentItem = {
      ...UNSET,
      ...fields,
      id: randomUUID(),
      fileId,
      ...writer,
      createdAt: new Date().toISOString(),
    }
    insert.run(
      item.id,
      item.fileId,
      item.kind,
      item.parentId,
      item.author,
      item.session,
      item.sessionTitle,
      item.quote,
      item.prefix,
      item.suffix,
      item.old,
      item.new,
      item.text,
      item.createdAt
    )
    return item
  }
  const resolveThread = (fileId: string, id: string, by: string) => {
    resolve.run(by, new Date().toISOString(), id)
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

  function apply(
    fileId: string,
    writer: CommentWriter,
    op: CommentOp
  ): StoredCommentItem | undefined {
    if (op.op === "resolve") {
      if (!thread(fileId, op.id))
        throw new Refusal(`no comment ${op.id} on this file`)
      return resolveThread(fileId, op.id, writer.author)
    }
    if (op.op === "remove") {
      const item = find(fileId, op.id)
      if (!item) throw new Refusal(`no item ${op.id} on this file`)
      if (item.author !== writer.author)
        throw new Refusal(`${op.id} is not yours to remove`)
      if (item.resolvedAt !== null)
        throw new Refusal(`${op.id} is resolved, so it stays`)
      if (hasReplies.get(op.id))
        throw new Refusal(`${op.id} has replies, so it stays`)
      remove.run(op.id)
      return undefined
    }
    const { item } = op
    if (item.kind === "reply") {
      if (!thread(fileId, item.parentId))
        throw new Refusal(`no comment ${item.parentId} on this file`)
      return insertItem(fileId, writer, {
        kind: "reply",
        parentId: item.parentId,
        text: item.text,
      })
    }
    const context = { prefix: item.prefix ?? null, suffix: item.suffix ?? null }
    return item.kind === "comment"
      ? insertItem(fileId, writer, {
          kind: "comment",
          quote: item.quote,
          ...context,
          text: item.text,
        })
      : insertItem(fileId, writer, {
          kind: "edit",
          old: item.old,
          new: item.new,
          ...context,
        })
  }

  return {
    list: (fileId) => listOf.all(fileId).map(stored),
    save(fileId, writer, ops) {
      try {
        return inTransaction(() => ({
          items: ops.flatMap((op, index) => {
            try {
              return apply(fileId, writer, op) ?? []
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
            insertItem(fileId, AGENT_WRITER, {
              kind: "reply",
              parentId: id,
              text: reply,
            })
          if (resolved) resolveThread(fileId, id, AGENT_PRINCIPAL)
          return []
        })
      )
    },
  }
}
