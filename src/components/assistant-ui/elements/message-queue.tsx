"use client"

import { useId, useState, type KeyboardEvent } from "react"
import {
  ComposerPrimitive,
  QueueItemPrimitive,
  useAuiState,
} from "@assistant-ui/react"
import {
  ArrowUpIcon,
  LoaderCircleIcon,
  PaperclipIcon,
  XIcon,
} from "lucide-react"

import { TooltipIconButton } from "@/components/assistant-ui/elements/tooltip-icon-button"
import type { QueueControls } from "@/runtime-adapters/queue-controls"

export type MessageQueueLabels = {
  readonly region: string
  readonly count: (count: number) => string
  readonly editAll: string
  readonly rowHint: string
  readonly steerLabel: string
  readonly attachments: (count: number) => string
  /** Stands in for the text of a message that has none. */
  readonly attachmentOnly: string
  /** Marks a message that has not reached the runtime while offline. */
  readonly offline: string
  readonly removeLabel: string
  readonly steering: string
  readonly failed: string
}

const plainKey = (event: KeyboardEvent) =>
  !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey

function QueueRow({
  labels,
  hintId,
  controls,
  onEdit,
}: {
  labels: MessageQueueLabels
  hintId: string
  controls: QueueControls | undefined
  onEdit: (() => void) | undefined
}) {
  const id = useAuiState((state) => state.queueItem.id)
  const position = useAuiState(
    (state) =>
      state.composer.queue.findIndex((item) => item.id === state.queueItem.id) +
      1
  )
  const parts = useAuiState((state) => state.queueItem.parts)
  const attachments = parts.filter((part) => part.type !== "text").length
  const hasText = parts.some((part) => part.type === "text" && part.text)
  const [status, setStatus] = useState<"idle" | "pending" | "error">("idle")
  const pending = status === "pending"
  const removable = controls === undefined || controls.removable.has(id)
  const edit = removable && !pending ? onEdit : undefined

  const steer = () => {
    if (!controls || pending) return
    setStatus("pending")
    // Steered, the message leaves the runtime's list and this row with it.
    controls.steer(id).then(
      () => setStatus("idle"),
      () => setStatus("error")
    )
  }

  return (
    <li
      data-slot="aui_message-queue-item"
      tabIndex={0}
      aria-describedby={edit ? hintId : undefined}
      className="flex min-h-9 min-w-0 items-center gap-1.5 rounded-xl py-0.5 ps-1.5 pe-1 text-sm outline-none select-none hover:bg-foreground/[0.04] focus-visible:ring-2 focus-visible:ring-ring/60"
      onKeyDown={(event) => {
        if (
          event.key !== "Enter" ||
          !plainKey(event) ||
          event.target !== event.currentTarget
        )
          return
        event.preventDefault()
        edit?.()
      }}
      onDoubleClick={(event) => {
        if (event.target instanceof Element && event.target.closest("button"))
          return
        edit?.()
      }}
    >
      <span
        aria-hidden="true"
        className="grid w-5 shrink-0 place-items-center text-xs text-muted-foreground tabular-nums"
      >
        {position}
      </span>
      {attachments > 0 ? (
        <span
          role="img"
          aria-label={labels.attachments(attachments)}
          className="flex shrink-0 items-center gap-0.5 text-xs text-muted-foreground tabular-nums"
        >
          <PaperclipIcon aria-hidden="true" className="size-3.5" />
          {attachments > 1 ? attachments : null}
        </span>
      ) : null}
      {hasText ? (
        <QueueItemPrimitive.Text
          dir="auto"
          className="min-w-0 flex-1 truncate py-1 text-start text-foreground/75"
        />
      ) : (
        <span className="min-w-0 flex-1 truncate py-1 text-start text-muted-foreground">
          {labels.attachmentOnly}
        </span>
      )}
      {controls?.offline?.has(id) ? (
        <span className="shrink-0 text-xs text-muted-foreground">
          {labels.offline}
        </span>
      ) : null}
      {status === "error" ? (
        <span className="shrink-0 text-xs text-destructive">
          {labels.failed}
        </span>
      ) : null}
      {controls?.steerable.has(id) ? (
        <TooltipIconButton
          type="button"
          tooltip={labels.steerLabel}
          aria-label={labels.steerLabel}
          disabled={pending}
          className="size-7 shrink-0 text-muted-foreground hover:text-foreground [@media(pointer:coarse)]:size-11"
          onClick={steer}
        >
          {pending ? (
            <LoaderCircleIcon
              aria-hidden="true"
              className="animate-spin motion-reduce:animate-none"
            />
          ) : (
            <ArrowUpIcon aria-hidden="true" />
          )}
        </TooltipIconButton>
      ) : null}
      {removable ? (
        <QueueItemPrimitive.Remove
          render={
            <TooltipIconButton
              type="button"
              tooltip={labels.removeLabel}
              aria-label={labels.removeLabel}
              disabled={pending}
              className="size-7 shrink-0 text-muted-foreground hover:text-foreground [@media(pointer:coarse)]:size-11"
            />
          }
        >
          <XIcon aria-hidden="true" />
        </QueueItemPrimitive.Remove>
      ) : null}
      <span className="sr-only" role="status" aria-live="polite">
        {pending ? labels.steering : status === "error" ? labels.failed : ""}
      </span>
    </li>
  )
}

/**
 * The messages waiting behind the running turn, in the runtime's order. Each
 * row offers only what the runtime can do with that message; without
 * `controls` the queue is the thread's own, and every row can be removed.
 */
export function MessageQueue({
  labels,
  controls,
  onEdit,
}: {
  labels: MessageQueueLabels
  controls: QueueControls | undefined
  /** Takes the waiting messages into the composer; absent when it cannot. */
  onEdit: (() => void) | undefined
}) {
  const count = useAuiState((state) => state.composer.queue.length)
  const hintId = useId()

  return (
    <div
      data-slot="aui_message-queue"
      role="region"
      aria-label={labels.region}
      className="w-full self-stretch @min-[64rem]/workspace:mx-auto @min-[64rem]/workspace:max-w-(--thread-content-max-width)"
    >
      {/* Tucked behind the composer: the composer's rounded edge overlaps
          the tray's foot, so the two read as one surface. */}
      <div className="mx-3 -mb-5 rounded-t-2xl border border-b-0 border-border/60 bg-muted/50 px-1.5 pt-1.5 pb-6 dark:bg-muted/30">
        <div className="flex min-w-0 items-center gap-1.5 px-2 pb-1 text-xs text-muted-foreground">
          <span className="shrink-0 font-medium text-foreground/70 tabular-nums">
            {labels.count(count)}
          </span>
          {onEdit ? (
            <span className="ms-auto flex shrink-0 items-center gap-1 [@media(pointer:coarse)]:hidden">
              <kbd className="grid h-4 min-w-4 place-items-center rounded border border-border/80 bg-background px-1 font-sans text-[0.625rem] text-foreground/70 dark:bg-popover">
                Esc
              </kbd>
              {labels.editAll}
            </span>
          ) : null}
        </div>
        <ul className="flex min-w-0 flex-col">
          <ComposerPrimitive.Queue>
            {() => (
              <QueueRow
                labels={labels}
                hintId={hintId}
                controls={controls}
                onEdit={onEdit}
              />
            )}
          </ComposerPrimitive.Queue>
        </ul>
      </div>
      <span id={hintId} className="sr-only">
        {labels.rowHint}
      </span>
    </div>
  )
}
