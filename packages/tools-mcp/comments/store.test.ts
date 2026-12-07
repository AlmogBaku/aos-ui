// @vitest-environment node

import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it, onTestFinished } from "vitest"

import { COMMENTS_FILE, openCommentDatabase } from "./store"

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
})
