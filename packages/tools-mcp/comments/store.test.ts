// @vitest-environment node

import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it, onTestFinished } from "vitest"

import { COMMENTS_FILE, commentStore, openCommentDatabase } from "./store"

describe("the comment database", () => {
  // Every tools-mcp process a harness starts writes the one file, so readers
  // must never wait on a writer, and a write waits out another's.
  it("opens in WAL mode with a busy timeout", () => {
    const directory = mkdtempSync(join(tmpdir(), "aos-ui-comments-"))
    onTestFinished(() => rmSync(directory, { recursive: true, force: true }))
    const database = openCommentDatabase(join(directory, COMMENTS_FILE))
    onTestFinished(() => database.close())

    expect(database.prepare("PRAGMA journal_mode").get()).toEqual({
      journal_mode: "wal",
    })
    expect(database.prepare("PRAGMA busy_timeout").get()).toEqual({
      timeout: 5_000,
    })
  })

  it("numbers each file's items per kind, counting on across saves", () => {
    const store = commentStore(openCommentDatabase(":memory:"))
    const ids = (fileId: string, kinds: Array<"comment" | "edit">) => {
      const saved = store.save(
        fileId,
        kinds.map((kind) => ({
          op: "add" as const,
          item:
            kind === "comment"
              ? { kind, quote: "Revenue grew 12%", text: "Source?" }
              : { kind, old: "12%", new: "11.8%" },
        }))
      )
      if ("refused" in saved) throw new Error(saved.refused)
      return saved.items.map((item) => item.id)
    }

    expect(ids("0123456789abcdef", ["comment", "edit"])).toEqual(["c1", "e1"])
    expect(ids("0123456789abcdef", ["comment"])).toEqual(["c2"])
    expect(ids("fedcba9876543210", ["comment"])).toEqual(["c1"])
  })
})
