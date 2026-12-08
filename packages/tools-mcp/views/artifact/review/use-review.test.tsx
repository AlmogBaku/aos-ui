import { act, renderHook, waitFor } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"

import { useFakeClock } from "../../../../../test/support/fake-clock"
import { VIEW_LABELS } from "../../locale"
import type { ViewApp } from "../../view"
import { frameEvent } from "./frame"
import type { SurfaceCommand, SurfaceEvent, SurfaceSelection } from "./surface"
import { AUTO_SEND_MS, useReview, type ReviewKind } from "./use-review"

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

type Mounted = ReturnType<typeof mount>["result"]

/** A surface on the selection's block that records what the layer tells it. */
function attachSurface(result: Mounted) {
  const surface = vi.fn<(command: SurfaceCommand) => void>()
  act(() => {
    result.current.attach(surface)
    result.current.setMarkdownBlocks(selection.block, [
      { text: selection.block, ser: selection.block },
    ])
  })
  return surface
}

/** The person opens an edit on the selection's block. */
function openEdit(result: Mounted) {
  act(() => result.current.startEdit(selection))
  act(() =>
    result.current.receive({
      type: "aos/editing",
      rect: selection.rect,
      formats: { b: false, i: false, c: false, href: false },
    })
  )
}

/** The edit ends reading `after`, on the edit the layer last laid there, as the surface reports it. */
function endEdit(
  result: Mounted,
  surface: ReturnType<typeof attachSurface>,
  after: string
) {
  const laid = surface.mock.calls
    .flatMap(([command]) => (command.type === "aos/edits" ? [command] : []))
    .at(-1)?.edits[0]
  act(() =>
    result.current.receive({
      type: "aos/edited",
      commit: true,
      laid: laid?.id,
      before: laid?.html ?? selection.block,
      after,
    })
  )
}

const reading = (percent: string) =>
  selection.block.replace("12%", `${percent}%`)
const editTo = (percent: string) => ({
  kind: "edit",
  old: "12",
  new: percent,
  prefix: "renewal keeps a ",
  suffix: "% uplift for",
})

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

  it("ends an open edit, keeping its change, and sends it with the rest", async () => {
    const { app, callServerTool, sendMessage } = fakePage()
    const { result } = mount(app)
    await waitFor(() => expect(result.current.on).toBe(true))
    const surface = attachSurface(result)
    act(() => result.current.openBox(selection))
    act(() => result.current.addComment("use the 2026 prices"))
    openEdit(result)

    await act(() => result.current.sendNow())
    expect(surface).toHaveBeenCalledWith({ type: "aos/end-edit", commit: true })
    expect(saves(callServerTool)).toEqual([])

    endEdit(result, surface, reading("9"))
    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1))
    expect(saves(callServerTool)[0]![0].arguments.items).toEqual([
      expect.objectContaining({
        item: expect.objectContaining({ kind: "comment" }),
      }),
      { op: "add", item: editTo("9") },
    ])
    expect(result.current.waiting).toEqual([])
  })

  it.each([
    ["refused to open it", { type: "aos/refused", reason: "block" }],
    ["was replaced by a new page", { type: "aos/ready", deck: false }],
  ] as const)(
    "goes at once where the surface %s, so no edit is open",
    async (_case, event) => {
      const { app, sendMessage } = fakePage()
      const { result } = mount(app)
      await waitFor(() => expect(result.current.on).toBe(true))
      attachSurface(result)
      act(() => result.current.openBox(selection))
      act(() => result.current.addComment("use the 2026 prices"))
      act(() => result.current.startEdit(selection))
      act(() => result.current.receive(event))

      await act(() => result.current.sendNow())
      expect(sendMessage).toHaveBeenCalledTimes(1)
    }
  )

  it("waits while an edit is open, and goes a full minute after it ends", async () => {
    const clock = useFakeClock()
    const { app, sendMessage } = fakePage()
    const { result } = mount(app)
    await act(() => clock.advance(0))
    const surface = attachSurface(result)
    act(() => result.current.setReviewing(true))
    act(() => result.current.openBox(selection))
    act(() => result.current.addComment("use the 2026 prices"))
    openEdit(result)

    await act(() => clock.advance(2 * AUTO_SEND_MS))
    expect(sendMessage).not.toHaveBeenCalled()

    endEdit(result, surface, reading("9"))
    await act(() => clock.advance(AUTO_SEND_MS - 1_000))
    expect(sendMessage).not.toHaveBeenCalled()
    await act(() => clock.advance(1_000))
    expect(sendMessage).toHaveBeenCalledTimes(1)
  })
})

describe("an edit", () => {
  it.each([
    ["over the edit limit", { block: "x".repeat(2_001) }, { kind: "toolong" }],
    ["whose block takes none", { editable: false }, undefined],
  ])("opens on no passage %s", async (_case, picked, notice) => {
    const { app } = fakePage()
    const { result } = mount(app)
    await waitFor(() => expect(result.current.on).toBe(true))
    const surface = attachSurface(result)
    act(() => result.current.startEdit({ ...selection, ...picked }))
    expect(result.current.notice).toEqual(notice)
    expect(
      surface.mock.calls.some(([command]) => command.type === "aos/edit")
    ).toBe(false)
  })

  it("made again on a block with a waiting edit changes that edit, and one back to the file's text removes it", async () => {
    const { app } = fakePage()
    const { result } = mount(app)
    await waitFor(() => expect(result.current.on).toBe(true))
    const surface = attachSurface(result)

    openEdit(result)
    endEdit(result, surface, reading("9"))
    const [first] = result.current.waiting
    expect(first?.item).toEqual(editTo("9"))

    openEdit(result)
    endEdit(result, surface, reading("8"))
    expect(result.current.waiting).toEqual([
      expect.objectContaining({ key: first!.key, item: editTo("8") }),
    ])

    openEdit(result)
    endEdit(result, surface, selection.block)
    expect(result.current.waiting).toEqual([])
  })

  it("is laid once, however often the page reports a layout that changes nothing", async () => {
    const { app } = fakePage()
    const { result } = mount(app)
    await waitFor(() => expect(result.current.on).toBe(true))
    const surface = attachSurface(result)
    openEdit(result)
    endEdit(result, surface, reading("9"))
    const laid = () =>
      surface.mock.calls.filter(([command]) => command.type === "aos/edits")
        .length
    const before = laid()
    const report: SurfaceEvent = {
      type: "aos/layout",
      marks: [],
      missing: [],
      unlaid: [],
      width: 400,
      height: 300,
    }
    act(() => result.current.receive({ ...report }))
    act(() => result.current.receive({ ...report }))
    expect(laid()).toBe(before)
  })
})
