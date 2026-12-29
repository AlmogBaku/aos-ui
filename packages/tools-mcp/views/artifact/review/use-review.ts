import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react"
import { z } from "zod"

import {
  COMMENT_LIMITS,
  newCommentItemSchema,
  type CommentItem,
  type CommentPlace,
  type NewCommentItem,
} from "../../../../../shared/presentation/comments"
import type { ViewLabels, ViewLocale } from "../../locale"
import type { ViewApp } from "../../view"
import {
  blockText,
  cellEditState,
  csvBlocks,
  editFormats,
  editsCells,
  htmlBlocks,
  htmlEditState,
  htmlFragment,
  layMarkdownEdit,
  markdownEdit,
  markdownEditState,
  markdownRuns,
  type FileBlock,
  type FileEdit,
  type ReviewKind,
} from "./edits"
import {
  EDIT_LIMIT,
  kit,
  type Anchor,
  type EditState,
  type Format,
} from "./kit"
import { buildMessage, type MessageItem } from "./message"
import { commentTools } from "./store"
import type {
  LaidEdit,
  MarkStatus,
  Rect,
  SurfaceCommand,
  SurfaceEvent,
  SurfaceMark,
  SurfacePlace,
  SurfaceSelection,
} from "./surface"

export type { ReviewKind } from "./edits"

/**
 * The part of a paged file its preview shows, the PDF pages whose text is
 * drawn or a workbook's sheet, and how the preview goes to another item's.
 */
export type Showing = {
  pages?: readonly number[] | undefined
  sheet?: string | undefined
  show: (place: CommentPlace) => void
}

/** Something that waits for the next send: a new comment, edit, or reply. */
export type Waiting = {
  key: string
  at: string
  item: NewCommentItem
  /** The send that carried it was refused. */
  notsent?: boolean | undefined
  slide?: number | undefined
}

const waitingSchema = z.object({
  key: z.string().min(1).max(64),
  at: z.string(),
  item: newCommentItemSchema,
  notsent: z.boolean().optional(),
  slide: z.number().int().optional(),
})

type StoredThread = Extract<CommentItem, { kind: "comment" | "edit" }>
type StoredReply = Extract<CommentItem, { kind: "reply" }>

/** A thread's state, as its card and highlight show it. */
export type ThreadStatus =
  | "sent"
  | "open"
  | "replied"
  | "resolved"
  | "applied"
  | "notapplied"
  | "changed"

/** A sent comment or edit, its replies, and its state. */
export type Thread = {
  id: string
  n: number
  item: StoredThread
  replies: StoredReply[]
  waitingReplies: Waiting[]
  status: ThreadStatus
  redrawn: boolean
}

/** A comment or edit not yet sent. */
export type Draft = Waiting & {
  n: number
  status: "waiting" | "notsent"
  /** The page's own script drew the edited block again. */
  redrawn: boolean
}

/** The one line that follows a send while the Agent has it. */
export type SendState = {
  ids: string[]
  state: "queued" | "working" | "ended"
  revision: string | undefined
  ran: boolean
}

export type Notice =
  | { kind: "removed"; edit: boolean; undo: () => void }
  | { kind: "restored"; count: number }
  | {
      kind: "toolong" | "drawn" | "refused" | "redrawn"
    }

export type ReviewBox =
  | {
      kind: "comment"
      anchor: Anchor
      rect: Rect
      slide?: number | undefined
      place?: CommentPlace | undefined
      key?: string
    }
  | { kind: "reply"; threadId: string }

export type Editing = {
  rect: Rect
  formats: Record<Format, boolean>
  link?: boolean
}

export type Deck = {
  slide: number
  total: number
  overview: boolean
  paused: boolean
}

/** How long items wait before they go on their own. */
export const AUTO_SEND_MS = 60_000

const CONTEXT = COMMENT_LIMITS.context

/** An anchor cut to what the store keeps: its quote at 300, its context at 64. */
function storedAnchor(anchor: Anchor): Anchor {
  let quote = anchor.quote
  if (quote.length > COMMENT_LIMITS.quote) {
    const cut = quote.slice(0, COMMENT_LIMITS.quote)
    const space = cut.lastIndexOf(" ")
    quote = space > COMMENT_LIMITS.quote / 2 ? cut.slice(0, space) : cut
  }
  return {
    quote,
    prefix: anchor.prefix.slice(-CONTEXT),
    suffix: (anchor.quote.slice(quote.length) + anchor.suffix).slice(
      0,
      CONTEXT
    ),
  }
}

/** The passage an edit's highlight finds: its new words, as they read. */
function editAnchor(kind: ReviewKind, item: FileEdit): Anchor {
  if (editsCells(kind))
    return { quote: item.new || item.old, prefix: "", suffix: "" }
  if (kind === "html" || kind === "docx") {
    const body = new DOMParser().parseFromString(item.new, "text/html").body
    return { quote: blockText(body) || item.old, prefix: "", suffix: "" }
  }
  const read = (text: string | undefined) =>
    text ? kit.textOf(markdownRuns(text)) : ""
  const quote = read(item.new).trim()
  return quote
    ? { quote, prefix: read(item.prefix), suffix: read(item.suffix) }
    : {
        quote: (read(item.prefix) + read(item.suffix)).trim(),
        prefix: "",
        suffix: "",
      }
}

const isThread = (item: CommentItem): item is StoredThread =>
  item.kind !== "reply"

let counter = 0
const newKey = () => `w${Date.now().toString(36)}${(counter++).toString(36)}`

/**
 * The comment and edit layer of one Artifact, the file whose id is `fileId`,
 * from what the page reports: whether the Agent is working, whether a send
 * meanwhile steers its turn, and each new version. It keeps what waits for the next send with the page, reads and
 * writes threads through the comment store's tools, and sends one message per
 * send. It runs only while the view is in the side panel or full screen.
 */
export function useReview({
  app,
  context,
  filename,
  fileId,
  kind,
  version,
  revision,
  active,
  labels,
  locale,
}: {
  app: ViewApp
  context: Record<string, unknown> | undefined
  filename: string
  fileId: string | undefined
  kind: ReviewKind | undefined
  /**
   * The file as this version reads: its text, or the bytes of a PDF, a
   * spreadsheet or a Word document, whose preview reports its blocks.
   */
  version: string | Blob | undefined
  revision: string | undefined
  active: boolean
  labels: ViewLabels["review"]
  locale: ViewLocale
}) {
  const agentRunning = context?.["aos/agentRunning"] === true
  const sendSteers = context?.["aos/sendSteers"] === true
  const ready =
    active &&
    kind !== undefined &&
    fileId !== undefined &&
    version !== undefined
  const formats = kind && editFormats(kind)

  const tools = useMemo(
    () => (fileId ? commentTools(app, fileId) : undefined),
    [app, fileId]
  )
  // The server keeps comments once it lists this file's threads; until then,
  // and on a server without the comment tools, there is no layer.
  const [offered, setOffered] = useState(false)
  const on = ready && offered
  const [unavailable, setUnavailable] = useState(false)

  const [stored, setStored] = useState<CommentItem[]>([])
  const [waiting, setWaiting] = useState<Waiting[]>([])
  const [restored, setRestored] = useState(false)
  const [sendState, setSend] = useState<SendState>()
  // A new version ends the send it answers.
  const send = sendState?.revision === revision ? sendState : undefined
  const [sending, setSending] = useState(false)
  const [notice, setNotice] = useState<Notice>()
  const [announcement, setAnnouncement] = useState("")
  const [selection, setSelection] = useState<SurfaceSelection>()
  const [box, setBox] = useState<ReviewBox>()
  const [openCard, setOpenCard] = useState<string>()
  const [editing, setEditing] = useState<Editing>()
  const [layout, setLayout] =
    useState<Extract<SurfaceEvent, { type: "aos/layout" }>>()
  const [deck, setDeck] = useState<Deck>()
  const [showResolved, setShowResolved] = useState(false)
  const [redrawnIn, setRedrawn] = useState<{
    revision: string | undefined
    ids: ReadonlySet<string>
  }>({ revision, ids: new Set() })
  // The page draws each new version afresh.
  const redrawn = useMemo(
    () => (redrawnIn.revision === revision ? redrawnIn.ids : new Set<string>()),
    [redrawnIn, revision]
  )
  const [reported, setBlocks] = useState<{
    version: string | Blob | undefined
    blocks: FileBlock[]
  }>()
  /** Records the blocks the preview drew of `forVersion`. */
  const recordBlocks = useCallback(
    (forVersion: string | Blob, next: FileBlock[]) =>
      setBlocks({ version: forVersion, blocks: next }),
    []
  )
  const [showing, setShowing] = useState<Showing>()
  /** Whether an item's place is on a page or the sheet the preview shows. */
  const onScreen = useCallback(
    (place: CommentPlace | undefined) =>
      (place?.page === undefined ||
        showing?.pages?.includes(place.page) === true) &&
      (place?.sheet === undefined || place.sheet === showing?.sheet),
    [showing]
  )

  const say = (text: string) => {
    setAnnouncement("")
    requestAnimationFrame(() => setAnnouncement(text))
  }

  // The blocks of this version: an HTML file's as its source parses, since
  // scripts may draw others, and a CSV file's cells; any other's as its
  // preview reports them.
  const blocks = useMemo(
    () =>
      typeof version === "string" && kind === "html"
        ? htmlBlocks(version)
        : typeof version === "string" && kind === "csv"
          ? csvBlocks(version)
          : reported?.version === version
            ? reported?.blocks
            : undefined,
    [kind, version, reported]
  )
  const editState = useCallback(
    (item: FileEdit): EditState | undefined =>
      blocks === undefined
        ? undefined
        : kind === "markdown"
          ? markdownEditState(blocks, item)
          : editsCells(kind)
            ? cellEditState(blocks, item)
            : htmlEditState(blocks, item),
    [blocks, kind]
  )

  // Threads, from the store: on opening, at each new version, when the file
  // changes, and as each turn starts and ends.
  useEffect(() => {
    if (!ready || !tools) return
    let live = true
    tools.list().then(
      (items) => {
        if (!live) return
        setStored(items)
        setOffered(true)
        setUnavailable(false)
      },
      () => live && setUnavailable(true)
    )
    return () => {
      live = false
    }
  }, [ready, revision, tools, agentRunning])

  // What waited when the view last closed comes back from the page.
  useEffect(() => {
    if (!on || restored) return
    let live = true
    app
      .waiting({})
      .then(({ items }) => {
        if (!live) return
        const kept = items.flatMap((item) => {
          const parsed = waitingSchema.safeParse(item)
          return parsed.success ? [parsed.data as Waiting] : []
        })
        setWaiting((now) => [...kept, ...now])
        if (kept.length) {
          setNotice({ kind: "restored", count: kept.length })
          say(labels.restored(kept.length))
        }
      })
      .catch(() => undefined)
      .finally(() => live && setRestored(true))
    return () => {
      live = false
    }
  }, [app, labels, on, restored])
  useEffect(() => {
    if (!restored) return
    void app.waiting({ items: waiting }).catch(() => undefined)
  }, [app, restored, waiting])

  // The send's line follows the Agent's turns: a queued send starts when
  // the turn before it ends, and a working one ends with its own turn.
  const [wasRunning, setWasRunning] = useState(agentRunning)
  if (wasRunning !== agentRunning) {
    setWasRunning(agentRunning)
    setSend((now) => {
      if (!now) return now
      if (agentRunning) return now.ran ? now : { ...now, ran: true }
      if (now.state === "queued")
        return { ...now, state: "working", ran: false }
      if (now.state === "working" && now.ran) return { ...now, state: "ended" }
      return now
    })
  }

  // Keyed by the ids alone: each layout report is a new object, and edits
  // sent again on each would be laid, painted and reported again, each frame.
  const missingIds = (layout?.missing ?? []).join("\n")
  const missing = useMemo(
    () => new Set(missingIds ? missingIds.split("\n") : []),
    [missingIds]
  )
  const inFlight = useMemo(
    () => new Set(send && send.state !== "ended" ? send.ids : []),
    [send]
  )

  const threads = useMemo<Thread[]>(() => {
    const replies = stored.filter(
      (item): item is StoredReply => item.kind === "reply"
    )
    return stored.filter(isThread).map((item, index) => {
      const own = replies.filter((reply) => reply.parentId === item.id)
      const state = item.kind === "edit" ? editState(item) : undefined
      const status: ThreadStatus = item.resolved
        ? "resolved"
        : inFlight.has(item.id) || own.some((reply) => inFlight.has(reply.id))
          ? "sent"
          : item.kind === "edit"
            ? state === "applied"
              ? "applied"
              : state === "gone"
                ? "changed"
                : state === "notapplied"
                  ? "notapplied"
                  : "open"
            : missing.has(item.id)
              ? "changed"
              : own.at(-1)?.author.kind === "agent"
                ? "replied"
                : "open"
      return {
        id: item.id,
        n: index + 1,
        item,
        replies: own,
        waitingReplies: waiting.filter(
          (entry) =>
            entry.item.kind === "reply" && entry.item.parentId === item.id
        ),
        status,
        redrawn: redrawn.has(item.id),
      }
    })
  }, [stored, waiting, inFlight, missing, editState, redrawn])

  const drafts = useMemo<Draft[]>(() => {
    let n = threads.length
    return waiting
      .filter((entry) => entry.item.kind !== "reply")
      .map((entry) => ({
        ...entry,
        n: ++n,
        status: entry.notsent ? "notsent" : "waiting",
        redrawn: redrawn.has(entry.key),
      }))
  }, [threads.length, waiting, redrawn])

  /** Edits the new version left out: the next send carries them again. */
  const resend = useMemo(
    () =>
      threads.filter(
        (thread) =>
          thread.item.kind === "edit" && thread.status === "notapplied"
      ),
    [threads]
  )

  // What the surface draws: the items on the pages or sheet on screen. A
  // comment whose passage is gone stays, so the surface goes on finding none.
  const marks = useMemo<SurfaceMark[]>(() => {
    if (!kind) return []
    const mark = (
      id: string,
      status: MarkStatus,
      item: Exclude<NewCommentItem, { kind: "reply" }>
    ): SurfaceMark[] =>
      onScreen(item.place)
        ? [
            {
              id,
              status,
              kind: item.kind,
              page: item.place?.page,
              cell: item.place?.cell,
              anchor:
                item.kind === "edit"
                  ? editAnchor(kind, item)
                  : {
                      quote: item.quote,
                      prefix: item.prefix ?? "",
                      suffix: item.suffix ?? "",
                    },
            },
          ]
        : []
    return [
      ...threads.flatMap((thread) =>
        thread.status === "resolved" ||
        (thread.status === "changed" && thread.item.kind === "edit")
          ? []
          : mark(
              thread.id,
              thread.status === "changed" ? "open" : thread.status,
              thread.item
            )
      ),
      ...drafts.flatMap((draft) =>
        draft.item.kind === "reply"
          ? []
          : mark(draft.key, draft.status, draft.item)
      ),
    ]
  }, [kind, threads, drafts, onScreen])

  const edits = useMemo<LaidEdit[]>(() => {
    if (!kind) return []
    const lay = (id: string, item: FileEdit): LaidEdit[] => {
      if (!onScreen(item.place)) return []
      const at = item.place?.block
      if (editsCells(kind))
        return [
          {
            id,
            block: item.old,
            html: kit.escapeHtml(item.new),
            cell: item.place?.cell,
          },
        ]
      if (kind !== "markdown")
        return [{ id, block: item.old, html: htmlFragment(item.new), at }]
      const laid = blocks && layMarkdownEdit(blocks, item)
      return laid ? [{ id, ...laid, at }] : []
    }
    return [
      ...threads.flatMap((thread) =>
        thread.item.kind === "edit" &&
        (thread.status === "sent" || thread.status === "notapplied")
          ? lay(thread.id, thread.item)
          : []
      ),
      ...drafts.flatMap((draft) =>
        draft.item.kind === "edit" ? lay(draft.key, draft.item) : []
      ),
    ]
  }, [kind, blocks, threads, drafts, onScreen])

  // The surface: commands to it, and what it reports.
  const surface = useRef<((command: SurfaceCommand) => void) | undefined>(
    undefined
  )
  const [attached, setAttached] = useState(0)
  const command = (next: SurfaceCommand) => surface.current?.(next)
  const [reviewing, setReviewing] = useState(false)
  useEffect(() => {
    command({ type: "aos/edits", edits })
  }, [edits, attached])
  const draftAnchor = box?.kind === "comment" ? box.anchor : undefined
  const draftPage = box?.kind === "comment" ? box.place?.page : undefined
  useEffect(() => {
    command({ type: "aos/marks", marks, draft: draftAnchor, draftPage })
  }, [marks, draftAnchor, draftPage, attached])
  useEffect(() => {
    command({ type: "aos/review", on: on && reviewing })
  }, [on, reviewing, attached])

  const editOpen = useRef(false)
  const sendOnEditEnd = useRef(false)
  const editable = (picked: SurfaceSelection) =>
    picked.editable &&
    (kind !== "html" ||
      (blocks ?? []).some(({ text }) => text === picked.block))
  /** What the page reports selected, which takes an edit only where its file does. */
  const own = (picked: SurfaceSelection): SurfaceSelection => ({
    ...picked,
    editable: picked.editable && formats !== undefined,
  })
  /** An item's place: where the surface found it, on the sheet on screen. */
  const placeAt = (at: SurfacePlace | undefined): CommentPlace | undefined => {
    const place = Object.fromEntries(
      Object.entries({
        page: at?.page,
        sheet: at?.cell ? showing?.sheet : undefined,
        line: at?.line,
        cell: at?.cell,
        block: at?.cell ? undefined : at?.block || undefined,
      }).filter(([, value]) => value !== undefined)
    )
    return Object.keys(place).length ? place : undefined
  }

  const openBox = (picked: SurfaceSelection) => {
    setBox({
      kind: "comment",
      anchor: storedAnchor(picked.anchor),
      rect: picked.rect,
      slide: picked.slide,
      place: placeAt(picked.place),
    })
    setSelection(undefined)
    command({ type: "aos/unselect" })
  }
  const startEdit = (picked: SurfaceSelection) => {
    if (!own(picked).editable) return
    if (!editable(picked)) {
      setNotice({ kind: "drawn" })
      return
    }
    if (picked.block.length > EDIT_LIMIT) {
      setNotice({ kind: "toolong" })
      return
    }
    setSelection(undefined)
    setBox(undefined)
    editOpen.current = true
    command({ type: "aos/edit", anchor: picked.anchor })
  }

  /** The block an edit opened on, as the file has it. */
  const finishEdit = (event: Extract<SurfaceEvent, { type: "aos/edited" }>) => {
    setEditing(undefined)
    // Only an edit the view opened ends in one; the page cannot report one.
    if (!editOpen.current) return
    editOpen.current = false
    if (!event.commit || !kind || !formats) return
    const parse = (html: string) =>
      new DOMParser().parseFromString(html, "text/html").body
    const beforeRuns = kit.readRuns(parse(event.before), formats)
    const afterRuns = kit.readRuns(parse(event.after), formats)
    const afterText = kit.textOf(afterRuns)
    if (
      afterText.length > EDIT_LIMIT ||
      kit.textOf(beforeRuns).length > EDIT_LIMIT
    ) {
      setNotice({ kind: "toolong" })
      return
    }
    // The frame may name only an edit the view laid, never another item.
    const laidEdit = edits.find((entry) => entry.id === event.laid)
    const draft = laidEdit && drafts.find((entry) => entry.key === laidEdit.id)
    const thread = laidEdit && threads.find((entry) => entry.id === laidEdit.id)
    // A laid edit keeps its own place; a new one is where the surface found it.
    const laidItem = draft?.item ?? thread?.item
    const place = laidEdit
      ? laidItem?.kind === "edit"
        ? laidItem.place
        : undefined
      : placeAt(event.place)
    const placed = place ? { place } : {}
    let item: NewCommentItem | undefined
    if (kind === "markdown") {
      const original = laidEdit
        ? blocks?.find(({ text }) => text === laidEdit.block)?.ser
        : kit.runsMarkdown(beforeRuns)
      if (original === undefined) return
      const change = markdownEdit(original, kit.runsMarkdown(afterRuns))
      item = change && { kind: "edit", ...change, ...placed }
    } else {
      const old = laidEdit?.block ?? kit.textOf(beforeRuns)
      // A cell's value is its text alone; a block's keeps its formats.
      const value = editsCells(kind) ? afterText : kit.runsHtml(afterRuns)
      const same = laidEdit
        ? afterText === old && !afterRuns.some(([, marks]) => marks)
        : kit.enc(afterRuns) === kit.enc(beforeRuns)
      item = same ? undefined : { kind: "edit", old, new: value, ...placed }
    }
    if (
      item?.kind === "edit" &&
      (item.old.length > COMMENT_LIMITS.edit ||
        item.new.length > COMMENT_LIMITS.edit)
    ) {
      setNotice({ kind: "toolong" })
      return
    }
    if (draft) {
      setWaiting((now) =>
        item
          ? now.map((entry) =>
              entry.key === draft.key
                ? { ...entry, item: item!, notsent: false }
                : entry
            )
          : now.filter((entry) => entry.key !== draft.key)
      )
      say(item ? labels.a.editSaved(draft.n) : labels.editRemoved)
      return
    }
    if (
      !item ||
      (thread &&
        thread.item.kind === "edit" &&
        item.kind === "edit" &&
        item.new === thread.item.new)
    )
      return
    const added: Waiting = {
      key: newKey(),
      at: new Date().toISOString(),
      item,
      slide: deck?.slide,
    }
    setWaiting((now) => [...now, added])
    say(labels.a.editAdded(threads.length + drafts.length + 1))
  }

  const receive = (event: SurfaceEvent) => {
    switch (event.type) {
      case "aos/ready":
        // A new page holds no open edit.
        editOpen.current = false
        setEditing(undefined)
        setAttached((n) => n + 1)
        return
      case "aos/selection":
        setSelection(
          event.anchor && event.rect
            ? own(event as SurfaceSelection)
            : undefined
        )
        return
      case "aos/layout":
        setLayout(event)
        return
      case "aos/press":
        setOpenCard(event.id)
        return
      case "aos/key":
        if (event.key === "comment" && event.selection) openBox(event.selection)
        else if (event.key === "edit" && event.selection)
          startEdit(own(event.selection))
        else if (event.key === "escape") {
          setBox(undefined)
          setOpenCard(undefined)
          setSelection(undefined)
        } else if (event.key === "link")
          setEditing((now) => now && { ...now, link: true })
        else if (event.key === "bar")
          document
            .querySelector<HTMLElement>("[data-review-bar] button")
            ?.focus()
        return
      case "aos/editing":
        if (!editOpen.current) return
        setEditing((now) => ({
          rect: event.rect,
          formats: event.formats,
          link: now?.link,
        }))
        return
      case "aos/edited":
        finishEdit(event)
        return
      case "aos/refused":
        editOpen.current = false
        if (event.reason === "long") setNotice({ kind: "toolong" })
        return
      case "aos/redrawn":
        setRedrawn((now) => ({
          revision,
          ids: new Set([
            ...(now.revision === revision ? now.ids : []),
            event.id,
          ]),
        }))
        setNotice({ kind: "redrawn" })
        say(labels.a.redrawn)
        return
      case "aos/deck":
        setDeck(event)
        return
      case "aos/blocks":
        setBlocks({ version, blocks: event.blocks })
        return
    }
  }

  // An item on another page or sheet is shown once its page or sheet is.
  const revealing = useRef<string>(undefined)
  const reveal = (id: string) => {
    setOpenCard(id)
    const item =
      threads.find((thread) => thread.id === id)?.item ??
      drafts.find((draft) => draft.key === id)?.item
    const place = item?.kind === "reply" ? undefined : item?.place
    revealing.current = undefined
    if (place && !onScreen(place)) {
      revealing.current = id
      showing?.show(place)
    } else if (place?.page && !layout?.marks.some((mark) => mark.id === id))
      // Its passage is gone from its page, so the page alone is shown.
      showing?.show(place)
    else command({ type: "aos/reveal", id })
  }
  useEffect(() => {
    const id = revealing.current
    if (!id || !layout?.marks.some((mark) => mark.id === id)) return
    revealing.current = undefined
    command({ type: "aos/reveal", id })
  }, [layout])

  const attach = (send: (next: SurfaceCommand) => void) => {
    surface.current = send
    setAttached((n) => n + 1)
    return () => {
      if (surface.current === send) surface.current = undefined
    }
  }

  const addComment = (text: string) => {
    if (box?.kind !== "comment") return
    const clean = text.trim().slice(0, COMMENT_LIMITS.text)
    if (!clean) return
    if (box.key) {
      setWaiting((now) =>
        now.map((entry) =>
          entry.key === box.key && entry.item.kind === "comment"
            ? { ...entry, item: { ...entry.item, text: clean }, notsent: false }
            : entry
        )
      )
    } else {
      const { quote, prefix, suffix } = box.anchor
      setWaiting((now) => [
        ...now,
        {
          key: newKey(),
          at: new Date().toISOString(),
          item: {
            kind: "comment",
            quote,
            ...(prefix ? { prefix } : {}),
            ...(suffix ? { suffix } : {}),
            ...(box.place ? { place: box.place } : {}),
            text: clean,
          },
          slide: box.slide,
        },
      ])
      say(labels.a.added(threads.length + drafts.length + 1))
    }
    setBox(undefined)
  }
  const addReply = (threadId: string, text: string) => {
    const clean = text.trim().slice(0, COMMENT_LIMITS.text)
    if (!clean) return
    setWaiting((now) => [
      ...now,
      {
        key: newKey(),
        at: new Date().toISOString(),
        item: { kind: "reply", parentId: threadId, text: clean },
      },
    ])
    setBox(undefined)
  }
  const removeWaiting = (key: string) => {
    const index = waiting.findIndex((entry) => entry.key === key)
    const entry = waiting[index]
    if (!entry) return
    setWaiting((now) => now.filter((other) => other.key !== key))
    setOpenCard(undefined)
    setNotice({
      kind: "removed",
      edit: entry.item.kind === "edit",
      undo: () => {
        setWaiting((now) => [
          ...now.slice(0, index),
          entry,
          ...now.slice(index),
        ])
        setNotice(undefined)
      },
    })
  }
  const resolve = async (id: string) => {
    if (!tools) return
    try {
      const saved = await tools.save([{ op: "resolve", id }])
      setStored((now) =>
        now.map((item) => saved.find((next) => next.id === item.id) ?? item)
      )
      setOpenCard(undefined)
    } catch {
      setUnavailable(true)
    }
  }

  const messageItem = (item: CommentItem): MessageItem => {
    if (item.kind === "comment")
      return {
        kind: "comment",
        id: item.id,
        quote: item.quote,
        text: item.text,
        place: item.place,
      }
    if (item.kind === "edit")
      return {
        kind: "edit",
        id: item.id,
        old: item.old,
        new: item.new,
        prefix: item.prefix,
        suffix: item.suffix,
        place: item.place,
      }
    const parent = stored.find((other) => other.id === item.parentId)
    return {
      kind: "reply",
      id: item.parentId,
      on:
        parent?.kind === "comment"
          ? parent.quote
          : parent?.kind === "edit"
            ? parent.old || parent.new
            : "",
      text: item.text,
    }
  }

  const sendNow = async () => {
    if (sending || unavailable || !tools) return
    // An open edit ends first, keeping its change, and goes with the rest.
    if (editOpen.current) {
      sendOnEditEnd.current = true
      command({ type: "aos/end-edit", commit: true })
      return
    }
    if (!waiting.length && !resend.length) return
    setSending(true)
    const taken = waiting
    const keys = new Set(taken.map((entry) => entry.key))
    const refuse = () => {
      setWaiting((now) =>
        now.map((entry) =>
          keys.has(entry.key) ? { ...entry, notsent: true } : entry
        )
      )
      setNotice({ kind: "refused" })
      say(labels.a.refused)
    }
    try {
      let saved: CommentItem[] = []
      try {
        saved = taken.length
          ? await tools.save(
              taken.map((entry) => ({ op: "add" as const, item: entry.item }))
            )
          : []
      } catch {
        refuse()
        return
      }
      const items = [...saved, ...resend.map((thread) => thread.item)]
      const text = buildMessage({
        file: filename,
        items: items.map(messageItem),
      })
      const result = await app
        .sendMessage({ role: "user", content: [{ type: "text", text }] })
        .catch(() => ({ isError: true }))
      if (result.isError) {
        await tools.remove(saved.map(({ id }) => id))
        refuse()
        return
      }
      setWaiting((now) => now.filter((entry) => !keys.has(entry.key)))
      setStored((now) => [...now, ...saved])
      setNotice(undefined)
      // A send that steers joins the running turn and ends with it; any other
      // waits behind it for a turn of its own.
      const queued = agentRunning && !sendSteers
      setSend({
        ids: items.map(({ id }) => id),
        state: queued ? "queued" : "working",
        revision,
        ran: agentRunning && sendSteers,
      })
      const comments = items.filter((item) => item.kind !== "edit").length
      const changes = items.length - comments
      say(
        queued
          ? labels.a.queued(comments, changes)
          : labels.a.sent(comments, changes)
      )
    } finally {
      setSending(false)
    }
  }

  // Waiting items go on their own a minute after the last change, unless
  // the person is busy with the layer or cancelled it.
  const fresh = waiting.filter((entry) => !entry.notsent).length
  // Cancelling holds until what waits changes.
  const [cancelledAt, setCancelledAt] = useState<number>()
  const busy =
    box !== undefined || selection !== undefined || editing !== undefined
  const autoMode: "none" | "running" | "paused" | "cancelled" =
    !on || !fresh || unavailable
      ? "none"
      : cancelledAt === waiting.length
        ? "cancelled"
        : busy || !reviewing
          ? "paused"
          : "running"
  const [remaining, setRemaining] = useState(AUTO_SEND_MS)
  const sendLatest = useRef(sendNow)
  useEffect(() => {
    sendLatest.current = sendNow
  })
  useEffect(() => {
    if (!sendOnEditEnd.current || editOpen.current) return
    sendOnEditEnd.current = false
    void sendLatest.current()
  }, [editing])
  // Each change to what waits, and each return from a pause, starts the
  // minute again.
  useEffect(() => {
    if (autoMode !== "running") return
    const started = Date.now()
    let announced = false
    const tick = () => {
      const left = Math.max(0, AUTO_SEND_MS - (Date.now() - started))
      setRemaining(left)
      if (left <= 10_000 && !announced) {
        announced = true
        say(labels.a.soon)
      }
      if (left === 0) {
        clearInterval(timer)
        void sendLatest.current()
      }
    }
    const timer = setInterval(tick, 1_000)
    const first = setTimeout(tick, 0)
    return () => {
      clearInterval(timer)
      clearTimeout(first)
    }
  }, [autoMode, waiting.length, labels])

  return {
    on,
    /** Whether the file on screen takes a selection now. */
    reviewing,
    locale,
    labels,
    kind,
    unavailable,
    threads,
    drafts,
    resend,
    waiting,
    send,
    dismissSend: () => setSend(undefined),
    sending,
    notice,
    dismissNotice: () => setNotice(undefined),
    announcement,
    selection,
    box,
    setBox,
    openCard,
    setOpenCard,
    editing,
    setEditing,
    layout,
    deck,
    showResolved,
    setShowResolved,
    auto: {
      mode: autoMode,
      remaining,
      cancel: () => setCancelledAt(waiting.length),
    },
    attach,
    receive,
    command,
    setReviewing,
    setBlocks: recordBlocks,
    setShowing,
    reveal,
    openBox,
    startEdit,
    editDraft: (key: string) => {
      const draft = drafts.find((entry) => entry.key === key)
      if (draft?.item.kind !== "comment") return
      const rect = layout?.marks.find((mark) => mark.id === key)?.rect
      setBox({
        kind: "comment",
        key,
        anchor: {
          quote: draft.item.quote,
          prefix: draft.item.prefix ?? "",
          suffix: draft.item.suffix ?? "",
        },
        rect: rect ?? { x: 0, y: 0, w: 0, h: 0 },
        slide: draft.slide,
      })
      setOpenCard(undefined)
    },
    addComment,
    addReply,
    removeWaiting,
    resolve,
    sendNow,
  }
}

export type Review = ReturnType<typeof useReview>

const ReviewContext = createContext<Review | undefined>(undefined)

export const ReviewProvider = ReviewContext.Provider

/** The layer of the Artifact a preview shows, when it has one. */
export const useReviewContext = () => useContext(ReviewContext)
