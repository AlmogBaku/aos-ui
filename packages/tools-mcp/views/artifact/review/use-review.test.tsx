import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react"
import type { ReactNode } from "react"
import { describe, expect, it, onTestFinished, vi } from "vitest"

import { useFakeClock } from "../../../../../test/support/fake-clock"
import { VIEW_LABELS } from "../../locale"
import type { ViewApp } from "../../view"
import { CsvTable } from "../csv-table"
import { Markdown } from "../markdown"
import { frameEvent } from "./frame"
import type { SurfaceCommand, SurfaceEvent, SurfaceSelection } from "./surface"
import {
  AUTO_SEND_MS,
  ReviewProvider,
  useReview,
  type ReviewKind,
} from "./use-review"

const FILE_ID = "2ac3018a4fdefe21"

/**
 * A page whose comment store lists `stored` and keeps what it is given, and
 * whose message send answers `sent`.
 */
function fakePage(sent: { isError?: boolean } = {}, stored: object[] = []) {
  let next = 0
  const callServerTool = vi.fn<ViewApp["callServerTool"]>(
    async ({ name, arguments: args }) => {
      if (name === "comments_list")
        return { content: [], structuredContent: { items: stored } }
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

/** An item the store already keeps, as the person wrote it. */
const kept = (item: object) => ({
  author: { kind: "person" },
  createdAt: "2026-12-07T09:00:00.000Z",
  ...item,
})

function mount(
  app: ViewApp,
  {
    context = { "aos/agentRunning": false },
    kind = "markdown",
    version = kind === "html" ? `<p>${selection.block}</p>` : selection.block,
  }: {
    context?: Record<string, unknown>
    kind?: ReviewKind
    version?: string | Blob
  } = {}
) {
  return renderHook(
    (current) =>
      useReview({
        app,
        context: current,
        filename: "brief.md",
        fileId: FILE_ID,
        kind,
        version,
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
    result.current.setBlocks(selection.block, [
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

  it("saves a reply on its thread and names the thread it answers", async () => {
    const thread = kept({
      kind: "comment",
      id: "c1",
      quote: "12% uplift",
      text: "use the 2026 prices",
    })
    const { app, callServerTool, sendMessage } = fakePage({}, [thread])
    const { result } = mount(app)
    await waitFor(() => expect(result.current.threads).toHaveLength(1))
    act(() => result.current.addReply("c1", "and round them"))
    await act(() => result.current.sendNow())
    expect(saves(callServerTool)[0]![0].arguments.items).toEqual([
      {
        op: "add",
        item: { kind: "reply", parentId: "c1", text: "and round them" },
      },
    ])
    const text = sendMessage.mock.calls[0]![0].content[0].text as string
    expect(text.split("\n\n")[1]).toBe(
      'c1 · reply on "12% uplift" — and round them'
    )
  })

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
    ["was replaced by a new page", { type: "aos/ready" }],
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
    [
      "over the edit limit",
      { block: "x".repeat(2_001) },
      { kind: "toolong" },
      "markdown",
    ],
    ["whose block takes none", { editable: false }, undefined, "markdown"],
    ["of a PDF, which takes comments alone", {}, undefined, "pdf"],
  ] as const)("opens on no passage %s", async (_case, picked, notice, kind) => {
    const { app } = fakePage()
    const { result } = mount(app, { kind })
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
      width: 400,
      height: 300,
    }
    act(() => result.current.receive({ ...report }))
    act(() => result.current.receive({ ...report }))
    expect(laid()).toBe(before)
  })
})

describe("an edit in each kind of file", () => {
  const blob = new Blob(["synthetic"])
  const payment = "Payment is due within 30 days."
  it.each([
    [
      "a CSV file's cell, by its address",
      "csv",
      "item,price\nlamp,$40",
      undefined,
      { before: "$40", after: "$45 & up", place: { cell: "B2" } },
      { kind: "edit", old: "$40", new: "$45 & up", place: { cell: "B2" } },
    ],
    [
      "a spreadsheet's cell, on the sheet on screen",
      "sheet",
      blob,
      { sheet: "Leads" },
      { before: "40", after: "45", place: { cell: "F2" } },
      {
        kind: "edit",
        old: "40",
        new: "45",
        place: { sheet: "Leads", cell: "F2" },
      },
    ],
    [
      "a Word paragraph, with the bold its run sets by its style",
      "docx",
      blob,
      undefined,
      {
        before: payment,
        after:
          'Payment is due within <span style="font-weight: bold">45</span> days.',
        place: { block: 1 },
      },
      {
        kind: "edit",
        old: payment,
        new: "Payment is due within <strong>45</strong> days.",
        place: { block: 1 },
      },
    ],
    [
      "a Markdown block, on the one of its alike it was made on",
      "markdown",
      selection.block,
      undefined,
      { before: selection.block, after: reading("9"), place: { block: 1 } },
      { ...editTo("9"), place: { block: 1 } },
    ],
  ] as const)("is %s", async (_case, kind, version, showing, edited, item) => {
    const { app } = fakePage()
    const { result } = mount(app, { kind, version })
    await waitFor(() => expect(result.current.on).toBe(true))
    attachSurface(result)
    if (showing)
      act(() => result.current.setShowing({ ...showing, show: vi.fn() }))
    act(() => result.current.startEdit(selection))
    act(() =>
      result.current.receive({ type: "aos/edited", commit: true, ...edited })
    )
    expect(result.current.waiting.map((entry) => entry.item)).toEqual([item])
  })

  it.each([
    [
      "a CSV file's cell, as its text reads",
      "csv",
      "item,price\nlamp,$45",
      { old: "$40", new: "$45", place: { cell: "B2" } },
      "applied",
      () => undefined,
    ],
    [
      "a spreadsheet's cell, as its preview reports the sheets",
      "sheet",
      blob,
      { old: "40", new: "45", place: { sheet: "Leads", cell: "F2" } },
      "open",
      (result: Mounted) =>
        result.current.setBlocks(blob, [
          { text: "45", ser: "45", sheet: "Leads", cell: "F2" },
        ]),
    ],
    [
      "a Word paragraph, as its frame reports the paragraphs",
      "docx",
      blob,
      { old: payment, new: "Payment is due within <strong>45</strong> days." },
      "open",
      (result: Mounted) =>
        result.current.receive({
          type: "aos/blocks",
          blocks: [
            {
              text: "Payment is due within 45 days.",
              ser: "Payment is due within <strong>45</strong> days.",
            },
          ],
        }),
    ],
  ] as const)(
    "reads as applied in a version where %s, and as open while its blocks are unread",
    async (_case, kind, version, edit, unread, report) => {
      const { app } = fakePage({}, [kept({ kind: "edit", id: "e1", ...edit })])
      const { result } = mount(app, { kind, version })
      await waitFor(() => expect(result.current.threads).toHaveLength(1))
      expect(result.current.threads[0]!.status).toBe(unread)
      act(() => report(result))
      expect(result.current.threads[0]!.status).toBe("applied")
    }
  )
})

describe("a file shown a page or a sheet at a time", () => {
  it.each([
    ["a PDF", "pdf", { page: 1 }, { page: 2 }],
    [
      "a spreadsheet",
      "sheet",
      { sheet: "Q1", cell: "B2" },
      { sheet: "Q2", cell: "B2" },
    ],
  ] as const)(
    "in %s marks only what is on screen, and turns to another's item",
    async (_case, kind, here, there) => {
      const comment = (id: string, place: object) =>
        kept({ kind: "comment", id, quote: "12% uplift", text: "why", place })
      const { app } = fakePage({}, [comment("c1", here), comment("c2", there)])
      const { result } = mount(app, { kind, version: new Blob(["synthetic"]) })
      await waitFor(() => expect(result.current.threads).toHaveLength(2))
      const surface = attachSurface(result)
      const show = vi.fn()
      const showing = (place: { page?: number; sheet?: string }) =>
        act(() =>
          result.current.setShowing({
            pages: place.page ? [place.page] : undefined,
            sheet: place.sheet,
            show,
          })
        )
      showing(here)
      const marked = () =>
        surface.mock.calls
          .flatMap(([command]) =>
            command.type === "aos/marks" ? [command] : []
          )
          .at(-1)
          ?.marks.map(({ id }) => id)
      const revealed = () =>
        surface.mock.calls.filter(([command]) => command.type === "aos/reveal")
      expect(marked()).toEqual(["c1"])

      act(() => result.current.reveal("c2"))
      expect(show).toHaveBeenCalledWith(there)
      expect(revealed()).toEqual([])

      showing(there)
      expect(marked()).toEqual(["c2"])
      act(() =>
        result.current.receive({
          type: "aos/layout",
          marks: [{ id: "c2", rect: selection.rect }],
          missing: [],
          width: 400,
          height: 300,
        })
      )
      expect(revealed()).toEqual([[{ type: "aos/reveal", id: "c2" }]])
    }
  )
})

describe("a reviewed file's region", () => {
  const csv = "item,price\nlamp,$40\ndesk,$65"
  /**
   * `preview` of `filename` under the layer as `kind`, its region focused
   * once the layer is on.
   */
  async function focused(
    kind: ReviewKind,
    text: string,
    filename: string,
    preview: ReactNode
  ) {
    const { app } = fakePage()
    function Reviewing({ children }: { children: ReactNode }) {
      const review = useReview({
        app,
        context: { "aos/agentRunning": false },
        filename,
        fileId: FILE_ID,
        kind,
        version: text,
        revision: "r1",
        active: true,
        labels: VIEW_LABELS.en.review,
        locale: "en",
      })
      return (
        <ReviewProvider value={review.on ? review : undefined}>
          {children}
        </ReviewProvider>
      )
    }
    // Every cell and range is laid out, so the surface's keys have passages
    // to step to and selections to read.
    const box = [new DOMRect(0, 0, 10, 10)]
    const rects = vi
      .spyOn(Element.prototype, "getClientRects")
      .mockReturnValue(box as unknown as DOMRectList)
    Object.defineProperty(Range.prototype, "getClientRects", {
      configurable: true,
      value: () => box,
    })
    Element.prototype.scrollIntoView = () => {}
    onTestFinished(() => {
      rects.mockRestore()
      delete (Range.prototype as Partial<Range>).getClientRects
      delete (Element.prototype as Partial<Element>).scrollIntoView
    })
    const { unmount } = render(<Reviewing>{preview}</Reviewing>)
    onTestFinished(unmount)
    const region = () => screen.getByRole("region", { name: filename })
    await waitFor(() =>
      expect(region()).toHaveAccessibleDescription(VIEW_LABELS.en.review.keys)
    )
    // The layer comes on once the list answers; the surface takes keys a
    // render later, when it is told the layer is reviewing.
    await act(async () => {})
    region().focus()
    return region()
  }
  const focusedTable = () =>
    focused(
      "csv",
      csv,
      "spend.csv",
      <CsvTable
        text={csv}
        label="spend.csv"
        truncatedLabel={() => ""}
        style={{ height: 200 }}
      />
    )
  /** Selects the cell that reads `text`, as a double-click would. */
  const selectCell = (text: string) => {
    const range = document.createRange()
    range.selectNodeContents(
      screen.getByRole("cell", { name: text }).firstChild!
    )
    getSelection()!.removeAllRanges()
    getSelection()!.addRange(range)
  }

  it("scrolls on Up and Down until a cell is chosen, then moves by cell", async () => {
    const region = await focusedTable()
    for (const key of ["ArrowDown", "ArrowUp"])
      expect(fireEvent.keyDown(region, { key })).toBe(true)
    selectCell("lamp")
    expect(fireEvent.keyDown(region, { key: "ArrowDown" })).toBe(false)
    expect(screen.getByRole("cell", { name: "$40" })).toHaveFocus()
  })

  it.each([
    ["Enter", { key: "Enter" }, "textbox", "Comment for the Agent"],
    ["E", { key: "e", code: "KeyE" }, "toolbar", "Formatting"],
  ] as const)(
    "opens on %s on the focused region for the selection",
    async (_, key, role, name) => {
      const region = await focusedTable()
      selectCell("lamp")
      expect(screen.queryByRole(role, { name })).toBeNull()
      expect(fireEvent.keyDown(region, key)).toBe(false)
      expect(await screen.findByRole(role, { name })).toBeInTheDocument()
    }
  )
  it("leaves the keys typed in Markdown's comment box, which its region holds, to the box", async () => {
    const source = "Renewal keeps a 12% uplift."
    const region = await focused(
      "markdown",
      source,
      "brief.md",
      <Markdown
        source={source}
        label="brief.md"
        openLink={vi.fn()}
        read={vi.fn()}
        labels={VIEW_LABELS.en.artifact}
        style={{}}
      />
    )
    expect(fireEvent.keyDown(region, { key: "Enter" })).toBe(false)
    const box = await screen.findByRole("textbox", {
      name: "Comment for the Agent",
    })
    for (const key of [{ key: "e", code: "KeyE" }, { key: "Enter" }])
      expect(fireEvent.keyDown(box, key)).toBe(true)
    expect(screen.queryByRole("toolbar", { name: "Formatting" })).toBeNull()
  })
})
