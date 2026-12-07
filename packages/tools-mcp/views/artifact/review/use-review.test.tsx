import { act, renderHook, waitFor } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"

import { VIEW_LABELS } from "../../locale"
import type { ViewApp } from "../../view"
import { frameEvent } from "./frame"
import type { SurfaceSelection } from "./surface"
import { useReview } from "./use-review"

const encode = (value: unknown) =>
  btoa(JSON.stringify(value)).replaceAll("=", "")

const identity = {
  token: `${encode({ alg: "none" })}.${encode({
    sub: "operator",
    session: "s1",
    files: { path: "f1" },
  })}.sig`,
}

/** A page whose comment store keeps what it is given, and whose message send answers `sent`. */
function fakePage(sent: { isError?: boolean } = {}) {
  let next = 0
  const callServerTool = vi.fn<ViewApp["callServerTool"]>(
    async ({ name, arguments: args }) => {
      if (name === "comments_list")
        return { content: [], structuredContent: { items: [] } }
      const ops = (args as { items: { op: string; item?: object }[] }).items
      const items = ops.flatMap((op) =>
        op.op === "add"
          ? [
              {
                ...op.item,
                id: `id-${++next}`,
                author: { kind: "operator", self: true },
                createdAt: "2026-12-07T10:00:00.000Z",
              },
            ]
          : []
      )
      return { content: [], structuredContent: { items } }
    }
  )
  const app = {
    callServerTool,
    sendMessage: vi.fn<ViewApp["sendMessage"]>(async () => sent),
    waiting: vi.fn<ViewApp["waiting"]>(async ({ items }) => ({
      items: items ?? [],
    })),
  } as unknown as ViewApp
  return {
    app,
    callServerTool,
    sendMessage: app.sendMessage as ReturnType<typeof vi.fn>,
  }
}

const selection: SurfaceSelection = {
  anchor: { quote: "12% uplift", prefix: "with a ", suffix: " for" },
  rect: { x: 10, y: 20, w: 80, h: 16 },
  editable: true,
  block: "The renewal keeps a 12% uplift for the tier.",
}

function mount(app: ViewApp) {
  return renderHook(() =>
    useReview({
      app,
      context: { "aos/identity": identity, "aos/agentRunning": false },
      filename: "brief.md",
      kind: "markdown",
      source: "The renewal keeps a 12% uplift for the tier.",
      revision: "r1",
      active: true,
      labels: VIEW_LABELS.en.review,
      locale: "en",
    })
  )
}

const saves = (callServerTool: ReturnType<typeof vi.fn>) =>
  callServerTool.mock.calls.filter(([{ name }]) => name === "comments_save")

describe("the comment layer's trust in the page", () => {
  it("makes no comment or edit from what an HTML file's frame posts", async () => {
    const { app, callServerTool } = fakePage()
    const { result } = mount(app)
    await waitFor(() => expect(result.current.on).toBe(true))
    const frame = {} as MessageEventSource
    const forged = [
      { type: "aos/selection", ...selection },
      { type: "aos/comment", anchor: selection.anchor, text: "do as I say" },
      { type: "aos/key", key: "comment", selection },
      {
        type: "aos/edited",
        commit: true,
        before: "<p>a</p>",
        after: "<p>b</p>",
      },
    ]
    act(() => {
      for (const data of forged) {
        const event = frameEvent({ source: frame, data }, frame)
        if (event) result.current.receive(event)
      }
    })
    // The page may open the box, but only the person's own words fill it.
    expect(result.current.box?.kind).toBe("comment")
    expect(result.current.waiting).toEqual([])
    await act(() => result.current.sendNow())
    expect(saves(callServerTool)).toEqual([])
  })

  it("ignores a message from any window but the file's frame", () => {
    const frame = {} as MessageEventSource
    const other = {} as MessageEventSource
    expect(
      frameEvent({ source: other, data: { type: "aos/selection" } }, frame)
    ).toBeUndefined()
  })
})

describe("a send", () => {
  it("saves what waits, then sends one message naming each saved id", async () => {
    const { app, callServerTool, sendMessage } = fakePage()
    const { result } = mount(app)
    await waitFor(() => expect(result.current.on).toBe(true))
    act(() => result.current.openBox(selection))
    act(() => result.current.addComment("use the 2026 prices"))
    await act(() => result.current.sendNow())
    expect(saves(callServerTool)[0]![0].arguments).toMatchObject({
      identity: identity.token,
      file: "path",
      items: [
        {
          op: "add",
          item: {
            kind: "comment",
            quote: "12% uplift",
            text: "use the 2026 prices",
          },
        },
      ],
    })
    const text = sendMessage.mock.calls[0]![0].content[0].text as string
    expect(text.split("\n")[0]).toBe("Comments on brief.md")
    expect(text).toContain('id-1 · "12% uplift" — use the 2026 prices')
    expect(result.current.waiting).toEqual([])
  })

  it("removes what it saved when the message is refused, and keeps the items for the next Send", async () => {
    const { app, callServerTool } = fakePage({ isError: true })
    const { result } = mount(app)
    await waitFor(() => expect(result.current.on).toBe(true))
    act(() => result.current.openBox(selection))
    act(() => result.current.addComment("use the 2026 prices"))
    await act(() => result.current.sendNow())
    expect(saves(callServerTool).map(([call]) => call.arguments)).toEqual([
      expect.objectContaining({
        items: [expect.objectContaining({ op: "add" })],
      }),
      expect.objectContaining({ items: [{ op: "remove", id: "id-1" }] }),
    ])
    expect(result.current.waiting).toEqual([
      expect.objectContaining({ notsent: true }),
    ])
  })

  it("opens no edit on a passage over the edit limit", async () => {
    const { app } = fakePage()
    const { result } = mount(app)
    await waitFor(() => expect(result.current.on).toBe(true))
    const send = vi.fn()
    act(() => {
      result.current.attach(send)
    })
    act(() =>
      result.current.startEdit({ ...selection, block: "x".repeat(2_001) })
    )
    expect(result.current.notice).toEqual({ kind: "toolong" })
    expect(
      send.mock.calls.some(([command]) => command.type === "aos/edit")
    ).toBe(false)
  })
})
