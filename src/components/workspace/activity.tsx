"use client"

import type { Dictionary } from "@/lib/i18n/dictionary"
import type { Locale } from "@/lib/i18n/config"
import type {
  BrowserPreferences,
  BrowserPermission,
} from "@/lib/notifications/policy"
import { phrases } from "@/lib/notifications/format"
import type {
  ActivityNoticeState,
  ActivityView,
} from "./use-activity-coordinator"
import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type Ref,
  type ReactNode,
} from "react"
import {
  ChevronLeft,
  ChevronRight,
  Bell,
  Settings,
  SlidersHorizontal,
  X,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { attentionLabels, type AttentionLevel } from "@/lib/attention-level"
import type { Inbox, InboxRow } from "@/lib/notifications/inbox"
import { cn } from "@/lib/utils"
import { isDraftAgentId } from "@/runtime-adapters/draft-agents"
import { ActivityRow, rowCopy } from "./activity-row"
import { AttentionBadge } from "./attention-badge"
import styles from "./activity.module.css"
import { WorkspaceAgentTile } from "./workspace-agent-tile"
import type { WorkspaceAgent } from "./workspace-shell"

export type BrowserSettingsView = {
  status: BrowserPermission | "not-configured"
  coverage: "workspace" | "active-session" | "unavailable"
  preferences: BrowserPreferences
  /** True while the one-time ask is due on this device. */
  ask: boolean
  /** True while this device receives alerts through Web Push. */
  pushActive: boolean
  push: "available" | "insecure-context" | "not-configured" | "unsupported"
  installable: boolean
  iosInstallHint: boolean
  onEnabledChange: (enabled: boolean) => void
  onCategoryChange: (
    category: "completion" | "failure" | "input",
    enabled: boolean
  ) => void
  onSoundChange: (enabled: boolean) => void
  onAcceptAsk: () => void
  onDeclineAsk: () => void
  onInstall: () => void
}
export function ActivityBell({
  ref,
  dictionary,
  attention,
  ring,
  open,
  onOpen,
  next,
}: {
  ref?: Ref<HTMLButtonElement>
  dictionary: Dictionary
  attention: AttentionLevel
  /** Each new value swings the bell once; the value it mounts with does not. */
  ring: number
  open: boolean
  onOpen: () => void
  /** The glyph a phone's bell turns into as the page under it changes. */
  next?: ReactNode
}) {
  const [mountedRing] = useState(ring)
  return (
    <Button
      ref={ref}
      variant="ghost"
      size="icon"
      type="button"
      aria-label={[
        dictionary.activity.title,
        ...attentionLabels(attention, dictionary.activity),
      ].join(", ")}
      aria-haspopup="dialog"
      aria-expanded={open}
      onClick={onOpen}
    >
      {/* The badge rides the glyph, not the button, whose size the pointer sets. */}
      <span className={styles.glyph} data-glyph={next ? "leaving" : undefined}>
        {/* A new key restarts the one-shot swing from the start. */}
        <Bell
          key={ring}
          className={cn(
            "size-5",
            ring === mountedRing ? undefined : styles.ringing
          )}
        />
        {/* The bell counts and never runs, so it has no running dot. */}
        {attention.count ? (
          <AttentionBadge
            className={styles.bellBadge}
            level={attention}
            runningLabel={dictionary.status.running}
          />
        ) : null}
      </span>
      {next ? (
        <span className={styles.next} data-glyph="arriving" aria-hidden="true">
          {next}
        </span>
      ) : null}
    </Button>
  )
}

const emptyInbox: Inbox = { waiting: [], unread: [], muted: [] }

/** How many of one Agent's Sessions show before the rest fold. */
const AGENT_ROWS = 3

/** The rows of each Agent together, the Agent with the newest one first. */
function byAgent(rows: readonly InboxRow[]) {
  const agents = new Map<string, InboxRow[]>()
  for (const row of rows) {
    const known = agents.get(row.agentId)
    // Each question asks for its own answer, so a waiting row stands alone.
    if (known && row.state !== "waiting") known.push(row)
    else agents.set(row.state === "waiting" ? row.key : row.agentId, [row])
  }
  return [...agents.values()]
}

function AgentRows({
  rows,
  more,
  children,
}: {
  rows: readonly InboxRow[]
  /** "+{count} more" */
  more: string
  children: (row: InboxRow, follows: boolean) => ReactNode
}) {
  const [open, setOpen] = useState(false)
  const shown = open ? rows : rows.slice(0, AGENT_ROWS)
  const hidden = rows.length - shown.length
  const label = more.replace("{count}", () => String(hidden))
  return (
    <>
      {shown.map((row, index) => children(row, index > 0))}
      {hidden ? (
        <li>
          <button
            type="button"
            className={styles.more}
            aria-label={`${rows[0]!.agent.name}: ${label}`}
            onClick={() => setOpen(true)}
          >
            {label}
          </button>
        </li>
      ) : null}
    </>
  )
}

/** How many Agents show at rest. */
const RESTING_AGENTS = 3

/**
 * Nothing needs the person, and it shows: a few Agents look about and close
 * their eyes one after the other. One still at work stays awake.
 */
function AgentsAtRest({ agents }: { agents: readonly WorkspaceAgent[] }) {
  const shown = agents
    .filter(({ id, muted }) => !muted && !isDraftAgentId(id))
    .slice(0, RESTING_AGENTS)
  if (!shown.length) return null
  return (
    <span className={styles.resting}>
      {shown.map((agent, index) => (
        <span
          key={agent.id}
          style={{ "--rest-wait": `${index * 320}ms` } as CSSProperties}
        >
          <WorkspaceAgentTile
            agent={agent}
            size={52}
            rests
            className="overflow-hidden rounded-full! [&>rect]:[rx:50%]"
          />
        </span>
      ))}
    </span>
  )
}

/**
 * The Sessions that need the operator, one row each, waiting ones first. The
 * notification settings take the drawer's body in its place, behind Back.
 */
export function ActivityPanel({
  activity,
  locale,
  dictionary,
  onOpened,
  settings,
  phone = false,
  agents = [],
  onBack,
  onOpenSettings,
}: {
  activity?: ActivityView
  locale: Locale
  dictionary: Dictionary
  onOpened: () => void
  settings?: BrowserSettingsView
  /** Draws the Agents at the size the phone's lists use. */
  phone?: boolean
  /** The Agents that settle down where nothing needs the person. */
  agents?: readonly WorkspaceAgent[]
  /** Shown as Back where no drawer brings its own way out. */
  onBack?: () => void
  /** Leads to the app's own Settings in place of the browser's here. */
  onOpenSettings?: () => void
}) {
  const copy = dictionary.activity
  const prefix = useId()
  const [opening, setOpening] = useState(false)
  // Muted Agents are asked to stay out of the way, so theirs starts folded.
  const [mutedOpen, setMutedOpen] = useState(false)
  // Each step in or out moves focus, as the phone drawer's levels do: to the
  // settings heading, then back to the button that opened them.
  const [view, setView] = useState({ settings: false, moved: false })
  const settingsButton = useRef<HTMLButtonElement>(null)
  const settingsHeading = useRef<HTMLHeadingElement>(null)
  useLayoutEffect(() => {
    if (view.moved)
      (view.settings ? settingsHeading : settingsButton).current?.focus()
  }, [view])
  const inbox = activity?.inbox ?? emptyInbox
  // The inbox's times are relative to the clock that comes with it; with no
  // activity there are no rows to date.
  const now = activity?.readNow()
  // A row already waiting when the drawer opened is not news; each one that
  // arrives while it is open is announced, once. Adjusting state from the
  // previous render keeps the rows already announced.
  const [announced, setAnnounced] = useState(() => ({
    seen: new Set(inbox.waiting.map(({ key }) => key)),
    text: "",
  }))
  const arrivals = inbox.waiting.filter(({ key }) => !announced.seen.has(key))
  if (arrivals.length)
    setAnnounced({
      seen: new Set([...announced.seen, ...arrivals.map(({ key }) => key)]),
      text: arrivals.map((row) => rowCopy(row, dictionary).summary).join(". "),
    })
  const groups = [
    { title: copy.waitingGroup, rows: inbox.waiting, folds: false },
    { title: copy.unreadGroup, rows: inbox.unread, folds: false },
    { title: copy.mutedGroup, rows: inbox.muted, folds: true },
  ].filter(({ rows }) => rows.length)
  /** The first group Mark all read can clear. */
  const firstUnread = groups.findIndex(({ rows }) => rows !== inbox.waiting)
  // Only answering clears a waiting Session, muted or not.
  const markable =
    inbox.unread.length > 0 ||
    inbox.muted.some(({ state }) => state !== "waiting")

  const open = (row: InboxRow) => {
    if (opening) return
    setOpening(true)
    void Promise.resolve(activity?.openRow(row))
      .then((opened) => {
        if (opened) onOpened()
      })
      .finally(() => setOpening(false))
  }
  /** The row leaves once the provider says so; focus moves on before it does. */
  const markRead = (row: InboxRow, from: HTMLElement) => {
    const panel = from.closest<HTMLElement>("[data-activity-panel]")
    const rows = [
      ...(panel?.querySelectorAll<HTMLElement>("[data-activity-row]") ?? []),
    ]
    const index = rows.findIndex(
      (element) => element.dataset.activityRow === row.key
    )
    ;(
      rows[index + 1] ??
      rows[index - 1] ??
      panel?.querySelector<HTMLElement>("h2")
    )?.focus()
    activity?.markRowRead(row)
  }

  return (
    <div
      className={styles.panel}
      data-activity-panel
      data-activity-settings={view.settings || undefined}
    >
      {view.settings ? (
        <div className={styles.heading}>
          <Button
            className={styles.back}
            variant="ghost"
            size="icon-sm"
            aria-label={copy.backToActivity}
            onClick={() => setView({ settings: false, moved: true })}
          >
            <ChevronLeft />
          </Button>
          <h2 ref={settingsHeading} tabIndex={-1}>
            {copy.settings}
          </h2>
        </div>
      ) : (
        <div className={styles.heading}>
          {onBack ? (
            <span className={styles.held} data-hold="">
              <Button
                className={styles.back}
                variant="ghost"
                size="icon-sm"
                aria-label={dictionary.mobileNavigation.backToAgents}
                onClick={onBack}
              >
                <ChevronLeft data-glyph="leaving" />
                <Settings
                  className={styles.next}
                  data-glyph="arriving"
                  aria-hidden="true"
                />
              </Button>
            </span>
          ) : null}
          <h2 tabIndex={-1} data-mobile-navigator-heading>
            {copy.title}
          </h2>
          {/* Only answering clears a waiting Session, so only unread rows enable
              it. The phone keeps it beside the rows it reads. */}
          {phone ? null : (
            <Button
              className={styles.markAll}
              variant="ghost"
              size="sm"
              disabled={!markable}
              onClick={() => activity?.markAllRead()}
            >
              {copy.markAllRead}
            </Button>
          )}
          <span className={cn(styles.held, styles.heldEnd)} data-hold="end">
            <Button
              ref={settingsButton}
              className={styles.settingsButton}
              variant="ghost"
              size="icon-sm"
              aria-label={copy.settings}
              onClick={
                onOpenSettings ??
                (() => setView({ settings: true, moved: true }))
              }
            >
              <SlidersHorizontal />
            </Button>
          </span>
        </div>
      )}
      <div className={styles.body}>
        {/* Mounted empty, so the arrival is what gets announced. */}
        <p role="status" className="sr-only">
          {announced.text}
        </p>
        {view.settings ? (
          <div className={styles.settings}>
            <ActivitySettings dictionary={dictionary} settings={settings} />
          </div>
        ) : (
          <>
            {activity?.error ? (
              <p role="status" className={styles.explanation}>
                {copy.connectionError}
              </p>
            ) : null}
            {activity && !activity.supported ? (
              <p className={styles.explanation}>{copy.activityUnavailable}</p>
            ) : null}
            {now && groups.length ? (
              groups.map((group, index) => {
                const folded = group.folds && !mutedOpen
                const count = (
                  <span className={styles.groupCount}>{group.rows.length}</span>
                )
                return (
                  <section
                    className={styles.group}
                    key={group.title}
                    aria-labelledby={`${prefix}-${index}`}
                  >
                    <h3 id={`${prefix}-${index}`}>
                      {group.folds ? (
                        <button
                          type="button"
                          className={styles.fold}
                          aria-expanded={!folded}
                          onClick={() => setMutedOpen(folded)}
                        >
                          {group.title} {count}
                          <ChevronRight aria-hidden="true" />
                        </button>
                      ) : (
                        <>
                          {group.title} {count}
                        </>
                      )}
                    </h3>
                    {phone && markable && index === firstUnread ? (
                      <Button
                        className={styles.markAll}
                        variant="ghost"
                        size="sm"
                        onClick={() => activity?.markAllRead()}
                      >
                        {copy.markAllRead}
                      </Button>
                    ) : null}
                    {folded ? null : (
                      <ul className={styles.rows}>
                        {byAgent(group.rows).map((rows) => (
                          <AgentRows
                            // Not the first row's: that one may leave before the rest.
                            key={
                              rows[0]!.state === "waiting"
                                ? rows[0]!.key
                                : rows[0]!.agentId
                            }
                            rows={rows}
                            more={copy.requestMore}
                          >
                            {(row, follows) => (
                              <ActivityRow
                                key={row.key}
                                row={row}
                                follows={follows}
                                iconSize={phone ? 40 : 32}
                                dictionary={dictionary}
                                locale={locale}
                                now={now}
                                onOpen={() => open(row)}
                                onMarkRead={(from) => markRead(row, from)}
                              />
                            )}
                          </AgentRows>
                        ))}
                      </ul>
                    )}
                  </section>
                )
              })
            ) : (
              <div className={styles.empty}>
                {activity?.supported && !activity.error ? (
                  <AgentsAtRest agents={agents} />
                ) : null}
                <p>{copy.emptyTitle}</p>
                <p className={styles.explanation}>{copy.emptyDetail}</p>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}

export function ActivityNotice({
  notice,
  dictionary,
  onOpen,
  onDismiss,
}: {
  notice: ActivityNoticeState | null
  dictionary: Dictionary
  /** Opens the Activity drawer, where the counted Sessions wait. */
  onOpen: () => void
  onDismiss: () => void
}) {
  if (!notice) return null
  const { category, agentName, more } = notice
  return (
    <div className={styles.notice} data-activity-notice="true">
      <p
        role={category === "completion" ? "status" : "alert"}
        aria-atomic="true"
      >
        <Button
          className="h-auto min-h-8 py-1 text-start font-normal whitespace-normal"
          variant="ghost"
          aria-haspopup="dialog"
          onClick={onOpen}
        >
          <span>
            <bdi className={styles.noticeName}>
              {agentName ?? dictionary.productName}
            </bdi>
            {" · "}
            {dictionary.activity[phrases[category]]}
            {more > 0 ? " " : null}
            {more > 0 ? (
              <span className={styles.noticeMore}>
                {dictionary.activity.requestMore.replace(
                  "{count}",
                  String(more)
                )}
              </span>
            ) : null}
          </span>
        </Button>
      </p>
      <Button
        variant="ghost"
        size="icon"
        aria-label={dictionary.activity.dismiss}
        onClick={onDismiss}
      >
        <X />
      </Button>
    </div>
  )
}

/** The one-time offer to turn OS alerts on, banner-style above the conversation. */
export function ActivityAsk({
  dictionary,
  settings,
}: {
  dictionary: Dictionary
  settings?: BrowserSettingsView
}) {
  const copy = dictionary.activity
  const headingId = useId()
  if (!settings?.ask) return null
  // iOS only exposes notifications to an installed app, so there is nothing
  // this browser could be asked for yet.
  const installFirst = settings.iosInstallHint && !("Notification" in window)
  return (
    <section className={styles.ask} aria-labelledby={headingId}>
      <div className={styles.askText}>
        <h2 id={headingId} className={styles.askTitle}>
          {copy.askTitle}
        </h2>
        {installFirst ? (
          <p className={styles.explanation}>{copy.pushIosHint}</p>
        ) : settings.push === "available" ? (
          <p className={styles.explanation}>{copy.askClosed}</p>
        ) : null}
      </div>
      {/* Nothing can be turned on before the install, but the ask must still be
          answerable or it would never leave. */}
      <div className={styles.askActions}>
        {installFirst ? null : (
          <Button size="sm" onClick={settings.onAcceptAsk}>
            {copy.askAccept}
          </Button>
        )}
        <Button variant="ghost" size="sm" onClick={settings.onDeclineAsk}>
          {copy.askDecline}
        </Button>
      </div>
    </section>
  )
}

/**
 * What alerts while AOS is closed actually are for *this* device: what the
 * deployment offers is only one of the conditions, and a line that claims more
 * than the browser will do is worse than no line at all.
 */
function closedAppState(
  copy: Dictionary["activity"],
  settings?: BrowserSettingsView
) {
  if (settings?.iosInstallHint) return copy.pushIosHint
  // A blocked site is shown no notification at all, pushed or not. The master
  // status line above already says how to unblock, so this one only states it.
  if (settings?.status === "denied") return copy.pushBlocked
  switch (settings?.push ?? "not-configured") {
    case "insecure-context":
      return copy.pushInsecure
    case "unsupported":
      return copy.pushUnsupported
    case "not-configured":
      return copy.pushNotConfigured
    case "available":
      return settings?.pushActive ? copy.pushOn : copy.pushNotYet
  }
}

export function ActivitySettings({
  dictionary,
  settings,
}: {
  dictionary: Dictionary
  settings?: BrowserSettingsView
}) {
  const copy = dictionary.activity
  const status = settings?.status ?? "not-configured"
  const unavailable = settings?.coverage === "unavailable"
  const disabled =
    status === "not-configured" ||
    status === "unsupported" ||
    status === "denied" ||
    unavailable
  const explanation = {
    "not-configured": copy.notConfigured,
    unsupported: copy.unsupported,
    denied: copy.permissionDenied,
    granted: copy.permissionGranted,
    // A device that has not been asked yet is described by the ask itself.
    default: undefined,
  }[status]
  const whenClosed = closedAppState(copy, settings)
  return (
    <div className={styles.settingsBody}>
      <label className={styles.setting}>
        <input
          type="checkbox"
          checked={settings?.preferences.enabled ?? false}
          disabled={disabled}
          onChange={(event) => settings?.onEnabledChange(event.target.checked)}
        />
        {copy.browserNotifications}
      </label>
      {explanation ? <p className={styles.explanation}>{explanation}</p> : null}
      {settings?.coverage === "active-session" ? (
        <p className={styles.explanation}>{copy.activeSessionOnly}</p>
      ) : null}
      <p role="status" className={styles.explanation}>
        {copy.whenClosed}: {whenClosed}
      </p>
      {(["completion", "failure", "input"] as const).map((category) => (
        <label className={styles.setting} key={category}>
          <input
            type="checkbox"
            checked={settings?.preferences[category] ?? true}
            disabled={disabled}
            onChange={(event) =>
              settings?.onCategoryChange(category, event.target.checked)
            }
          />
          {copy[category]}
        </label>
      ))}
      <label className={styles.setting}>
        <input
          type="checkbox"
          checked={settings?.preferences.sound ?? true}
          disabled={unavailable}
          onChange={(event) => settings?.onSoundChange(event.target.checked)}
        />
        {copy.sound}
      </label>
      {/* The Home Screen hint is already the line above, so only an installable
          browser adds anything here. */}
      {settings?.installable ? (
        <Button
          className={styles.install}
          variant="outline"
          size="sm"
          onClick={settings.onInstall}
        >
          {copy.install}
        </Button>
      ) : null}
    </div>
  )
}
