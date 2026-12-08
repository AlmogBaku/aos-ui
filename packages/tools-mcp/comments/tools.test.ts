// @vitest-environment node

import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Client, InMemoryTransport } from "@modelcontextprotocol/client"
import { McpServer } from "@modelcontextprotocol/server"
import { describe, expect, it, onTestFinished } from "vitest"

import type {
  CommentAnswer,
  CommentItem,
  CommentOp,
} from "../../../shared/presentation/comments"
import { COMMENTS_FILE, commentStore, openCommentDatabase } from "./store"
import {
  commentSettings,
  DATA_DIR_SETTING,
  registerCommentTools,
} from "./tools"

const FILE_ID = "0123456789abcdef"
const OTHER_FILE_ID = "fedcba9876543210"

/** A view's client of the comment tools over an empty store. */
async function commentsView() {
  const server = new McpServer({ name: "aos-ui", version: "0.0.0" })
  const store = commentStore(openCommentDatabase(":memory:"))
  registerCommentTools(server, store)
  const client = new Client({ name: "artifact-view", version: "0.0.0" })
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair()
  await server.connect(serverTransport)
  await client.connect(clientTransport)
  onTestFinished(() => client.close())

  const call = (name: string, args: Record<string, unknown>) =>
    client.callTool({ name, arguments: args })
  const items = async (result: ReturnType<typeof call>) => {
    const settled = await result
    expect(settled.isError, JSON.stringify(settled.content)).toBeFalsy()
    return (settled.structuredContent as { items: CommentItem[] }).items
  }
  return {
    /** The Agent's answers, as `present_artifact` writes them. */
    answer: (answers: CommentAnswer[]) => store.answer(FILE_ID, answers),
    list: (file = FILE_ID) => items(call("comments_list", { file })),
    save: (ops: unknown[], file = FILE_ID) =>
      items(call("comments_save", { file, items: ops })),
    refusal: async (ops: unknown[], file = FILE_ID) => {
      const result = await call("comments_save", { file, items: ops })
      expect(result.isError).toBe(true)
      return (result.content as Array<{ text: string }>)[0]!.text
    },
  }
}

type CommentsView = Awaited<ReturnType<typeof commentsView>>

const comment = (
  text = "Where does this figure come from?"
): Extract<CommentOp, { op: "add" }> => ({
  op: "add",
  item: { kind: "comment", quote: "Revenue grew 12%", text },
})
const reply = (parentId: string): CommentOp => ({
  op: "add",
  item: { kind: "reply", parentId, text: "From the Q3 ledger." },
})

describe("comments_save and comments_list", () => {
  it("keeps a person's item and its place under its file alone, refusing one that names its own author or a place out of bounds", async () => {
    const view = await commentsView()
    const place = { sheet: "Leads", cell: "B3" }

    expect(
      await view.refusal([
        { op: "add", item: { ...comment().item, author: { kind: "agent" } } },
      ])
    ).toMatch(/Unrecognized key/u)
    for (const outside of [{ cell: "B0" }, { page: 0 }, { sheet: "" }])
      expect(
        await view.refusal([
          { op: "add", item: { ...comment().item, place: outside } },
        ])
      ).toMatch(/place/u)
    const [saved] = await view.save([
      { op: "add", item: { ...comment().item, place } },
    ])

    expect(await view.list()).toEqual([
      {
        kind: "comment",
        id: saved!.id,
        author: { kind: "person" },
        createdAt: saved!.createdAt,
        quote: "Revenue grew 12%",
        place,
        text: "Where does this figure come from?",
      },
    ])
    expect(await view.list(OTHER_FILE_ID)).toEqual([])
  })

  it.each([
    ["reply to", (id: string) => reply(id), "no comment"],
    ["resolve", (id: string) => ({ op: "resolve", id }), "no comment"],
    ["remove", (id: string) => ({ op: "remove", id }), "no item"],
  ])(
    "refuses to %s another file's item as it refuses an unknown id, saving nothing of the call",
    async (_case, op, refusal) => {
      const view = await commentsView()
      // The second, so its id is not the one this call's own comment gets.
      const saved = await view.save([comment(), comment()])
      const theirs = saved[1]
      const unknown = "c9"

      const refused = await view.refusal(
        [comment(), op(theirs!.id)],
        OTHER_FILE_ID
      )

      expect(refused).toBe(`items[1]: ${refusal} ${theirs!.id} on this file`)
      expect(await view.refusal([comment(), op(unknown)], OTHER_FILE_ID)).toBe(
        refused.replace(theirs!.id, unknown)
      )
      expect(await view.list(OTHER_FILE_ID)).toEqual([])
      expect(await view.list()).toEqual(saved)
    }
  )

  it("removes an unanswered item", async () => {
    const view = await commentsView()
    const [first, kept] = await view.save([comment(), comment("Kept")])

    expect(await view.save([{ op: "remove", id: first!.id }])).toEqual([])
    expect(await view.list()).toEqual([kept])
  })

  const removals: Array<
    [string, (view: CommentsView, id: string) => Promise<string>, RegExp]
  > = [
    [
      "of a comment once it has a reply",
      async (view, id) => {
        await view.save([reply(id)])
        return id
      },
      /has replies/u,
    ],
    [
      "of a comment once it is resolved",
      async (view, id) => {
        await view.save([{ op: "resolve", id }])
        return id
      },
      /is resolved/u,
    ],
    [
      "of the Agent's reply",
      async (view, id) => {
        view.answer([{ id, reply: "From the Q3 ledger." }])
        return (await view.list()).find((item) => item.kind === "reply")!.id
      },
      /is the Agent's/u,
    ],
  ]
  it.each(removals)("refuses removal %s", async (_case, answer, refusal) => {
    const view = await commentsView()
    const [first] = await view.save([comment()])
    const target = await answer(view, first!.id)

    expect(await view.refusal([{ op: "remove", id: target }])).toMatch(refusal)
    expect((await view.list()).map(({ id }) => id)).toContain(target)
  })

  it("resolves a comment or an edit as a person's, and no reply", async () => {
    const view = await commentsView()
    const [question, edit] = await view.save([
      comment(),
      {
        op: "add",
        item: { kind: "edit", old: "12%", new: "11.8%", prefix: "grew " },
      },
    ])
    const [answer] = await view.save([reply(question!.id)])

    const resolved = await view.save([
      { op: "resolve", id: question!.id },
      { op: "resolve", id: edit!.id },
    ])

    expect(resolved.map((item) => "resolved" in item && item.resolved)).toEqual(
      [
        { by: { kind: "person" }, at: expect.any(String) },
        { by: { kind: "person" }, at: expect.any(String) },
      ]
    )
    expect(await view.refusal([{ op: "resolve", id: answer!.id }])).toBe(
      `items[0]: no comment ${answer!.id} on this file`
    )
  })
})

describe("comment settings", () => {
  it("offers no comment tools while the data directory is unset", () => {
    const { comments, note } = commentSettings({ [DATA_DIR_SETTING]: " " })

    expect(comments).toBeUndefined()
    expect(note).toMatch(/^Artifact comments are off/u)
  })

  it("opens the store in the data directory, making it", () => {
    const parent = mkdtempSync(join(tmpdir(), "aos-ui-comments-"))
    onTestFinished(() => rmSync(parent, { recursive: true, force: true }))
    const directory = join(parent, "data")

    const { comments } = commentSettings({ [DATA_DIR_SETTING]: directory })

    expect(comments).toBeDefined()
    expect(existsSync(join(directory, COMMENTS_FILE))).toBe(true)
  })
})
