// @vitest-environment node

import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Client, InMemoryTransport } from "@modelcontextprotocol/client"
import { McpServer } from "@modelcontextprotocol/server"
import { describe, expect, it, onTestFinished, vi } from "vitest"

import type {
  CommentItem,
  CommentOp,
} from "../../../shared/presentation/comments"
import { fileReadSettings } from "../file-reads"
import { identityKeyUrls, type ViewIdentityClaims } from "./identity"
import { COMMENTS_FILE, commentStore, openCommentDatabase } from "./store"
import {
  commentSettings,
  DATA_DIR_SETTING,
  registerCommentTools,
} from "./tools"

const FILE_ID = "0123456789abcdef"
const OTHER_FILE_ID = "fedcba9876543210"
const SESSION_A = "aaaaaaaaaaaaaaaa"
const SESSION_B = "bbbbbbbbbbbbbbbb"
const GUEST = "guest:k3y9a7b2c1d4"

/** The claims a gateway signs for a viewer `sub` of the report in Session A. */
function claims(
  sub: string,
  overrides: Partial<ViewIdentityClaims> = {}
): ViewIdentityClaims {
  return {
    iss: "https://gateway.example.test",
    aud: "aos-ui",
    sub,
    agent: "aos-test",
    session: SESSION_A,
    sessionTitle: "Quarterly review",
    files: { path: FILE_ID },
    iat: 0,
    exp: 1,
    ...overrides,
  }
}

/**
 * A view's client of the comment tools over an empty store, whose verifier
 * knows each token `as` hands out, and fails one handed out for an error.
 */
async function commentsView() {
  const identities = new Map<string, ViewIdentityClaims | Error>()
  const server = new McpServer({ name: "aos-ui", version: "0.0.0" })
  registerCommentTools(server, {
    store: commentStore(openCommentDatabase(":memory:")),
    async verify(token) {
      const identity = identities.get(token)
      if (identity instanceof Error) throw identity
      return identity
    },
  })
  const client = new Client({ name: "artifact-view", version: "0.0.0" })
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair()
  await server.connect(serverTransport)
  await client.connect(clientTransport)
  onTestFinished(() => client.close())

  const as = (identity: ViewIdentityClaims | Error) => {
    const token = `secret-token-${identities.size}`
    identities.set(token, identity)
    return token
  }
  const call = (name: string, args: Record<string, unknown>) =>
    client.callTool({ name, arguments: args })
  const items = async (result: ReturnType<typeof call>) => {
    const settled = await result
    expect(settled.isError, JSON.stringify(settled.content)).toBeFalsy()
    return (settled.structuredContent as { items: CommentItem[] }).items
  }
  return {
    as,
    call,
    list: (identity: string, file = "path") =>
      items(call("comments_list", { identity, file })),
    save: (identity: string, ops: unknown[], file = "path") =>
      items(call("comments_save", { identity, file, items: ops })),
    refusal: async (identity: string, ops: unknown[], file = "path") => {
      const result = await call("comments_save", { identity, file, items: ops })
      expect(result.isError).toBe(true)
      return (result.content as Array<{ text: string }>)[0]!.text
    },
  }
}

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
  it("writes as the verified identity alone, refusing an item that names its own author or Session", async () => {
    const view = await commentsView()
    const guest = view.as(claims(GUEST))
    const operator = view.as(claims("operator:alice", { session: SESSION_B }))

    for (const forged of [
      { author: "operator:alice" },
      { session: SESSION_B, sessionTitle: "Forged" },
    ])
      expect(
        await view.refusal(guest, [
          { op: "add", item: { ...comment().item, ...forged } },
        ])
      ).toMatch(/Unrecognized key/u)
    const [saved] = await view.save(guest, [comment()])

    expect(saved).toMatchObject({
      author: { kind: "guest", tag: "k3y9", self: true },
    })
    expect(await view.list(operator)).toEqual([
      expect.objectContaining({
        id: saved!.id,
        author: { kind: "guest", tag: "k3y9", self: false },
        session: SESSION_A,
        sessionTitle: "Quarterly review",
      }),
    ])
  })

  // The file id keys a thread, so the operator's own Session, which shows the
  // same file under another argument, lists what a guest wrote in Session A.
  it.each([
    [
      "an operator by login",
      "operator:alice",
      { session: SESSION_A, sessionTitle: "Quarterly review" },
    ],
    [
      "the operator",
      "operator",
      { session: SESSION_A, sessionTitle: "Quarterly review" },
    ],
    ["another guest", "guest:zz99", {}],
  ])(
    "lists a guest's item from Session A to %s in Session B, with its Session only to an operator",
    async (_case, sub, session) => {
      const view = await commentsView()
      const guest = view.as(claims(GUEST))
      const viewer = view.as(
        claims(sub, { session: SESSION_B, files: { report: FILE_ID } })
      )
      const [saved] = await view.save(guest, [comment()])

      const listed = await view.list(viewer, "report")

      expect(listed).toEqual([
        {
          kind: "comment",
          id: saved!.id,
          author: { kind: "guest", tag: "k3y9", self: false },
          createdAt: saved!.createdAt,
          quote: "Revenue grew 12%",
          text: "Where does this figure come from?",
          ...session,
        },
      ])
      expect(JSON.stringify(listed)).not.toContain("k3y9a7b2c1d4")
    }
  )

  it("names an operator by login and the caller's own items as its own", async () => {
    const view = await commentsView()
    const alice = view.as(claims("operator:alice"))
    const guest = view.as(claims(GUEST))
    await view.save(alice, [comment()])

    const [byAlice] = await view.list(guest)
    expect(byAlice!.author).toEqual({
      kind: "operator",
      name: "alice",
      self: false,
    })
    expect(JSON.stringify(byAlice)).not.toContain("operator:alice")
    expect((await view.list(alice))[0]!.author.self).toBe(true)
  })

  it.each([
    ["reply to", (id: string) => reply(id), "no comment"],
    ["resolve", (id: string) => ({ op: "resolve", id }), "no comment"],
    ["remove", (id: string) => ({ op: "remove", id }), "no item"],
  ])(
    "refuses to %s another file's item as it refuses an unknown id, saving nothing of the call",
    async (_case, op, refusal) => {
      const view = await commentsView()
      const owner = view.as(claims(GUEST))
      const other = view.as(claims(GUEST, { files: { path: OTHER_FILE_ID } }))
      const [theirs] = await view.save(owner, [comment()])
      const unknown = "00000000-0000-4000-8000-000000000000"

      const refused = await view.refusal(other, [comment(), op(theirs!.id)])

      expect(refused).toBe(`items[1]: ${refusal} ${theirs!.id} on this file`)
      expect(await view.refusal(other, [comment(), op(unknown)])).toBe(
        refused.replace(theirs!.id, unknown)
      )
      expect(await view.list(other)).toEqual([])
      expect(await view.list(owner)).toEqual([theirs])
    }
  )

  it.each([
    ["another viewer, even an operator", "other", () => [], /is not yours/u],
    [
      "its author once it has a reply",
      "author",
      (id: string) => [reply(id)],
      /has replies/u,
    ],
    [
      "its author once it is resolved",
      "author",
      (id: string) => [{ op: "resolve", id }],
      /is resolved/u,
    ],
  ] as const)(
    "refuses removal by %s",
    async (_case, remover, answer, refusal) => {
      const view = await commentsView()
      const author = view.as(claims(GUEST))
      const other = view.as(claims("operator:alice"))
      const [mine] = await view.save(author, [comment()])
      const answers = answer(mine!.id)
      if (answers.length > 0) await view.save(other, [...answers])

      expect(
        await view.refusal(remover === "author" ? author : other, [
          { op: "remove", id: mine!.id },
        ])
      ).toMatch(refusal)
      expect((await view.list(author)).map(({ id }) => id)).toContain(mine!.id)
    }
  )

  it("lets the author remove an item while it is unanswered", async () => {
    const view = await commentsView()
    const author = view.as(claims(GUEST))
    const [mine, kept] = await view.save(author, [comment(), comment("Kept")])

    expect(await view.save(author, [{ op: "remove", id: mine!.id }])).toEqual(
      []
    )
    expect(await view.list(author)).toEqual([kept])
  })

  it("lets anyone whose identity names the file resolve a comment or an edit, and no reply", async () => {
    const view = await commentsView()
    const alice = view.as(claims("operator:alice"))
    const guest = view.as(
      claims("guest:zz99", { files: { attachment: FILE_ID } })
    )
    const [question, edit] = await view.save(alice, [
      comment(),
      {
        op: "add",
        item: { kind: "edit", old: "12%", new: "11.8%", prefix: "grew " },
      },
    ])
    const [answer] = await view.save(alice, [reply(question!.id)])

    const resolved = await view.save(
      guest,
      [
        { op: "resolve", id: question!.id },
        { op: "resolve", id: edit!.id },
      ],
      "attachment"
    )

    expect(resolved.map((item) => "resolved" in item && item.resolved)).toEqual(
      [
        {
          by: { kind: "guest", tag: "zz99", self: true },
          at: expect.any(String),
        },
        {
          by: { kind: "guest", tag: "zz99", self: true },
          at: expect.any(String),
        },
      ]
    )
    expect(
      await view.refusal(
        guest,
        [{ op: "resolve", id: answer!.id }],
        "attachment"
      )
    ).toBe(`items[0]: no comment ${answer!.id} on this file`)
  })
})

describe("refused callers", () => {
  const TOKEN_PATTERN = /secret-token/u

  it.each([
    [
      "an identity the verifier rejects",
      undefined,
      "path",
      "The identity could not be verified.",
    ],
    [
      "a verifier that fails",
      new Error("keys unreachable"),
      "path",
      "The identity could not be verified.",
    ],
    [
      "an identity that claims to be the Agent",
      claims("agent"),
      "path",
      "The identity could not be verified.",
    ],
    [
      "a file the identity does not name",
      claims(GUEST),
      "attachment",
      "The identity names no such file.",
    ],
    [
      "a name every object inherits",
      claims(GUEST),
      "constructor",
      "The identity names no such file.",
    ],
  ])(
    "refuses %s, writing and listing nothing",
    async (_case, identity, file, text) => {
      const view = await commentsView()
      const output = (["log", "info", "warn", "error", "debug"] as const).map(
        (method) =>
          vi.spyOn(console, method).mockImplementation(() => undefined)
      )
      const token =
        identity === undefined ? "secret-token-unknown" : view.as(identity)
      const owner = view.as(claims("operator:alice"))
      await view.save(owner, [comment()])

      const listed = await view.call("comments_list", { identity: token, file })
      const saved = await view.call("comments_save", {
        identity: token,
        file,
        items: [comment()],
      })

      for (const result of [listed, saved]) {
        expect(result).toMatchObject({
          isError: true,
          content: [{ type: "text", text }],
        })
        expect(result.structuredContent).toBeUndefined()
        expect(JSON.stringify(result)).not.toMatch(TOKEN_PATTERN)
      }
      expect(await view.list(owner)).toHaveLength(1)
      for (const spy of output) expect(spy).not.toHaveBeenCalled()
    }
  )
})

describe("comment settings", () => {
  const PAGE = "https://aos.example.test"
  const GUEST_PAGE = "https://guest.aos.example.test"

  it.each([
    [
      "each distinct upstream base, when any is set",
      {
        AOS_UI_PUBLIC_ORIGIN: `${PAGE},${GUEST_PAGE}`,
        AOS_UI_TOOLS_MCP_UPSTREAMS: `${PAGE}=http://gateway:4100,${GUEST_PAGE}=http://gateway:4100,http://localhost:3000=http://gateway:4101`,
      },
      [
        "http://gateway:4100/api/v1/mcp-apps/keys",
        "http://gateway:4101/api/v1/mcp-apps/keys",
      ],
    ],
    [
      "each listed page origin, but the app's, without upstreams",
      { AOS_UI_PUBLIC_ORIGIN: `${PAGE}, tauri://localhost, ${GUEST_PAGE}` },
      [`${PAGE}/api/v1/mcp-apps/keys`, `${GUEST_PAGE}/api/v1/mcp-apps/keys`],
    ],
    ["none without either", {}, []],
  ])("reads the view identity keys at %s", (_case, environment, urls) => {
    expect(identityKeyUrls(fileReadSettings(environment).options)).toEqual(urls)
  })

  it.each([
    ["the data directory is unset", { AOS_UI_PUBLIC_ORIGIN: PAGE }, false],
    ["no key URL is left", {}, true],
  ])(
    "offers no comment tools, opening no store, when %s",
    (_case, environment, withDirectory) => {
      const directory = mkdtempSync(join(tmpdir(), "aos-ui-comments-"))
      onTestFinished(() => rmSync(directory, { recursive: true, force: true }))
      const createVerifier = vi.fn()
      const settings = {
        ...environment,
        ...(withDirectory ? { [DATA_DIR_SETTING]: directory } : {}),
      }

      const { comments, note } = commentSettings(
        settings,
        fileReadSettings(settings).options,
        createVerifier
      )

      expect(comments).toBeUndefined()
      expect(note).toMatch(/^Artifact comments are off/u)
      expect(createVerifier).not.toHaveBeenCalled()
      expect(existsSync(join(directory, COMMENTS_FILE))).toBe(false)
    }
  )

  it("opens the store in the data directory with a verifier of the key URLs, and refuses to start with no verifier released", () => {
    const parent = mkdtempSync(join(tmpdir(), "aos-ui-comments-"))
    onTestFinished(() => rmSync(parent, { recursive: true, force: true }))
    const directory = join(parent, "data")
    const environment = {
      AOS_UI_PUBLIC_ORIGIN: PAGE,
      [DATA_DIR_SETTING]: directory,
    }
    const fileReads = fileReadSettings(environment).options
    const createVerifier = vi.fn(() => async () => undefined)

    const { comments } = commentSettings(environment, fileReads, createVerifier)

    expect(comments).toBeDefined()
    expect(createVerifier).toHaveBeenCalledWith([
      `${PAGE}/api/v1/mcp-apps/keys`,
    ])
    expect(existsSync(join(directory, COMMENTS_FILE))).toBe(true)
    expect(() => commentSettings(environment, fileReads)).toThrow(
      /does not ship yet/u
    )
  })
})
