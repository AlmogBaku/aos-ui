import { ChevronRight, Pin } from "lucide-react"
import type { ReactNode } from "react"

import { Skeleton } from "@/components/ui/skeleton"
import type { Locale } from "@/lib/i18n/config"
import { listTime } from "@/lib/relative-time"

import type { AgentSessionHistoryCopy } from "./agent-session-history"
import styles from "./phone-session-row.module.css"
import { SessionPlatformIcon } from "./session-platform-icon"
import { RowIndicators } from "./status-dots"
import type { WorkspaceSession } from "./workspace-shell"

/** The state a phone row writes out; an idle Session has nothing to say. */
export function phoneSessionStatus(
  status: WorkspaceSession["status"],
  copy: Pick<AgentSessionHistoryCopy, "status">
) {
  if (status === "running") return copy.status.running
  if (status === "waiting-for-input") return copy.status.waitingForInput
  if (status === "failed") return copy.status.failed
  return null
}

/** The gutter every phone row keeps, so a dot never moves a title. */
export function PhoneSessionDot({
  session,
  copy,
}: {
  session: WorkspaceSession
  copy: Pick<AgentSessionHistoryCopy, "status" | "unread">
}) {
  return (
    <span className={styles.dot}>
      <RowIndicators
        status={session.status === "unknown" ? "idle" : session.status}
        statusLabel={phoneSessionStatus(session.status, copy) ?? ""}
        unread={session.unread}
        unreadLabel={copy.unread}
      />
    </span>
  )
}

/**
 * What a Session's row says on the phone, on the first screen and on an
 * Agent's page alike: its title and time, then who it is with and its state.
 */
export function PhoneSessionText({
  session,
  title = session.title,
  agentName,
  now,
  locale,
  copy,
  opens = true,
}: {
  session: WorkspaceSession
  title?: ReactNode
  agentName?: string
  now: Date
  locale: Locale
  copy: Pick<AgentSessionHistoryCopy, "status">
  /** An archived Session's row leads nowhere, so it has no chevron. */
  opens?: boolean
}) {
  const status = phoneSessionStatus(session.status, copy)
  const time = listTime(session.updatedAt, now, locale)
  return (
    <span className={styles.text}>
      <span className={styles.line}>
        <span className={styles.title}>
          <bdi
            className={styles.name}
            data-new={
              session.unread || session.status === "waiting-for-input"
                ? ""
                : undefined
            }
          >
            {title}
          </bdi>
          {session.pinned ? (
            <Pin className={styles.glyph} aria-hidden="true" />
          ) : null}
          {session.platform ? (
            <SessionPlatformIcon
              platform={session.platform}
              className={styles.glyph}
            />
          ) : null}
        </span>
        <span className={styles.time}>
          {time}
          {opens ? <ChevronRight aria-hidden="true" /> : null}
        </span>
      </span>
      {agentName || status ? (
        <span className={styles.detail}>
          {agentName ? <bdi>{agentName}</bdi> : null}
          {agentName && status ? " · " : null}
          {status}
        </span>
      ) : null}
    </span>
  )
}

/** Where a row will be, while the first list loads. */
export function PhoneSessionSkeleton({ children }: { children?: ReactNode }) {
  return (
    <>
      <span className={styles.dot} />
      {children}
      <span className={styles.text}>
        <Skeleton className="my-1 h-4 w-3/5 rounded-full motion-reduce:animate-none" />
        <Skeleton className="my-1 h-3.5 w-2/5 rounded-full motion-reduce:animate-none" />
      </span>
    </>
  )
}
