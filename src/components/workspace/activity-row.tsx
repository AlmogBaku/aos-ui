import { ContextMenu } from "@base-ui/react/context-menu"
import { Check, ChevronRight } from "lucide-react"
import { useEffect, useEffectEvent, useRef, type CSSProperties } from "react"

import { Button } from "@/components/ui/button"
import { MenuPopup, useMenuPopupMount } from "@/components/ui/menu-popup"
import { feel } from "@/host"
import { getLocaleDirection, type Locale } from "@/lib/i18n/config"
import type { Dictionary } from "@/lib/i18n/dictionary"
import type { InboxRow } from "@/lib/notifications/inbox"
import { listTime, relativeTime } from "@/lib/relative-time"

import styles from "./activity-row.module.css"
import {
  completesSwipe,
  listenForSwipe,
  releaseSlide,
  slideTo,
  stopSliding,
} from "./page-swipe"
import { WorkspaceAgentTile } from "./workspace-agent-tile"

/** What a row says, before its time: its lead, its Session, and its state. */
export function rowCopy(row: InboxRow, dictionary: Dictionary) {
  const copy = dictionary.activity
  const [before = "", after = ""] =
    row.state === "ready" ? copy.agentIsReady.split("{name}") : []
  // A ready Agent has no Session yet; its description stands in, if any.
  const title =
    row.title ?? (row.state === "ready" ? undefined : copy.sessionFallback)
  const more = row.request?.more
    ? copy.requestMore.replace("{count}", () => String(row.request?.more))
    : undefined
  const asked = row.request
    ? `${copy.waitingForInput}: ${[row.request.text, more].filter(Boolean).join(" ")}`
    : copy.waitingForInput
  const state = {
    waiting: asked,
    failed: dictionary.status.failed,
    unread: dictionary.status.unread,
    // "<name> is ready" already says it.
    ready: null,
  }[row.state]
  const summary = [`${before}${row.agent.name}${after}`, title, state]
  return {
    before,
    after,
    title,
    more,
    summary: summary.filter(Boolean).join(", "),
  }
}

/**
 * One Session in the inbox. The first of an Agent's rows shows the Agent; the
 * ones that follow it show only their Session, so a name is said once.
 */
export function ActivityRow({
  row,
  follows = false,
  iconSize,
  dictionary,
  locale,
  now,
  onOpen,
  onMarkRead,
}: {
  row: InboxRow
  /** Comes after another row of the same Agent. */
  follows?: boolean
  iconSize: number
  dictionary: Dictionary
  locale: Locale
  now: Date
  onOpen: () => void
  /** Receives the row's control, so focus can move on from where it was. */
  onMarkRead: (from: HTMLElement) => void
}) {
  const copy = dictionary.activity
  const { before, after, title, more, summary } = rowCopy(row, dictionary)
  const holder = useRef<HTMLLIElement>(null)
  const popup = useMenuPopupMount(undefined, holder)
  // Reading a Session never answers it, so a waiting row has no Mark read.
  const readable = row.state !== "waiting"
  const markRead = useEffectEvent(() => {
    if (holder.current) onMarkRead(holder.current)
  })
  const direction = getLocaleDirection(locale)
  /** Whether a line of its own names the Session. */
  const named = Boolean(title) || row.state === "failed"
  const time = (
    <time dateTime={row.time}>
      {listTime(row.time, now, locale)}
      <ChevronRight className={styles.chevron} aria-hidden="true" />
    </time>
  )
  // Swiped toward its start, a row uncovers Mark read and then does it.
  useEffect(() => {
    if (!readable) return
    const sign = direction === "ltr" ? -1 : 1
    const row = () => holder.current?.querySelector<HTMLElement>("button")
    let settling: number | undefined
    /** Whether letting go now would mark it read. */
    let armed = false
    const stop = listenForSwipe({
      sign,
      accepts: (target) =>
        settling === undefined && Boolean(holder.current?.contains(target)),
      onClaim: () => {
        armed = false
        holder.current?.setAttribute("data-swiping", "")
      },
      onMove: (offset) => {
        const moved = row()
        if (moved) slideTo(moved, sign * offset)
        const width = holder.current?.clientWidth || window.innerWidth
        if (completesSwipe(offset, width, 0) === armed) return
        armed = !armed
        feel("tick")
      },
      onRelease: (offset, velocity) => {
        const width = holder.current?.clientWidth || window.innerWidth
        const read = completesSwipe(offset, width, velocity)
        const slide = releaseSlide(
          read ? width - offset : offset,
          read ? velocity : -velocity
        )
        const moved = row()
        if (moved) slideTo(moved, read ? sign * width : 0, slide)
        settling = window.setTimeout(() => {
          settling = undefined
          holder.current?.removeAttribute("data-swiping")
          if (moved) stopSliding(moved)
          if (read) markRead()
        }, slide.duration)
      },
    })
    return () => {
      window.clearTimeout(settling)
      stop()
    }
  }, [readable, direction])
  const item = (
    <li
      ref={holder}
      className={styles.row}
      data-follows={follows || undefined}
      data-waiting={!readable || undefined}
      data-named={named || undefined}
      style={{ "--row-icon": `${iconSize}px` } as CSSProperties}
    >
      {readable ? (
        <span className={styles.swipeAction} aria-hidden="true">
          <Check />
          {copy.markRead}
        </span>
      ) : null}
      <button
        className={styles.open}
        type="button"
        data-activity-row={row.key}
        aria-label={`${summary}, ${relativeTime(row.time, now, locale, "long")}`}
        onClick={onOpen}
      >
        <span className={styles.icon} style={{ inlineSize: iconSize }}>
          {follows ? null : (
            <WorkspaceAgentTile agent={row.agent} size={iconSize} />
          )}
        </span>
        <span className={styles.rowText}>
          {follows ? null : (
            <span className={styles.rowName}>
              {before}
              <bdi>{row.agent.name}</bdi>
              {after}
            </span>
          )}
          {named ? (
            <span className={styles.rowTitle}>
              {row.state === "failed" ? (
                <span className={styles.rowFailed}>
                  {dictionary.status.failed}
                </span>
              ) : null}
              {row.state === "failed" && title ? " · " : null}
              <bdi>{title}</bdi>
            </span>
          ) : null}
          {time}
          {row.request ? (
            <span className={styles.rowRequest}>
              <bdi>{row.request.text}</bdi>
              {more ? ` ${more}` : null}
            </span>
          ) : null}
        </span>
      </button>
      {readable ? (
        <Button
          className={styles.markRead}
          variant="ghost"
          size="icon-sm"
          aria-label={`${copy.markRead}: ${[row.agent.name, title].filter(Boolean).join(", ")}`}
          onClick={(event) => onMarkRead(event.currentTarget)}
        >
          <Check />
        </Button>
      ) : null}
    </li>
  )
  if (!readable) return item
  return (
    <ContextMenu.Root {...popup.rootProps}>
      <ContextMenu.Trigger render={item} data-lifts="" />
      {popup.mounted ? (
        <MenuPopup
          entries={{
            items: [
              {
                id: "read",
                label: copy.markRead,
                icon: <Check aria-hidden="true" />,
                onSelect: () => holder.current && onMarkRead(holder.current),
              },
            ],
          }}
          dir={direction}
          held={holder}
          lift={popup.lift}
        />
      ) : null}
    </ContextMenu.Root>
  )
}
