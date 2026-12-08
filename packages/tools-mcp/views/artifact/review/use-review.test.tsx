import { act, renderHook, waitFor } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"

import { VIEW_LABELS } from "../../locale"
import type { ViewApp } from "../../view"
import { frameEvent } from "./frame"
import type { SurfaceSelection } from "./surface"
import { useReview, type ReviewKind } from "./use-review"

const FILE_ID = "2ac3018a4fdefe21"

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
                author: { kind: "person" },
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

function mount(
  app: ViewApp,
  {
    context = { "aos/agentRunning": false },
    kind = "markdown",
  }: { context?: Record<string, unknown>; kind?: ReviewKind } = {}
) {
  return renderHook(
    (current) =>
      useReview({
        app,
        context: current,
        filename: "brief.md",
        fileId: FILE_ID,
        kind,
        source: kind === "html" ? `<p>${selection.block}</p>` : selection.block,
        revision: "r1",
        active: true,
        labels: VIEW_LABELS.en.review,
        locale: "en",
      }),
    { initialProps: context }
  )
}

const saves = (callServerTool: ReturnType<typeof vi.fn>) =>
  callServerTool.mock.calls.filter(([{ name }]) => name === "comments_save")

describe("the comment layer's trust in the page", () => {
  it("makes no comment or edit from what an HTML file's frame posts, and lets it name no waiting comment as an edit", async () => {
    const { app, callServerTool } = fakePage()
    const { result } = mount(app, { kind: "html" })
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

    // While the person edits, the frame names their waiting comment as the
    // edit it laid, unchanged, which would remove it.
    act(() => result.current.openBox(selection))
    act(() => result.current.addComment("keep the 12%"))
    const [comment] = result.current.waiting
    act(() => result.current.startEdit(selection))
    const passage = `<p>${selection.block}</p>`
    const named = frameEvent(
      {
        source: frame,
        data: {
          type: "aos/edited",
          commit: true,
          laid: comment!.key,
          before: passage,
          after: passage,
        },
      },
      frame
    )
    act(() => result.current.receive(named!))
    expect(result.current.waiting).toEqual([comment])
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
      file: FILE_ID,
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

  it.each([
    [
      "joins the running turn and ends with it where a send steers",
      true,
      "working",
      "ended",
    ],
    [
      "waits for a turn of its own where it does not",
      false,
      "queued",
      "working",
    ],
  ])(
    "made while the Agent works %s",
    async (_case, steers, whileRunning, afterTurn) => {
      const { app } = fakePage()
      const running = {
        "aos/agentRunning": true,
        ...(steers ? { "aos/sendSteers": true } : {}),
      }
      const { result, rerender } = mount(app, { context: running })
      await waitFor(() => expect(result.current.on).toBe(true))
      act(() => result.current.openBox(selection))
      act(() => result.current.addComment("use the 2026 prices"))
      await act(() => result.current.sendNow())
      expect(result.current.send?.state).toBe(whileRunning)

      rerender({ ...running, "aos/agentRunning": false })

      expect(result.current.send?.state).toBe(afterTurn)
    }
  )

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
