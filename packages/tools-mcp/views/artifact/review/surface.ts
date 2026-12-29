import type { Anchor, Format, ReviewKit } from "./kit"

/** How one comment or edit draws: its state, which also ranks it. */
export type MarkStatus =
  | "draft"
  | "waiting"
  | "notsent"
  | "sent"
  | "open"
  | "replied"
  | "applied"
  | "notapplied"

/** One passage the surface highlights, inside its `cell` alone when it names one. */
export type SurfaceMark = {
  id: string
  anchor: Anchor
  status: MarkStatus
  kind: "comment" | "edit"
  page?: number | undefined
  cell?: string | undefined
}

/**
 * One edit laid over the page: the block whose text was `block` shows
 * `html`. Of several blocks that read alike, it is the one `at` counts to
 * from 0, else the first; a table's is the cell its `cell` names.
 */
export type LaidEdit = {
  id: string
  block: string
  html: string
  at?: number | undefined
  cell?: string | undefined
}

/**
 * Where a passage is: its page, its line of code, its table cell, and which of the
 * blocks that read as its block does is its own, counted from 0.
 */
export type SurfacePlace = {
  page?: number | undefined
  line?: number | undefined
  cell?: string | undefined
  block?: number | undefined
}

/** A box, in CSS pixels from the surface's top start corner as laid out now. */
export type Rect = { x: number; y: number; w: number; h: number }

/** What the view asks of the surface. */
export type SurfaceCommand =
  | { type: "aos/review"; on: boolean }
  | {
      type: "aos/marks"
      marks: SurfaceMark[]
      draft?: Anchor | undefined
      draftPage?: number | undefined
    }
  | { type: "aos/edits"; edits: LaidEdit[] }
  | { type: "aos/edit"; anchor: Anchor }
  | { type: "aos/end-edit"; commit: boolean }
  | { type: "aos/format"; format: Format; href?: string | undefined }
  | { type: "aos/focus-edit" }
  | { type: "aos/reveal"; id: string }
  | { type: "aos/unselect" }
  | { type: "aos/overview"; on: boolean }

/** A selection, widened to whole words: what it quotes and where it ends. */
export type SurfaceSelection = {
  anchor: Anchor
  rect: Rect
  /** Whether its block takes an edit: one block, short enough, holding no list or table. */
  editable: boolean
  /** Its block's text, as it reads. */
  block: string
  slide?: number | undefined
  /** Its page, its line of code, or its cell. */
  place?: SurfacePlace | undefined
}

/** What the surface tells the view. The view trusts none of it to make a comment. */
export type SurfaceEvent =
  | { type: "aos/ready" }
  | ({ type: "aos/selection" } & Partial<SurfaceSelection>)
  | {
      type: "aos/layout"
      marks: {
        id: string
        rect?: Rect | undefined
        slide?: number | undefined
      }[]
      missing: string[]
      draft?: Rect | undefined
      slides?: Rect[] | undefined
      width: number
      height: number
    }
  | { type: "aos/press"; id: string }
  | {
      type: "aos/key"
      key: "comment" | "edit" | "escape" | "link" | "bar"
      selection?: SurfaceSelection | undefined
    }
  | {
      type: "aos/editing"
      rect: Rect
      formats: { b: boolean; i: boolean; c: boolean; href: boolean }
    }
  | {
      type: "aos/edited"
      commit: boolean
      laid?: string | undefined
      before: string
      after: string
      /** The edited block's cell, and which of the blocks that read as it did it is. */
      place?: SurfacePlace | undefined
    }
  | { type: "aos/refused"; reason: "long" | "block" }
  | { type: "aos/redrawn"; id: string }
  | {
      type: "aos/deck"
      slide: number
      total: number
      overview: boolean
      paused: boolean
    }
  /** A Word frame's paragraphs once it has drawn them: what each reads, and its fragment. */
  | { type: "aos/blocks"; blocks: { text: string; ser: string }[] }

export type SurfaceOptions = {
  /** The formats an edit keeps. */
  formats: Format[]
  /** The longest block an edit opens on. */
  limit: number
  /** Whether the surface is an HTML file's own frame, which may be a deck. */
  frame: boolean
  /** Whether a selection names its line, counted in the text from the root's start. */
  lines?: boolean
  /** Whether the root holds a file's pages, each named by its `data-page`. */
  pages?: boolean
  /** The highlight styles a frame draws with; the view has its own. */
  css?: string
}

/** The surface's own handle: commands in, and a way to stop. */
export type Surface = {
  handle: (command: SurfaceCommand) => void
  destroy: () => void
}

/**
 * The review surface over one rendered file: it reports the selection,
 * widened to whole words, draws each comment's highlight with the CSS Custom
 * Highlight API, reports where each one ends, lays the person's edits over
 * their blocks, and opens one block for editing in place. It runs in the
 * view over a Markdown file and, from its source, inside an HTML file's
 * frame, so it references nothing outside its own body.
 *
 * `container`, when given, is what its rectangles are measured from, else
 * the window. In the view, `keys` is the focusable region around `root`
 * whose keys it reads; the frame reads its window's.
 */
export function installSurface(
  win: Window,
  root: HTMLElement,
  kit: ReviewKit,
  post: (event: SurfaceEvent) => void,
  options: SurfaceOptions,
  container?: HTMLElement,
  keys?: HTMLElement
): Surface {
  const doc = win.document
  // The frame's own constructors, not the view's.
  const scope = win as Window & typeof globalThis
  const HIGHLIGHT_ORDER: MarkStatus[] = [
    "sent",
    "open",
    "applied",
    "replied",
    "waiting",
    "notapplied",
    "notsent",
    "draft",
  ]
  // A table's column letters and row numbers name its cells, and are no part of it.
  const SKIP =
    "script,style,noscript,template,[data-aos-layer],[data-review-skip]"
  // Text inside these is not prose; a block holding any of them, or a table,
  // list or image, is more than one passage.
  const NOT_TEXT =
    "pre,textarea,select,button,input,svg,canvas,iframe,video,audio"
  const NOT_EDITABLE = `${NOT_TEXT},img,table,ul,ol`
  let review = false
  let marks: SurfaceMark[] = []
  let draft: Anchor | undefined
  let draftPage: number | undefined
  let laid = new Map<
    Element,
    { id: string; original: string; text: string; html?: string | undefined }
  >()
  let editing:
    | {
        el: HTMLElement
        before: string
        range: [number, number]
        listeners: [string, EventListener][]
      }
    | undefined
  let dragging = false
  let selectedAtDown = false
  let reported = false
  let cache: ReturnType<typeof buildIndex> | undefined
  const ranges = new Map<string, Range>()
  let draftRange: Range | undefined
  let frameRequest = 0
  let quiet = false

  // ---------- The text, as it reads ----------
  type Segment = { node: Text; start: number; raw: number[] }
  const displays = new Map<Element, boolean>()
  const isBlock = (element: Element) => {
    let known = displays.get(element)
    if (known === undefined) {
      const display = win.getComputedStyle(element).display
      known = !(display.startsWith("inline") || display === "contents")
      displays.set(element, known)
    }
    return known
  }
  /** The nearest element around `node` that lays its text out as a block. */
  const blockOf = (node: Node): Element => {
    let element = node.nodeType === 1 ? (node as Element) : node.parentElement
    while (element && element !== root && !isBlock(element))
      element = element.parentElement
    return element ?? root
  }
  /**
   * Every text node under the root in order, its text joined with each run
   * of space shown as one and a line break between blocks, so a quote reads
   * as the page reads, whatever the file's own spacing.
   */
  function buildIndex() {
    displays.clear()
    const segments: Segment[] = []
    let text = ""
    let lastBlock: Element | undefined
    const walker = doc.createTreeWalker(root, 4)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement
      if (!parent || parent.closest(SKIP)) continue
      const block = blockOf(node)
      if (lastBlock && block !== lastBlock && text && !/\s$/u.test(text))
        text += "\n"
      lastBlock = block
      const data = (node as Text).data
      const segment: Segment = {
        node: node as Text,
        start: text.length,
        raw: [],
      }
      for (let i = 0; i < data.length; i++) {
        const space = /\s/u.test(data[i]!)
        if (space && (text === "" || /\s$/u.test(text))) continue
        text += space ? " " : data[i]
        segment.raw.push(i)
      }
      if (segment.raw.length) segments.push(segment)
    }
    return { text, segments }
  }
  const index = () => (cache ??= buildIndex())
  /** The offset in the text of a point in the page. */
  function offsetOf(node: Node, offset: number) {
    const { segments, text } = index()
    const own = segments.find((segment) => segment.node === node)
    if (own) {
      const before = own.raw.filter((raw) => raw < offset).length
      return own.start + before
    }
    // A point between elements: the first text after it.
    const point = node.nodeType === 3 ? node : (node.childNodes[offset] ?? null)
    for (const segment of segments) {
      if (point === null) break
      const position = point.compareDocumentPosition(segment.node)
      if (segment.node === point || position & 4 || position & 16)
        return segment.start
    }
    return text.length
  }
  /** The page's range for `[start, end)` of the text. */
  function rangeOf(start: number, end: number) {
    const { segments } = index()
    const first = segments.find(
      (segment) => start < segment.start + segment.raw.length
    )
    let last: Segment | undefined
    for (const segment of segments) if (segment.start < end) last = segment
    if (!first || !last) return undefined
    const range = doc.createRange()
    const from = Math.max(0, start - first.start)
    range.setStart(first.node, first.raw[from] ?? first.node.data.length)
    const to = Math.min(last.raw.length, end - last.start)
    range.setEnd(
      last.node,
      to <= 0 ? 0 : (last.raw[to - 1] ?? last.node.data.length - 1) + 1
    )
    return range
  }
  /** The span of the text a block takes. */
  function blockSpan(element: Element) {
    const { segments } = index()
    let start = -1
    let end = -1
    for (const segment of segments) {
      if (!element.contains(segment.node)) continue
      if (start < 0) start = segment.start
      end = segment.start + segment.raw.length
    }
    return start < 0 ? undefined : ([start, end] as [number, number])
  }

  // ---------- Where things are ----------
  const origin = () => {
    if (!container) return { x: 0, y: 0 }
    const box = container.getBoundingClientRect()
    return { x: box.left, y: box.top }
  }
  const toRect = (box: DOMRect | undefined): Rect | undefined => {
    if (!box) return undefined
    const at = origin()
    return {
      x: box.left - at.x,
      y: box.top - at.y,
      w: box.width,
      h: box.height,
    }
  }
  const lastBox = (range: Range) => {
    const boxes = [...range.getClientRects()].filter((box) => box.width > 0.5)
    return boxes[boxes.length - 1]
  }

  // ---------- Decks built with reveal ----------
  type Reveal = {
    getIndices: (slide?: Element) => { h: number; v?: number }
    getTotalSlides: () => number
    getHorizontalSlides: () => Element[]
    configure: (config: Record<string, unknown>) => void
    getConfig: () => Record<string, unknown>
    slide: (h: number) => void
    toggleOverview: (on?: boolean) => void
    isOverview: () => boolean
    on: (event: string, listener: () => void) => void
  }
  let reveal: Reveal | undefined
  let revealConfig: Record<string, unknown> | undefined
  const slideOf = (node: Node | undefined) => {
    if (!reveal || !node) return undefined
    const section = (
      node.nodeType === 1 ? (node as Element) : node.parentElement
    )?.closest("section")
    if (!section) return undefined
    try {
      return reveal.getIndices(section).h
    } catch {
      return undefined
    }
  }
  const postDeck = () => {
    if (!reveal) return
    post({
      type: "aos/deck",
      slide: reveal.getIndices().h,
      total: reveal.getHorizontalSlides().length || reveal.getTotalSlides(),
      overview: reveal.isOverview(),
      paused: editing !== undefined,
    })
  }
  /** On Review a deck keeps its slide layout on a phone; an open edit pauses its keys and swipes. */
  const deckFits = () => {
    if (!reveal) return
    try {
      if (review) {
        revealConfig ??= { ...reveal.getConfig() }
        reveal.configure({
          scrollActivationWidth: null,
          keyboard: editing ? false : (revealConfig.keyboard ?? true),
          touch: editing ? false : (revealConfig.touch ?? true),
        })
      } else if (revealConfig) {
        reveal.configure({
          scrollActivationWidth: revealConfig.scrollActivationWidth,
          keyboard: revealConfig.keyboard ?? true,
          touch: revealConfig.touch ?? true,
        })
        revealConfig = undefined
      }
    } catch {
      // The deck's own setting stays.
    }
  }
  const findReveal = () => {
    const candidate = (win as unknown as { Reveal?: Partial<Reveal> }).Reveal
    if (
      !candidate ||
      typeof candidate.getIndices !== "function" ||
      typeof candidate.getTotalSlides !== "function" ||
      typeof candidate.getHorizontalSlides !== "function" ||
      typeof candidate.configure !== "function" ||
      typeof candidate.getConfig !== "function" ||
      typeof candidate.slide !== "function" ||
      typeof candidate.toggleOverview !== "function" ||
      typeof candidate.isOverview !== "function" ||
      typeof candidate.on !== "function"
    )
      return undefined
    return candidate as Reveal
  }

  // ---------- Drawing ----------
  const highlights = (
    win as unknown as { CSS?: { highlights?: HighlightRegistry } }
  ).CSS?.highlights
  const HighlightType = (win as unknown as { Highlight?: typeof Highlight })
    .Highlight
  const NAMES = HIGHLIGHT_ORDER.flatMap((status) => [
    `aos-${status}`,
    `aos-edit-${status}`,
  ])
  function paint() {
    cache = undefined
    ranges.clear()
    draftRange = undefined
    const groups = new Map<string, Range[]>()
    if (review) {
      const { text } = index()
      for (const mark of marks) {
        const at = findIn(text, mark.anchor, mark)
        const range = at && rangeOf(at[0], at[1])
        if (!range) continue
        ranges.set(mark.id, range)
        const name = `aos-${mark.kind === "edit" ? "edit-" : ""}${mark.status}`
        groups.set(name, [...(groups.get(name) ?? []), range])
      }
      const at = draft && findIn(text, draft, { page: draftPage })
      draftRange = at ? rangeOf(at[0], at[1]) : undefined
      if (draftRange) groups.set("aos-draft", [draftRange])
    }
    if (highlights && HighlightType)
      for (const name of NAMES) {
        const list = groups.get(name)
        if (!list) {
          highlights.delete(name)
          continue
        }
        const highlight = new HighlightType(...list)
        const status = name.replace(/^aos-(edit-)?/u, "") as MarkStatus
        highlight.priority = HIGHLIGHT_ORDER.indexOf(status)
        highlights.set(name, highlight)
      }
    layout()
  }
  function layout() {
    frameRequest = 0
    const missing: string[] = []
    const out: { id: string; rect?: Rect; slide?: number }[] = []
    for (const mark of marks) {
      const range = ranges.get(mark.id)
      if (!range) {
        // Words the person then edited still name the file's text.
        const inEdit = [...laid.values()].some(({ text }) =>
          text.includes(mark.anchor.quote)
        )
        if (!inEdit) missing.push(mark.id)
        continue
      }
      out.push({
        id: mark.id,
        rect: toRect(lastBox(range)),
        slide: slideOf(range.startContainer),
      })
    }
    const slides =
      reveal && reveal.isOverview()
        ? reveal
            .getHorizontalSlides()
            .map((slide) => toRect(slide.getBoundingClientRect())!)
        : undefined
    post({
      type: "aos/layout",
      marks: out,
      missing,
      draft: draftRange ? toRect(lastBox(draftRange)) : undefined,
      slides,
      width: (container ?? doc.documentElement).clientWidth,
      height: (container ?? doc.documentElement).clientHeight,
    })
    if (editing) postEditing()
  }
  const relayout = () => {
    if (!frameRequest) frameRequest = win.requestAnimationFrame(layout)
  }

  // ---------- Edits laid over the page ----------
  let wanted = new Map<string, LaidEdit>()
  const plain = (element: Element) =>
    (element.textContent ?? "").replace(/\s+/gu, " ").trim()
  const leafBlocks = () =>
    [...root.querySelectorAll("*")].filter(
      (element) =>
        !element.closest(SKIP) &&
        isBlock(element) &&
        ![...element.querySelectorAll("*")].some((inner) => isBlock(inner))
    )
  /** A block's text as the file has it, under any edit laid over it. */
  const fileText = (element: Element) =>
    laid.get(element)?.text ?? plain(element)
  /** The element around `node` that `name`, such as `data-cell`, names. */
  const namedAround = (node: Node, name: string) => {
    const part = (
      node.nodeType === 1 ? (node as Element) : node.parentElement
    )?.closest(`[${name}]`)
    return part && root.contains(part) ? part : undefined
  }
  const cellOf = (node: Node) =>
    namedAround(node, "data-cell")?.getAttribute("data-cell") ?? undefined
  /**
   * Where a quote is: in its cell's or its page's text alone, when its place
   * names one.
   */
  function findIn(
    text: string,
    anchor: Anchor,
    place: { cell?: string | undefined; page?: number | undefined }
  ) {
    const [name, value] =
      place.cell !== undefined
        ? ["data-cell", place.cell]
        : options.pages && place.page !== undefined
          ? ["data-page", String(place.page)]
          : []
    if (!name) return kit.findAnchor(text, anchor)
    const part = [...root.querySelectorAll(`[${name}]`)].find(
      (element) => element.getAttribute(name) === value
    )
    const span = part && blockSpan(part)
    const at = span && kit.findAnchor(text.slice(...span), anchor)
    return span && at
      ? ([at[0] + span[0], at[1] + span[0]] as const)
      : undefined
  }
  const observer = new scope.MutationObserver((records) => {
    if (quiet) return
    cache = undefined
    for (const [element, { id }] of laid)
      if (
        // The person's own typing is not the page drawing the block again.
        element !== editing?.el &&
        records.some((record) => element.contains(record.target))
      ) {
        laid.delete(element)
        element.removeAttribute("data-aos-edit")
        post({ type: "aos/redrawn", id })
      }
    if (review) {
      // The page's own script drew again: find every passage anew.
      win.requestAnimationFrame(() => {
        if (!quiet) paint()
      })
    }
  })
  /** Runs `change` on the page without the observer taking it for the page's own. */
  const ourselves = (change: () => void) => {
    quiet = true
    try {
      change()
    } finally {
      observer.takeRecords()
      quiet = false
      cache = undefined
    }
  }
  function layEdits(edits: LaidEdit[]) {
    wanted = new Map(edits.map((edit) => [edit.id, edit]))
    ourselves(() => {
      for (const [element, { id, original }] of laid)
        if (!wanted.has(id)) {
          element.innerHTML = original
          element.removeAttribute("data-aos-edit")
          laid.delete(element)
        }
      const placed = new Map(
        [...laid].map(([element, { id }]) => [id, element])
      )
      let blocks: Element[] | undefined
      for (const edit of edits) {
        let element = placed.get(edit.id)
        if (!element) {
          blocks ??= leafBlocks()
          const alike = blocks.filter((block) =>
            edit.cell === undefined
              ? fileText(block) === edit.block
              : block.getAttribute("data-cell") === edit.cell
          )
          const own = alike[edit.at ?? 0]
          element =
            own && !laid.has(own)
              ? own
              : alike.find((block) => !laid.has(block))
          if (!element) continue
          laid.set(element, {
            id: edit.id,
            original: element.innerHTML,
            text: plain(element),
          })
          element.setAttribute("data-aos-edit", edit.id)
        }
        // Against what was laid, not `innerHTML`, which writes quotes bare
        // where `edit.html` escapes them: the same edit never draws again.
        const entry = laid.get(element)!
        if (entry.html !== edit.html) {
          element.innerHTML = edit.html
          entry.html = edit.html
        }
      }
    })
    paint()
  }

  // ---------- The selection ----------
  /**
   * A block the person may edit, such as a paragraph, a list item or a table
   * cell: one that holds no other block, list or table, inside nothing that
   * is not prose.
   */
  const editableBlock = (node: Node) => {
    const block = blockOf(node)
    if (block === root && root !== doc.body) return undefined
    if (block.closest(NOT_TEXT) || block.querySelector(NOT_EDITABLE))
      return undefined
    if ([...block.querySelectorAll("*")].some((inner) => isBlock(inner)))
      return undefined
    return block as HTMLElement
  }
  function selectionAt(
    start: number,
    end: number
  ): SurfaceSelection | undefined {
    const { text } = index()
    const range = rangeOf(start, end)
    if (!range) return undefined
    const box = toRect(lastBox(range))
    if (!box) return undefined
    const block = editableBlock(range.startContainer)
    const { startContainer: node, startOffset } = range
    let line: number | undefined
    if (options.lines) {
      const before = doc.createRange()
      before.setStart(root, 0)
      before.setEnd(node, startOffset)
      line = before.toString().split("\n").length
    }
    const cell = cellOf(node)
    // A passage's context stays on its page, whichever pages are drawn beside it.
    const sheet = options.pages ? namedAround(node, "data-page") : undefined
    const page = sheet && Number(sheet.getAttribute("data-page"))
    const [from, to] = (sheet && blockSpan(sheet)) ?? [0, text.length]
    return {
      anchor: kit.anchorAt(text.slice(from, to), start - from, end - from),
      rect: box,
      editable: block !== undefined && plain(block).length <= options.limit,
      block: plain(block ?? blockOf(node)),
      slide: slideOf(node),
      ...(line || cell || page ? { place: { page, line, cell } } : {}),
    }
  }
  function readSelection() {
    const selection = win.getSelection()
    if (!selection || !selection.rangeCount || selection.isCollapsed)
      return undefined
    const range = selection.getRangeAt(0)
    if (!root.contains(range.commonAncestorContainer)) return undefined
    const start = offsetOf(range.startContainer, range.startOffset)
    let end = offsetOf(range.endContainer, range.endOffset)
    // One passage at a time: a selection ending in another block stops at its own.
    const span = blockSpan(blockOf(range.startContainer))
    if (span) end = Math.min(end, span[1])
    const widened = kit.widen(index().text, start, end)
    if (!widened) return undefined
    const [a, b] = widened
    if (a !== start || b !== end) {
      // The selection shows what gets quoted: the whole words.
      const whole = rangeOf(a, b)
      if (whole) {
        selection.removeAllRanges()
        selection.addRange(whole)
      }
    }
    return selectionAt(a, b)
  }
  function reportSelection() {
    if (editing) {
      rememberEditRange()
      postEditing()
      return
    }
    if (!review || dragging) {
      if (reported) post({ type: "aos/selection" })
      reported = false
      return
    }
    const selection = readSelection()
    if (selection) {
      reported = true
      post({ type: "aos/selection", ...selection })
    } else if (reported) {
      reported = false
      post({ type: "aos/selection" })
    }
  }
  /** The selection, else the focused block whole, else the first in view. */
  function intent(): SurfaceSelection | undefined {
    const selection = readSelection()
    if (selection) return selection
    const focused = doc.activeElement
    const block =
      focused && root.contains(focused) && focused !== root
        ? focused
        : visibleBlocks()[0]
    const span = block && blockSpan(block)
    return span ? selectionAt(span[0], span[1]) : undefined
  }

  // ---------- The keyboard ----------
  const visibleBlocks = () =>
    leafBlocks().filter((block) => block.getClientRects().length > 0)
  function focusBlock(block: Element | undefined) {
    if (!(block instanceof scope.HTMLElement)) return
    block.tabIndex = -1
    block.focus({ preventScroll: true })
    block.scrollIntoView({ block: "nearest" })
  }
  function wordStep(forward: boolean, extend: boolean) {
    const selection = win.getSelection()
    const focused = doc.activeElement
    const current = readSelection()
    const block =
      (current && selection?.rangeCount
        ? blockOf(selection.getRangeAt(0).startContainer)
        : undefined) ??
      (focused && root.contains(focused) && focused !== root
        ? focused
        : visibleBlocks()[0])
    const span = block && blockSpan(block)
    if (!span) return
    const { text } = index()
    const words = kit
      .wordSegs(text.slice(span[0], span[1]))
      .map(([a, b]) => [a + span[0], b + span[0]] as [number, number])
    if (!words.length) return
    let from: number
    let to: number
    if (current) {
      const at = findIn(text, current.anchor, { page: current.place?.page })!
      const first = words.findIndex(([, b]) => b > at[0])
      let last = 0
      words.forEach(([a], i) => {
        if (a < at[1]) last = i
      })
      if (extend) {
        from = Math.max(first, 0)
        to = Math.max(0, Math.min(words.length - 1, last + (forward ? 1 : -1)))
        if (to < from) [from, to] = [to, from]
      } else {
        from = to = forward
          ? Math.min(last + 1, words.length - 1)
          : Math.max(first - 1, 0)
      }
    } else from = to = forward ? 0 : words.length - 1
    const range = rangeOf(words[from]![0], words[to]![1])
    if (!range || !selection) return
    selection.removeAllRanges()
    selection.addRange(range)
  }
  function onKey(event: KeyboardEvent) {
    if (!review || event.isComposing) return
    if (editing) {
      if (
        event.target === editing.el ||
        editing.el.contains(event.target as Node)
      )
        editKey(event)
      return
    }
    // The region's own controls beside the surface keep their keys.
    if (keys && event.target !== keys && !root.contains(event.target as Node))
      return
    const mod = event.altKey || event.ctrlKey || event.metaKey
    const stop = () => {
      event.preventDefault()
      event.stopPropagation()
    }
    if (
      (event.key === "ArrowDown" || event.key === "ArrowUp") &&
      !mod &&
      !event.shiftKey
    ) {
      const blocks = visibleBlocks()
      const focused = doc.activeElement
      const selection = win.getSelection()
      // The passage that holds the focus, else the one the selection is in.
      const current =
        blocks.find((block) => block === focused || block.contains(focused)) ??
        (selection?.anchorNode &&
        !selection.isCollapsed &&
        root.contains(selection.anchorNode)
          ? blockOf(selection.anchorNode)
          : undefined)
      // With no passage chosen, the region scrolls.
      if (!current && focused === keys) return
      stop()
      const at = current ? blocks.indexOf(current) : -1
      const next =
        at < 0
          ? blocks[0]
          : blocks[
              Math.max(
                0,
                Math.min(
                  blocks.length - 1,
                  at + (event.key === "ArrowDown" ? 1 : -1)
                )
              )
            ]
      selection?.removeAllRanges()
      focusBlock(next)
      return
    }
    if ((event.key === "ArrowRight" || event.key === "ArrowLeft") && !mod) {
      // A deck's own arrows change slides; Shift with them selects words.
      if (reveal && !event.shiftKey) return
      stop()
      const focused = doc.activeElement
      const rtl =
        win.getComputedStyle(focused && focused !== doc.body ? focused : root)
          .direction === "rtl"
      wordStep(
        rtl ? event.key === "ArrowLeft" : event.key === "ArrowRight",
        event.shiftKey
      )
      return
    }
    if (event.key === "Enter" && !mod) {
      const selection = intent()
      if (!selection) return
      stop()
      post({ type: "aos/key", key: "comment", selection })
      return
    }
    if (event.code === "KeyE" && !mod && !event.shiftKey) {
      const selection = intent()
      if (!selection) return
      stop()
      post({ type: "aos/key", key: "edit", selection })
      return
    }
    if (event.key === "Escape") {
      const selection = win.getSelection()
      if (
        selection &&
        !selection.isCollapsed &&
        root.contains(selection.anchorNode)
      ) {
        stop()
        selection.removeAllRanges()
      } else post({ type: "aos/key", key: "escape" })
    }
  }

  // ---------- Editing one block in place ----------
  const offsetIn = (element: Node, node: Node, offset: number) => {
    const range = doc.createRange()
    range.setStart(element, 0)
    range.setEnd(node, offset)
    return range.toString().length
  }
  const selectIn = (element: Node, start: number, end: number) => {
    const walker = doc.createTreeWalker(element, 4)
    let at = 0
    let startNode: Node | undefined
    let startOffset = 0
    let endNode: Node | undefined
    let endOffset = 0
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const length = (node as Text).data.length
      if (!startNode && start <= at + length) {
        startNode = node
        startOffset = start - at
      }
      if (end <= at + length) {
        endNode = node
        endOffset = end - at
        break
      }
      at += length
    }
    const selection = win.getSelection()
    if (!selection) return
    const range = doc.createRange()
    if (startNode && endNode) {
      range.setStart(startNode, startOffset)
      range.setEnd(endNode, endOffset)
    } else {
      range.selectNodeContents(element)
      range.collapse(false)
    }
    selection.removeAllRanges()
    selection.addRange(range)
  }
  function rememberEditRange() {
    if (!editing) return
    const selection = win.getSelection()
    if (
      selection?.rangeCount &&
      editing.el.contains(selection.anchorNode) &&
      editing.el.contains(selection.focusNode)
    ) {
      const range = selection.getRangeAt(0)
      editing.range = [
        offsetIn(editing.el, range.startContainer, range.startOffset),
        offsetIn(editing.el, range.endContainer, range.endOffset),
      ]
    }
  }
  /** The words a format applies to: the selection widened to whole words, or the word at the caret. */
  function formatSpan(text: string, a: number, b: number) {
    if (a === b) {
      const word = kit.wordSegs(text).find(([x, y]) => x <= a && a <= y)
      return word
    }
    return kit.widen(text, a, b)
  }
  function formatsNow() {
    const formats = { b: false, i: false, c: false, href: false }
    if (!editing) return formats
    const runs = kit.readRuns(editing.el, options.formats)
    const span = formatSpan(kit.textOf(runs), ...editing.range)
    if (!span) return formats
    const chars = kit.charsOf(runs).slice(span[0], span[1])
    const words = chars.filter(({ ch }) => !/\s/u.test(ch))
    for (const key of ["b", "i", "c"] as const)
      formats[key] = words.length > 0 && words.every(({ m }) => m[key])
    formats.href = chars.some(({ m }) => m.href)
    return formats
  }
  function postEditing() {
    if (!editing) return
    const rect = toRect(editing.el.getBoundingClientRect())
    if (rect) post({ type: "aos/editing", rect, formats: formatsNow() })
  }
  function repaint(
    runs: ReturnType<ReviewKit["readRuns"]>,
    a: number,
    b: number
  ) {
    if (!editing) return
    editing.el.innerHTML = kit.runsHtml(runs)
    editing.el.focus({ preventScroll: true })
    selectIn(editing.el, a, b)
    editing.range = [a, b]
    postEditing()
  }
  function format(key: Format, href?: string) {
    if (!editing) return
    const runs = kit.readRuns(editing.el, options.formats)
    const [a, b] = editing.range
    const span = formatSpan(kit.textOf(runs), a, b)
    if (!span) return
    const chars = kit.charsOf(runs)
    if (key === "href") {
      const inLink = chars.slice(span[0], span[1]).find(({ m }) => m.href)
      if (inLink) {
        // In a link, Link takes the whole link away.
        const link = inLink.m.href
        for (const char of chars) if (char.m.href === link) delete char.m.href
      } else if (href && kit.isHttps(href)) {
        for (let i = span[0]; i < span[1]; i++) chars[i]!.m.href = href
      } else return
      repaint(kit.tidy(kit.runsOfChars(chars), options.formats), a, b)
      return
    }
    const on = !chars
      .slice(span[0], span[1])
      .filter(({ ch }) => !/\s/u.test(ch))
      .every(({ m }) => m[key])
    for (let i = span[0]; i < span[1]; i++) {
      if (on) chars[i]!.m[key] = 1
      else delete chars[i]!.m[key]
    }
    repaint(
      kit.tidy(kit.runsOfChars(chars), options.formats),
      a === b ? a : span[0],
      a === b ? b : span[1]
    )
  }
  function insertPlain(text: string) {
    doc.execCommand("insertText", false, kit.plainLine(text))
  }
  function editKey(event: KeyboardEvent) {
    const mod = event.ctrlKey || event.metaKey
    const key = event.key.toLowerCase()
    const stop = () => {
      event.preventDefault()
      event.stopPropagation()
    }
    if (event.key === "Escape") {
      stop()
      endEdit(false)
    } else if (event.key === "Enter") {
      stop()
      endEdit(true)
    } else if (mod && !event.altKey && (key === "b" || key === "i")) {
      stop()
      rememberEditRange()
      format(key)
    } else if (mod && !event.altKey && key === "k") {
      stop()
      rememberEditRange()
      if (formatsNow().href) format("href")
      else post({ type: "aos/key", key: "link" })
    } else if (mod && key === "u") stop()
    else if (event.key === "Tab" && !event.shiftKey) {
      stop()
      rememberEditRange()
      post({ type: "aos/key", key: "bar" })
    }
  }
  function startEdit(anchor: Anchor) {
    if (editing || !review) return
    const { text } = index()
    const at = kit.findAnchor(text, anchor)
    const range = at && rangeOf(at[0], at[1])
    const block = range ? editableBlock(range.startContainer) : undefined
    if (!range || !block) {
      post({ type: "aos/refused", reason: "block" })
      return
    }
    if (plain(block).length > options.limit) {
      post({ type: "aos/refused", reason: "long" })
      return
    }
    const start = offsetIn(block, range.startContainer, range.startOffset)
    const end = offsetIn(block, range.endContainer, range.endOffset)
    const listeners: [string, EventListener][] = [
      [
        "paste",
        (event) => {
          event.preventDefault()
          insertPlain(
            (event as ClipboardEvent).clipboardData?.getData("text/plain") ?? ""
          )
        },
      ],
      [
        "drop",
        (event) => {
          event.preventDefault()
          const text = (event as DragEvent).dataTransfer?.getData("text/plain")
          if (text) insertPlain(text)
        },
      ],
      [
        "beforeinput",
        (event) => {
          const type = (event as InputEvent).inputType
          // No block formats, and none but the bar's.
          if (type === "formatBold" || type === "formatItalic") {
            event.preventDefault()
            rememberEditRange()
            format(type === "formatBold" ? "b" : "i")
          } else if (
            /^format|^insert(Paragraph|LineBreak|OrderedList|UnorderedList|HorizontalRule)$/u.test(
              type
            )
          )
            event.preventDefault()
        },
      ],
      ["input", () => postEditing()],
    ]
    win.getSelection()?.removeAllRanges()
    reported = false
    editing = {
      el: block,
      before: block.innerHTML,
      range: [start, end],
      listeners,
    }
    ourselves(() => {
      block.setAttribute("contenteditable", "true")
    })
    for (const [name, listener] of listeners)
      block.addEventListener(name, listener)
    // The block shows its text and formats alone while it is edited.
    paint()
    block.focus({ preventScroll: true })
    selectIn(block, start, end)
    deckFits()
    postDeck()
    postEditing()
  }
  function endEdit(commit: boolean) {
    const ed = editing
    if (!ed) return
    editing = undefined
    for (const [name, listener] of ed.listeners)
      ed.el.removeEventListener(name, listener)
    const after = ed.el.innerHTML
    const laidId = laid.get(ed.el)?.id
    ourselves(() => {
      ed.el.removeAttribute("contenteditable")
      // The view lays the outcome back, cut down to the formats it keeps.
      ed.el.innerHTML = ed.before
    })
    // Of the blocks that read as this one did, which it is.
    const text = fileText(ed.el)
    const block = leafBlocks()
      .filter((other) => fileText(other) === text)
      .indexOf(ed.el)
    deckFits()
    postDeck()
    post({
      type: "aos/edited",
      commit,
      laid: laidId,
      before: ed.before,
      after,
      place: { block: Math.max(0, block), cell: cellOf(ed.el) },
    })
    focusBlock(ed.el)
    paint()
  }

  // ---------- The pointer ----------
  const hit = (x: number, y: number) => {
    for (const [id, range] of ranges)
      if (
        [...range.getClientRects()].some(
          (box) =>
            x >= box.left - 1 &&
            x <= box.right + 1 &&
            y >= box.top - 1 &&
            y <= box.bottom + 1
        )
      )
        return id
    return undefined
  }
  const onPointerDown = (event: PointerEvent) => {
    const selection = win.getSelection()
    selectedAtDown =
      !!selection &&
      !selection.isCollapsed &&
      root.contains(selection.anchorNode)
    // A press elsewhere ends the edit, but not one on its formatting bar.
    if (
      editing &&
      !editing.el.contains(event.target as Node) &&
      !(event.target as Element).closest?.("[data-review-bar]")
    )
      endEdit(true)
    if (review && event.button === 0 && root.contains(event.target as Node))
      dragging = true
  }
  const onPointerUp = () => {
    if (!dragging) return
    dragging = false
    win.requestAnimationFrame(reportSelection)
  }
  /**
   * On Review the page takes every click but three: the one that ends a
   * selection, a press on a highlighted passage, and one inside the block
   * being edited.
   */
  const onClick = (event: MouseEvent) => {
    if (!review || !root.contains(event.target as Node)) return
    // A click the page does not get follows no link either.
    const stopHere = () => {
      event.stopPropagation()
      if ((event.target as Element).closest?.("a[href]")) event.preventDefault()
    }
    if (editing) {
      if (editing.el.contains(event.target as Node)) stopHere()
      return
    }
    const selection = win.getSelection()
    if (selectedAtDown || (selection && !selection.isCollapsed)) {
      selectedAtDown = false
      stopHere()
      return
    }
    const id = hit(event.clientX, event.clientY)
    if (id === undefined) return
    event.stopPropagation()
    event.preventDefault()
    post({ type: "aos/press", id })
  }
  const onSelectionChange = () => win.requestAnimationFrame(reportSelection)

  // ---------- Wiring ----------
  if (options.css) {
    const style = doc.createElement("style")
    style.setAttribute("data-aos-layer", "")
    style.textContent = options.css
    doc.head.append(style)
  }
  const keyTarget: EventTarget = options.frame ? win : (keys ?? root)
  keyTarget.addEventListener("keydown", onKey as EventListener, true)
  doc.addEventListener("selectionchange", onSelectionChange)
  win.addEventListener("pointerdown", onPointerDown, true)
  win.addEventListener("pointerup", onPointerUp, true)
  win.addEventListener("pointercancel", onPointerUp, true)
  win.addEventListener("click", onClick, true)
  win.addEventListener("scroll", relayout, true)
  win.addEventListener("resize", relayout)
  const resize = new scope.ResizeObserver(relayout)
  resize.observe(root)
  observer.observe(root, {
    childList: true,
    characterData: true,
    subtree: true,
  })
  const detectDeck = () => {
    if (!options.frame || reveal) return
    reveal = findReveal()
    if (!reveal) return
    const changed = () => {
      postDeck()
      relayout()
      win.setTimeout(relayout, 900)
    }
    for (const name of [
      "slidechanged",
      "overviewshown",
      "overviewhidden",
      "resize",
    ])
      reveal.on(name, changed)
    deckFits()
    postDeck()
  }
  detectDeck()

  return {
    handle(command) {
      switch (command.type) {
        case "aos/review":
          if (review === command.on) return
          review = command.on
          if (!review) {
            if (editing) endEdit(true)
            if (reported) post({ type: "aos/selection" })
            reported = false
          }
          deckFits()
          paint()
          return
        case "aos/marks":
          marks = command.marks
          draft = command.draft
          draftPage = command.draftPage
          paint()
          return
        case "aos/edits":
          layEdits(command.edits)
          return
        case "aos/edit":
          startEdit(command.anchor)
          return
        case "aos/end-edit":
          endEdit(command.commit)
          return
        case "aos/format":
          format(command.format, command.href)
          if (editing) {
            editing.el.focus({ preventScroll: true })
            selectIn(editing.el, ...editing.range)
          }
          return
        case "aos/focus-edit":
          if (editing) {
            editing.el.focus({ preventScroll: true })
            selectIn(editing.el, ...editing.range)
          }
          return
        case "aos/reveal": {
          const range = ranges.get(command.id)
          if (!range) return
          const slide = slideOf(range.startContainer)
          if (reveal && slide !== undefined) reveal.slide(slide)
          const element = range.startContainer.parentElement
          element?.scrollIntoView({ block: "center" })
          relayout()
          return
        }
        case "aos/unselect":
          win.getSelection()?.removeAllRanges()
          reported = false
          return
        case "aos/overview":
          reveal?.toggleOverview(command.on)
          return
      }
    },
    destroy() {
      if (editing) endEdit(false)
      keyTarget.removeEventListener("keydown", onKey as EventListener, true)
      doc.removeEventListener("selectionchange", onSelectionChange)
      win.removeEventListener("pointerdown", onPointerDown, true)
      win.removeEventListener("pointerup", onPointerUp, true)
      win.removeEventListener("pointercancel", onPointerUp, true)
      win.removeEventListener("click", onClick, true)
      win.removeEventListener("scroll", relayout, true)
      win.removeEventListener("resize", relayout)
      resize.disconnect()
      observer.disconnect()
      if (frameRequest) win.cancelAnimationFrame(frameRequest)
      if (highlights) for (const name of NAMES) highlights.delete(name)
      ourselves(() => {
        for (const [element, { original }] of laid) {
          element.innerHTML = original
          element.removeAttribute("data-aos-edit")
        }
      })
      laid = new Map()
    },
  }
}
