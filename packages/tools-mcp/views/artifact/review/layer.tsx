import { Menu } from "@base-ui/react/menu"
import {
  Bold,
  Check,
  ChevronDown,
  CircleAlert,
  Clock,
  Code as CodeIcon,
  Italic,
  LayoutGrid,
  Link,
  MessageSquarePlus,
  MessageSquareReply,
  MessagesSquare,
  Pencil,
  Send,
  Trash2,
  X,
} from "lucide-react"
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react"

import type { CommentItem } from "../../../../../shared/presentation/comments"
import { INTL_LOCALE } from "../../locale"
import { IconButton } from "../../ui/icon-button"
import { cn } from "../../ui/cn"
import { editFormats } from "./edits"
import { kit } from "./kit"
import type { Rect } from "./surface"
import type { Draft, Review, Thread } from "./use-review"

const BUTTON =
  "inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-xs font-medium outline-none transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-default disabled:opacity-50 motion-reduce:transition-none *:[svg]:size-3.5 [@media(pointer:coarse)]:h-11"
const PRIMARY = `${BUTTON} bg-primary text-background hover:opacity-90`
const GHOST = `${BUTTON} text-muted-foreground hover:bg-muted hover:text-foreground`
const OUTLINE = `${BUTTON} ring-1 ring-border hover:bg-muted`
const SURFACE =
  "pointer-events-auto rounded-lg bg-card p-3 text-sm text-card-foreground shadow-lg ring-1 ring-border"

/** Each state's tone, on its chip. */
const TONE: Record<string, string> = {
  draft: "bg-primary/15 text-foreground ring-primary/50",
  waiting: "bg-primary/15 text-foreground ring-primary/50",
  notsent: "bg-destructive/15 text-destructive ring-destructive/50",
  notapplied: "bg-destructive/15 text-destructive ring-destructive/50",
  sent: "bg-muted text-muted-foreground ring-border",
  open: "bg-muted text-muted-foreground ring-border",
  replied: "bg-primary/10 text-foreground ring-primary/30",
  resolved: "bg-muted text-muted-foreground ring-border",
  applied: "bg-success/15 text-success ring-success/40",
  changed: "bg-warning/15 text-foreground ring-warning/50",
}

/** A marker's tone: its border and icon carry the state, with the icon saying it apart from color. */
const MARKER_TONE: Record<string, string> = {
  waiting: "border-primary/60 *:[svg]:text-primary",
  notsent: "border-destructive/60 *:[svg]:text-destructive",
  notapplied: "border-destructive/60 *:[svg]:text-destructive",
  applied: "border-success/60 *:[svg]:text-success",
  replied: "border-primary/40 *:[svg]:text-primary",
}

/** A marker's icon: what waits tells an edit from a comment; every other state is the same for both. */
function markerIcon(kind: "comment" | "edit", status: string) {
  if (status === "waiting") return kind === "edit" ? Pencil : Clock
  if (status === "notsent" || status === "notapplied") return CircleAlert
  if (status === "applied") return Check
  if (status === "replied") return MessageSquareReply
  return Send
}

function Chip({ tone, children }: { tone: string; children: ReactNode }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs ring-1",
        TONE[tone]
      )}
    >
      {children}
    </span>
  )
}

/** A passage the layer quotes, in the direction it reads. */
function Quote({ children }: { children: ReactNode }) {
  return (
    <p className="m-0 line-clamp-3 border-s-2 border-border ps-2 text-xs text-muted-foreground">
      <bdi dir="auto">“{children}”</bdi>
    </p>
  )
}

/** An edit as its old and new words. */
function Diff({
  review,
  item,
}: {
  review: Review
  item: {
    old: string
    new: string
    prefix?: string | undefined
    suffix?: string | undefined
  }
}) {
  const text = (value: string) =>
    review.kind === "html" || review.kind === "docx"
      ? (new DOMParser().parseFromString(value, "text/html").body.textContent ??
        "")
      : value
  return (
    <p className="m-0 text-xs leading-5">
      <bdi dir="auto">
        {item.prefix ? `…${item.prefix}` : ""}
        <del className="text-destructive">{text(item.old)}</del>
        <ins className="text-success no-underline">{text(item.new)}</ins>
        {item.suffix ? `${item.suffix}…` : ""}
      </bdi>
    </p>
  )
}

const when = (review: Review, at: string) =>
  new Intl.DateTimeFormat(INTL_LOCALE[review.locale], {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(at))

/** One entry of a thread: when it was written, by the Agent if it was, and what it says. */
function Entry({ review, item }: { review: Review; item: CommentItem }) {
  return (
    <li className="flex flex-col gap-0.5">
      <p className="m-0 flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
        {item.author.kind === "agent" ? (
          <span className="font-medium text-foreground">
            {review.labels.agent}
          </span>
        ) : null}
        <time dateTime={item.createdAt}>{when(review, item.createdAt)}</time>
      </p>
      {"text" in item ? (
        <p className="m-0 whitespace-pre-wrap" dir="auto">
          {item.text}
        </p>
      ) : null}
    </li>
  )
}

/** A text box for a comment or a reply, with what it is for. */
function Composer({
  review,
  placeholder,
  initial = "",
  submit,
  onSubmit,
  onCancel,
  hints,
}: {
  review: Review
  placeholder: string
  initial?: string
  submit: string
  onSubmit: (text: string) => void
  onCancel: () => void
  hints: string[]
}) {
  const [text, setText] = useState(initial)
  return (
    // No form: the view's frame may not submit one.
    <div className="flex flex-col gap-2">
      <textarea
        // The box opens for the person to write in.
        autoFocus
        rows={3}
        dir="auto"
        maxLength={2000}
        aria-label={placeholder}
        placeholder={placeholder}
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault()
            event.stopPropagation()
            onCancel()
          } else if (
            event.key === "Enter" &&
            (event.metaKey || event.ctrlKey)
          ) {
            event.preventDefault()
            onSubmit(text)
          }
        }}
        className="w-full resize-y rounded-md bg-background p-2 text-sm ring-1 ring-input outline-none focus-visible:ring-2 focus-visible:ring-ring"
      />
      {hints.map((hint) => (
        <p key={hint} className="m-0 text-xs text-muted-foreground">
          {hint}
        </p>
      ))}
      <div className="flex justify-end gap-1">
        <button type="button" className={GHOST} onClick={onCancel}>
          {review.labels.cancel}
        </button>
        <button
          type="button"
          className={PRIMARY}
          disabled={!text.trim()}
          onClick={() => onSubmit(text)}
        >
          {submit}
        </button>
      </div>
    </div>
  )
}

const boxHints = (review: Review) => [
  review.labels.boxHint,
  review.labels.everyone,
]

/** A thread's card: its passage, its entries, and what can be done with it. */
function ThreadCard({ review, thread }: { review: Review; thread: Thread }) {
  const labels = review.labels
  const { item, status } = thread
  const replying =
    review.box?.kind === "reply" && review.box.threadId === thread.id
  const label = (item.kind === "edit" ? labels.editCard : labels.card)(
    thread.n,
    labels.status[status]
  )
  const detail =
    status === "changed"
      ? item.kind === "edit"
        ? labels.detail.editChanged
        : labels.detail.changed
      : status === "notapplied" || status === "applied"
        ? labels.detail[status]
        : status === "sent" && review.send
          ? labels.groupDetail[review.send.state]
          : undefined
  return (
    <article aria-label={label} className="flex flex-col gap-2">
      <header className="flex flex-wrap items-center gap-1.5">
        <span className="text-xs font-semibold tabular-nums">{thread.n}</span>
        {item.kind === "edit" ? (
          <span className="text-xs text-muted-foreground">{labels.edit}</span>
        ) : null}
        <Chip tone={status}>{labels.status[status]}</Chip>
        {thread.redrawn ? <Chip tone="changed">{labels.redrawn}</Chip> : null}
        <span className="ms-auto flex">
          {status !== "resolved" ? (
            <IconButton
              label={labels.resolve}
              onClick={() => void review.resolve(thread.id)}
            >
              <Check />
            </IconButton>
          ) : null}
          <IconButton
            label={labels.dismiss}
            onClick={() => review.setOpenCard(undefined)}
          >
            <X />
          </IconButton>
        </span>
      </header>
      {item.kind === "edit" ? (
        <Diff review={review} item={item} />
      ) : (
        <Quote>{item.quote}</Quote>
      )}
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        <Entry review={review} item={item} />
        {thread.replies.map((reply) => (
          <Entry key={reply.id} review={review} item={reply} />
        ))}
        {thread.waitingReplies.map((reply) => (
          <li key={reply.key} className="flex flex-col gap-0.5">
            <p className="m-0 flex items-center gap-1.5 text-xs text-muted-foreground">
              <Chip tone={reply.notsent ? "notsent" : "waiting"}>
                {labels.status[reply.notsent ? "notsent" : "waiting"]}
              </Chip>
              <span className="ms-auto">
                <IconButton
                  label={labels.removeReply}
                  onClick={() => review.removeWaiting(reply.key)}
                >
                  <Trash2 />
                </IconButton>
              </span>
            </p>
            <p className="m-0 whitespace-pre-wrap" dir="auto">
              {reply.item.kind === "reply" ? reply.item.text : ""}
            </p>
          </li>
        ))}
      </ul>
      {thread.redrawn ? (
        <p className="m-0 text-xs text-muted-foreground">
          {labels.redrawnDetail}
        </p>
      ) : null}
      {detail ? (
        <p className="m-0 text-xs text-muted-foreground">{detail}</p>
      ) : null}
      {status === "applied" ? (
        <div className="flex justify-end">
          <button
            type="button"
            className={OUTLINE}
            onClick={() => void review.resolve(thread.id)}
          >
            {labels.dismiss}
          </button>
        </div>
      ) : status === "resolved" || review.unavailable ? null : replying ? (
        <Composer
          review={review}
          placeholder={labels.replyPlaceholder}
          submit={labels.reply}
          hints={boxHints(review)}
          onSubmit={(text) => review.addReply(thread.id, text)}
          onCancel={() => review.setBox(undefined)}
        />
      ) : (
        <div className="flex justify-end gap-1">
          {status === "notapplied" ? (
            <button
              type="button"
              className={OUTLINE}
              onClick={() => void review.sendNow()}
            >
              <Send />
              {labels.sendAgain}
            </button>
          ) : null}
          <button
            type="button"
            className={OUTLINE}
            onClick={() =>
              review.setBox({ kind: "reply", threadId: thread.id })
            }
          >
            {labels.reply}
          </button>
        </div>
      )}
    </article>
  )
}

/** A comment or edit not yet sent. */
function DraftCard({ review, draft }: { review: Review; draft: Draft }) {
  const labels = review.labels
  const item = draft.item
  const label = (item.kind === "edit" ? labels.editCard : labels.card)(
    draft.n,
    labels.status[draft.status]
  )
  return (
    <article aria-label={label} className="flex flex-col gap-2">
      <header className="flex flex-wrap items-center gap-1.5">
        <span className="text-xs font-semibold tabular-nums">{draft.n}</span>
        {item.kind === "edit" ? (
          <span className="text-xs text-muted-foreground">{labels.edit}</span>
        ) : null}
        <Chip tone={draft.status}>{labels.status[draft.status]}</Chip>
        {draft.redrawn ? <Chip tone="changed">{labels.redrawn}</Chip> : null}
        <span className="ms-auto flex">
          {item.kind === "comment" ? (
            <IconButton
              label={labels.editComment}
              onClick={() => review.editDraft(draft.key)}
            >
              <Pencil />
            </IconButton>
          ) : null}
          <IconButton
            label={item.kind === "edit" ? labels.removeEdit : labels.remove}
            onClick={() => review.removeWaiting(draft.key)}
          >
            <Trash2 />
          </IconButton>
        </span>
      </header>
      {item.kind === "edit" ? (
        <Diff review={review} item={item} />
      ) : item.kind === "comment" ? (
        <>
          <Quote>{item.quote}</Quote>
          <p className="m-0 whitespace-pre-wrap" dir="auto">
            {item.text}
          </p>
        </>
      ) : null}
      {draft.redrawn ? (
        <p className="m-0 text-xs text-muted-foreground">
          {labels.redrawnDetail}
        </p>
      ) : null}
      {draft.status === "notsent" ? (
        <div className="flex items-center gap-2">
          <p className="m-0 flex-1 text-xs text-muted-foreground">
            {labels.detail.notsent}
          </p>
          <button
            type="button"
            className={OUTLINE}
            onClick={() => void review.sendNow()}
          >
            <Send />
            {labels.sendAgain}
          </button>
        </div>
      ) : null}
    </article>
  )
}

/** Where a floating part of the layer sits: under `rect`, kept in the room. */
function below(
  rect: Rect,
  room: { width: number; height: number } | undefined
): CSSProperties {
  const top = Math.max(0, rect.y + rect.h + 6)
  return room && top > room.height - 120
    ? { bottom: Math.max(0, room.height - rect.y + 6) }
    : { top }
}

/**
 * The layer over a preview: a marker at the inline end of each passage, the
 * open card, the comment box, what a selection offers, and the formatting
 * bar of an open edit. The markers sit in a margin at the inline end; for a
 * `framed` file that margin is outside its frame, whose own boxes the layer
 * places over the frame alone. `pageTop` is where a page of a file starts in
 * the layer, which an open card whose passage is not drawn there shows at.
 */
export function ReviewOverlay({
  review,
  framed = false,
  pageTop,
}: {
  review: Review
  framed?: boolean
  pageTop?: (page: number) => number
}) {
  const labels = review.labels
  const layout = review.layout
  const room = layout && { width: layout.width, height: layout.height }
  const cards = new Map<string, ReactNode>()
  for (const thread of review.threads)
    cards.set(thread.id, <ThreadCard review={review} thread={thread} />)
  for (const draft of review.drafts)
    cards.set(draft.key, <DraftCard review={review} draft={draft} />)
  const label = (id: string) => {
    const thread = review.threads.find((entry) => entry.id === id)
    if (thread)
      return (thread.item.kind === "edit" ? labels.editCard : labels.card)(
        thread.n,
        labels.status[thread.status]
      )
    const draft = review.drafts.find((entry) => entry.key === id)
    return draft
      ? (draft.item.kind === "edit" ? labels.editCard : labels.card)(
          draft.n,
          labels.status[draft.status]
        )
      : ""
  }
  const entry = (id: string) => {
    const thread = review.threads.find((each) => each.id === id)
    if (thread) return thread
    const draft = review.drafts.find((each) => each.key === id)
    return (
      draft && {
        n: draft.n,
        status: draft.status,
        item: draft.item,
        redrawn: draft.redrawn,
      }
    )
  }
  const number = (id: string) => entry(id)?.n
  // Passages on one line share a marker.
  const rows: { y: number; ids: string[] }[] = []
  for (const mark of layout?.marks ?? []) {
    if (!mark.rect || !room || mark.rect.y < -8 || mark.rect.y > room.height)
      continue
    const row = rows.find((entry) => Math.abs(entry.y - mark.rect!.y) < 6)
    if (row) row.ids.push(mark.id)
    else rows.push({ y: mark.rect.y, ids: [mark.id] })
  }
  const open = review.openCard
  const openRect = open
    ? layout?.marks.find((mark) => mark.id === open)?.rect
    : undefined
  const openItem = open ? entry(open)?.item : undefined
  const openPage =
    openItem && openItem.kind !== "reply" ? openItem.place?.page : undefined
  const box = review.box?.kind === "comment" ? review.box : undefined
  const boxRect = box ? (layout?.draft ?? box.rect) : undefined
  const selection = review.box || review.editing ? undefined : review.selection
  return (
    <div
      data-aos-layer=""
      aria-label={labels.layer}
      role="group"
      className="pointer-events-none absolute inset-0 overflow-hidden"
    >
      {rows.map((row) => {
        const ids = [...row.ids].sort(
          (a, b) => (number(a) ?? 0) - (number(b) ?? 0)
        )
        const name = ids.map(label).join("; ")
        const top = entry(ids[0]!)
        const Icon = markerIcon(
          top?.item.kind === "edit" ? "edit" : "comment",
          top?.status ?? "open"
        )
        return (
          <button
            key={ids.join(" ")}
            type="button"
            aria-label={name}
            title={name}
            aria-expanded={ids.includes(open ?? "")}
            onClick={() =>
              review.setOpenCard(open === ids[0] ? undefined : ids[0])
            }
            style={{ top: row.y }}
            className={cn(
              "pointer-events-auto absolute end-0.5 inline-flex h-6 min-w-6 cursor-pointer items-center justify-center gap-0.5 rounded-full border border-border bg-card ps-1 pe-1.5 text-xs font-semibold text-foreground tabular-nums outline-none hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring *:[svg]:size-3 *:[svg]:shrink-0 *:[svg]:text-muted-foreground [@media(pointer:coarse)]:h-8",
              MARKER_TONE[top?.status ?? "open"],
              top?.redrawn && "border-dashed"
            )}
          >
            <Icon aria-hidden="true" />
            {ids.map(number).join(",")}
          </button>
        )
      })}
      {open && cards.has(open) ? (
        <div
          className={cn(
            SURFACE,
            "absolute inset-x-2 max-h-96 overflow-auto sm:inset-x-auto sm:end-10 sm:w-80"
          )}
          style={
            openRect
              ? below(openRect, room)
              : { top: 8 + (openPage ? (pageTop?.(openPage) ?? 0) : 0) }
          }
        >
          {cards.get(open)}
        </div>
      ) : null}
      {box && boxRect ? (
        <div
          className={cn(
            SURFACE,
            "absolute inset-x-2 sm:inset-x-auto sm:end-10 sm:w-80"
          )}
          style={below(boxRect, room)}
        >
          <div className="flex flex-col gap-2">
            <Quote>{box.anchor.quote}</Quote>
            <Composer
              review={review}
              placeholder={labels.placeholder}
              initial={
                box.key
                  ? (() => {
                      const draft = review.drafts.find(
                        (entry) => entry.key === box.key
                      )
                      return draft?.item.kind === "comment"
                        ? draft.item.text
                        : ""
                    })()
                  : ""
              }
              submit={box.key ? labels.save : labels.add}
              hints={boxHints(review)}
              onSubmit={review.addComment}
              onCancel={() => review.setBox(undefined)}
            />
          </div>
        </div>
      ) : null}
      <div
        className={cn(
          "absolute",
          framed ? "inset-y-0 start-0 end-10" : "inset-0"
        )}
      >
        {selection && !review.unavailable ? (
          <div
            role="group"
            aria-label={labels.layer}
            className="pointer-events-auto absolute flex gap-1 rounded-lg bg-card p-1 shadow-lg ring-1 ring-border"
            style={{
              ...below(selection.rect, room),
              left: Math.max(
                4,
                Math.min(selection.rect.x, (room?.width ?? 0) - 200)
              ),
            }}
          >
            <button
              type="button"
              className={GHOST}
              aria-label={labels.commentLabel}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => review.openBox(selection)}
            >
              <MessageSquarePlus />
              {labels.comment}
            </button>
            {selection.editable ? (
              <button
                type="button"
                className={GHOST}
                aria-label={labels.editLabel}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => review.startEdit(selection)}
              >
                <Pencil />
                {labels.edit}
              </button>
            ) : null}
          </div>
        ) : null}
        {review.editing ? <FormatBar review={review} /> : null}
        {review.deck?.overview && layout?.slides
          ? layout.slides.map((slide, index) => {
              const count = [
                ...review.drafts,
                ...review.threads.map((thread) => ({
                  slide: layout.marks.find((mark) => mark.id === thread.id)
                    ?.slide,
                })),
              ].filter((entry) => entry.slide === index).length
              return count ? (
                <span
                  key={index}
                  className="absolute rounded-full bg-primary px-2 text-xs text-background"
                  style={{ top: slide.y + 4, left: slide.x + 4 }}
                >
                  {labels.onSlide(count)}
                </span>
              ) : null
            })
          : null}
      </div>
    </div>
  )
}

/** The formatting bar over the block being edited. */
function FormatBar({ review }: { review: Review }) {
  const labels = review.labels.fmt
  const editing = review.editing!
  const [address, setAddress] = useState("https://")
  const [refused, setRefused] = useState(false)
  const field = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (editing.link) field.current?.focus()
  }, [editing.link])
  // A cell's edit keeps no format at all.
  const kept = (review.kind && editFormats(review.kind)) ?? []
  const formats = (["b", "i", "c"] as const).filter((format) =>
    kept.includes(format)
  )
  const icons = { b: <Bold />, i: <Italic />, c: <CodeIcon /> }
  const applyLink = () => {
    if (!kit.isHttps(address)) {
      setRefused(true)
      return
    }
    setRefused(false)
    review.command({ type: "aos/format", format: "href", href: address })
    review.setEditing({ ...editing, link: false })
  }
  const bar = useRef<HTMLDivElement>(null)
  // Above the block, or below it near the top edge, and inside the layer.
  useLayoutEffect(() => {
    const node = bar.current
    const layer = node?.offsetParent
    if (!node || !layer) return
    // Measured at the left edge, with the layer's whole width to fill.
    node.style.left = "0px"
    const above = editing.rect.y - node.offsetHeight - 6
    node.style.top = `${above < 0 ? editing.rect.y + editing.rect.h + 6 : above}px`
    node.style.left = `${Math.max(4, Math.min(editing.rect.x, layer.clientWidth - node.offsetWidth - 4))}px`
  })
  return (
    <div
      ref={bar}
      data-review-bar=""
      role="toolbar"
      aria-label={labels.bar}
      className="pointer-events-auto absolute flex max-w-[calc(100%-0.5rem)] flex-col gap-1 rounded-lg bg-card p-1 shadow-lg ring-1 ring-border"
      onMouseDown={(event) => {
        if (!(event.target instanceof HTMLInputElement)) event.preventDefault()
      }}
    >
      {/* Cancel and Done stay together, on a line of their own where the room is narrow. */}
      <div className="flex flex-wrap items-center gap-1">
        {formats.map((format) => (
          <IconButton
            key={format}
            label={labels[format]}
            pressed={editing.formats[format]}
            onClick={() => review.command({ type: "aos/format", format })}
          >
            {icons[format]}
          </IconButton>
        ))}
        {kept.includes("href") ? (
          <IconButton
            label={editing.formats.href ? labels.removeLink : labels.href}
            pressed={editing.formats.href}
            onClick={() =>
              editing.formats.href
                ? review.command({ type: "aos/format", format: "href" })
                : review.setEditing({ ...editing, link: !editing.link })
            }
          >
            <Link />
          </IconButton>
        ) : null}
        {kept.length ? (
          <span className="mx-1 h-5 w-px bg-border" aria-hidden="true" />
        ) : null}
        <span className="ms-auto flex gap-1">
          <button
            type="button"
            className={GHOST}
            aria-label={labels.cancelLabel}
            onClick={() =>
              review.command({ type: "aos/end-edit", commit: false })
            }
          >
            {review.labels.cancel}
          </button>
          <button
            type="button"
            className={PRIMARY}
            aria-label={labels.doneLabel}
            onClick={() =>
              review.command({ type: "aos/end-edit", commit: true })
            }
          >
            {labels.done}
          </button>
        </span>
      </div>
      {editing.link ? (
        <div className="flex flex-wrap items-center gap-1">
          <input
            ref={field}
            type="url"
            dir="ltr"
            aria-label={labels.address}
            aria-invalid={refused}
            value={address}
            onChange={(event) => setAddress(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault()
                applyLink()
              } else if (event.key === "Escape") {
                event.preventDefault()
                event.stopPropagation()
                review.setEditing({ ...editing, link: false })
                review.command({ type: "aos/focus-edit" })
              }
            }}
            className="h-8 min-w-0 flex-1 basis-44 rounded-md bg-background px-2 text-xs ring-1 ring-input outline-none focus-visible:ring-2 focus-visible:ring-ring [@media(pointer:coarse)]:h-11"
          />
          <button type="button" className={OUTLINE} onClick={applyLink}>
            {labels.apply}
          </button>
          {refused ? (
            <span role="alert" className="text-xs text-destructive">
              {labels.httpsOnly}
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

/**
 * The layer's controls among the view's own: what selecting text offers, or
 * the comments menu, and on a deck where it is and all its slides.
 */
export function ReviewToolbar({ review }: { review: Review }) {
  const labels = review.labels
  const open = review.threads.filter((thread) => thread.status !== "resolved")
  const resolved = review.threads.filter(
    (thread) => thread.status === "resolved"
  )
  const all = [...open, ...review.drafts]
  const edits = all.filter((entry) => entry.item.kind === "edit").length
  const comments = all.length - edits
  const deck = review.deck
  return (
    <div className="flex flex-wrap items-center gap-1">
      {review.unavailable ? (
        <span className="text-xs text-muted-foreground">
          {labels.unavailable}
        </span>
      ) : all.length === 0 && resolved.length === 0 ? (
        // Only a tab that takes a selection invites one.
        review.reviewing ? (
          <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground *:[svg]:size-3.5">
            <MessageSquarePlus aria-hidden="true" />
            {review.kind && editFormats(review.kind)
              ? labels.hint
              : labels.commentHint}
          </span>
        ) : null
      ) : (
        <Menu.Root>
          <Menu.Trigger
            className={GHOST}
            aria-label={labels.countLabel(comments, edits)}
          >
            <MessagesSquare />
            <span>
              {labels.items(comments, edits) || labels.status.resolved}
            </span>
            <ChevronDown />
          </Menu.Trigger>
          <Menu.Portal>
            <Menu.Positioner sideOffset={4} align="start" className="z-20">
              <Menu.Popup className="max-h-96 w-72 max-w-[calc(100vw-1rem)] overflow-auto rounded-md bg-card p-1 text-sm text-card-foreground shadow-md ring-1 ring-border outline-none">
                {[
                  ...open.map((thread) => ({
                    id: thread.id,
                    n: thread.n,
                    item: thread.item,
                    status: thread.status as string,
                  })),
                  ...review.drafts.map((draft) => ({
                    id: draft.key,
                    n: draft.n,
                    item: draft.item,
                    status: draft.status as string,
                  })),
                ].map((entry) => (
                  <Menu.Item
                    key={entry.id}
                    onClick={() => review.reveal(entry.id)}
                    className="flex cursor-pointer flex-col gap-1 rounded-sm px-2 py-1.5 outline-none select-none data-highlighted:bg-muted"
                  >
                    <span className="flex items-center gap-1.5 text-xs">
                      <span className="font-semibold tabular-nums">
                        {entry.n}
                      </span>
                      {entry.item.kind === "edit" ? (
                        <span className="text-muted-foreground">
                          {labels.edit}
                        </span>
                      ) : null}
                      <Chip tone={entry.status}>
                        {
                          labels.status[
                            entry.status as keyof typeof labels.status
                          ]
                        }
                      </Chip>
                    </span>
                    <span className="line-clamp-2 text-xs text-muted-foreground">
                      <bdi dir="auto">{menuText(entry.item)}</bdi>
                    </span>
                  </Menu.Item>
                ))}
                <Menu.CheckboxItem
                  checked={review.showResolved}
                  onCheckedChange={review.setShowResolved}
                  closeOnClick={false}
                  className="mt-1 flex cursor-pointer items-center gap-2 rounded-sm border-t px-2 py-1.5 text-xs outline-none select-none data-highlighted:bg-muted"
                >
                  <Menu.CheckboxItemIndicator className="*:size-3.5">
                    <Check />
                  </Menu.CheckboxItemIndicator>
                  {labels.showResolved}
                </Menu.CheckboxItem>
                {review.showResolved ? (
                  resolved.length ? (
                    resolved.map((thread) => (
                      <div
                        key={thread.id}
                        className="flex flex-col gap-1 px-2 py-1.5 text-xs text-muted-foreground"
                      >
                        <span className="flex items-center gap-1.5">
                          <span className="font-semibold tabular-nums">
                            {thread.n}
                          </span>
                          <Chip tone="resolved">{labels.status.resolved}</Chip>
                          {thread.item.resolved?.by.kind === "agent"
                            ? labels.agent
                            : null}
                        </span>
                        <span className="line-clamp-2">
                          <bdi dir="auto">{menuText(thread.item)}</bdi>
                        </span>
                        {thread.replies.map((reply) => (
                          <span key={reply.id} className="line-clamp-2 ps-3">
                            {reply.author.kind === "agent"
                              ? `${labels.agent}: `
                              : null}
                            <bdi dir="auto">{reply.text}</bdi>
                          </span>
                        ))}
                      </div>
                    ))
                  ) : (
                    <p className="m-0 px-2 py-1.5 text-xs text-muted-foreground">
                      {labels.noResolved}
                    </p>
                  )
                ) : null}
              </Menu.Popup>
            </Menu.Positioner>
          </Menu.Portal>
        </Menu.Root>
      )}
      {deck ? (
        <>
          <button
            type="button"
            className={GHOST}
            aria-pressed={deck.overview}
            onClick={() =>
              review.command({ type: "aos/overview", on: !deck.overview })
            }
          >
            <LayoutGrid />
            {deck.overview ? labels.closeSlides : labels.allSlides}
          </button>
          <span className="text-xs text-muted-foreground tabular-nums">
            {deck.paused
              ? labels.navPaused
              : labels.slideOf(deck.slide + 1, deck.total)}
          </span>
        </>
      ) : null}
    </div>
  )
}

function menuText(
  item: { kind: string } & Partial<
    Record<"quote" | "text" | "old" | "new", string>
  >
) {
  if (item.kind === "edit") return `${item.old ?? ""} → ${item.new ?? ""}`
  return item.quote ? `“${item.quote}” ${item.text ?? ""}` : (item.text ?? "")
}

/** The send row, the send's line, and the layer's notices, under the view's controls. */
export function ReviewStatus({ review }: { review: Review }) {
  const labels = review.labels
  const notice = review.notice
  const send = review.send
  const notsent = review.waiting.filter((entry) => entry.notsent).length
  const count = review.waiting.length + review.resend.length
  const edits =
    review.waiting.filter((entry) => entry.item.kind === "edit").length +
    review.resend.length
  const comments = count - edits
  const auto = review.auto
  return (
    <div className="flex flex-col gap-2 empty:hidden">
      <p className="sr-only" aria-live="polite">
        {review.announcement}
      </p>
      {send ? (
        <div className="flex items-center gap-2 rounded-md bg-muted/60 px-2 py-1 text-xs">
          {send.state === "ended" ? (
            <Clock aria-hidden="true" className="size-3.5" />
          ) : null}
          <span className="font-medium">{labels.group[send.state]}</span>
          <span className="text-muted-foreground">
            · {labels.groupDetail[send.state]}
          </span>
          {send.state === "ended" ? (
            <button
              type="button"
              className={cn(GHOST, "ms-auto")}
              onClick={review.dismissSend}
            >
              {labels.dismiss}
            </button>
          ) : null}
        </div>
      ) : null}
      {notice ? (
        <div
          role="status"
          className="flex items-center gap-2 rounded-md bg-muted/60 px-2 py-1 text-xs"
        >
          <span className="flex-1">
            {notice.kind === "removed"
              ? notice.edit
                ? labels.editRemoved
                : labels.removed
              : notice.kind === "restored"
                ? labels.restored(notice.count)
                : labels[notice.kind]}
          </span>
          {notice.kind === "removed" ? (
            <button type="button" className={GHOST} onClick={notice.undo}>
              {labels.undo}
            </button>
          ) : null}
          <IconButton
            label={labels.dismissNotice}
            onClick={review.dismissNotice}
          >
            <X />
          </IconButton>
        </div>
      ) : null}
      {count && !review.unavailable ? (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          {notsent ? (
            <span className="text-destructive">{labels.notSent(notsent)}</span>
          ) : null}
          {review.resend.length ? (
            <span className="text-destructive">
              {labels.notApplied(review.resend.length)}
            </span>
          ) : null}
          <button
            type="button"
            className={PRIMARY}
            disabled={review.sending}
            aria-label={labels.sendLabel(comments, edits)}
            onClick={() => void review.sendNow()}
          >
            <Send />
            {labels.send(count)}
          </button>
          {auto.mode === "running" ? (
            <span className="inline-flex items-center gap-1 text-muted-foreground">
              <Clock aria-hidden="true" className="size-3.5" />
              <span className="tabular-nums">
                {labels.sendsIn(Math.ceil(auto.remaining / 1000))}
              </span>
              <button
                type="button"
                className={GHOST}
                aria-label={labels.cancelAuto}
                onClick={auto.cancel}
              >
                {labels.cancel}
              </button>
            </span>
          ) : auto.mode === "paused" ? (
            <span className="text-muted-foreground">{labels.autoPaused}</span>
          ) : auto.mode === "cancelled" ? (
            <span className="text-muted-foreground">
              {labels.autoCancelled}
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
