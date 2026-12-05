"use client"

import type { ThreadListRuntime } from "@assistant-ui/react"
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type ReactNode,
} from "react"
import {
  ArrowLeft,
  BellOff,
  Bot,
  ChevronRight,
  Plus,
  Search,
  Settings2,
  SlidersHorizontal,
  X,
} from "lucide-react"

import { Button } from "@/components/ui/button"
import { pinnedFirst } from "@/lib/workspace-view-model"
import { cn } from "@/lib/utils"
import type { SessionActionCapabilities } from "@/runtime-adapters/contracts"
import type { WorkspaceAgent, WorkspaceSession } from "./workspace-shell"
import styles from "./mobile-navigator.module.css"
import {
  AgentSessionHistory,
  type AgentSessionHistoryCopy,
  type AgentSessionHistoryProps,
} from "./agent-session-history"
import type { SessionRowMenuHandlers } from "./session-row-menu"
import { UnreadDot } from "./status-dots"
import { isDraftAgentId } from "@/runtime-adapters/draft-agents"
import { AttentionBadge } from "./attention-badge"
import { agentRowLabel, type AgentRowCopy } from "./agent-row-label"
import {
  AgentRowContextMenu,
  type AgentRowMenuCopy,
  type AgentRowMenuHandlers,
} from "./agent-row-menu"

export type MobileNavigatorState =
  | { view: "closed" }
  | { view: "agents" }
  | { view: "sessions"; agentId: string }
  | { view: "settings" }
  /** The Agent list, opened from Settings or the Agents footer. */
  | { view: "agentSettings"; from: "agents" | "settings" }

export type MobileNavigatorEvent =
  | { type: "OPEN"; selectedAgentId: string | null }
  | { type: "BROWSE_AGENT"; agentId: string }
  | { type: "OPEN_SETTINGS" }
  | { type: "OPEN_AGENT_SETTINGS"; from: "agents" | "settings" }
  | { type: "LEAVE_AGENT_SETTINGS" }
  | { type: "BACK_TO_AGENTS" }
  | { type: "DISMISS" }
  | { type: "ENTER_DESKTOP" }
  | { type: "BROWSED_AGENT_UNAVAILABLE" }

export function mobileNavigatorReducer(
  state: MobileNavigatorState,
  event: MobileNavigatorEvent
): MobileNavigatorState {
  switch (event.type) {
    case "OPEN":
      return event.selectedAgentId
        ? { view: "sessions", agentId: event.selectedAgentId }
        : { view: "agents" }
    case "BROWSE_AGENT":
      return { view: "sessions", agentId: event.agentId }
    case "OPEN_SETTINGS":
      return { view: "settings" }
    case "OPEN_AGENT_SETTINGS":
      return { view: "agentSettings", from: event.from }
    case "LEAVE_AGENT_SETTINGS":
      return state.view === "agentSettings" && state.from === "settings"
        ? { view: "settings" }
        : { view: "agents" }
    case "BACK_TO_AGENTS":
    case "BROWSED_AGENT_UNAVAILABLE":
      return { view: "agents" }
    case "DISMISS":
    case "ENTER_DESKTOP":
      return { view: "closed" }
    default:
      return state
  }
}

export type MobileAgentSessionCatalog = {
  agentId: string
  openSessions: readonly WorkspaceSession[]
  historySessions: readonly WorkspaceSession[]
  archivedSessions: readonly WorkspaceSession[]
  lastSelectedThreadId: string | null
}

export type MobileNavigatorCopy = AgentSessionHistoryCopy & {
  agents: string
  sessions: string
  backToAgents: string
  close: string
  searchAgents: string
  newAgent: string
  manageAgents: string
  preferences: string
  agentDetails: string
  noAgents: string
  agentRow: AgentRowCopy
  agentMenu: AgentRowMenuCopy
}

export type MobileNavigatorProps = {
  state: MobileNavigatorState
  agents: readonly WorkspaceAgent[]
  selectedAgentId: string | null
  activeThreadId: string | null
  sessionsByAgentId: readonly MobileAgentSessionCatalog[]
  threadListRuntime?: ThreadListRuntime
  pagedAgentId?: AgentSessionHistoryProps["pagedAgentId"]
  /** True while any other roster Agent holds an unread Session. */
  otherAgentsUnread?: boolean
  locale: "en" | "he"
  copy: MobileNavigatorCopy
  /** Runtime-declared Session actions, or `null` until the runtime answers. */
  availability?: SessionActionCapabilities | null
  sessionMenu?: SessionRowMenuHandlers
  onStateChange: (event: MobileNavigatorEvent) => void
  onOpenSession: (agentId: string, sessionId: string) => void
  onCreateSession: (agentId: string) => void
  onRemoveOpenSession?: (agentId: string, sessionId: string) => void
  onNewAgent?: () => void
  onManageAgents?: () => void
  /**
   * The app's Settings, a destination of the navigator behind its own
   * Settings button (the iOS app); without it, `preferences` sits in the
   * footer instead.
   */
  settings?: ReactNode
  /**
   * The Agent list as a page of the navigator (the iOS app), where Manage
   * Agents opens it instead of calling `onManageAgents`.
   */
  agentSettings?: ReactNode
  preferences?: ReactNode
  onAgentDetails?: (agentId: string) => void
  renderAgentIcon?: (agent: WorkspaceAgent) => ReactNode
  /** What each Agent row's long press offers, the same as the rail's. */
  agentMenu?: (agent: WorkspaceAgent) => AgentRowMenuHandlers
  className?: string
  onActionError?: (error: unknown) => void
  onSearchSessions?: AgentSessionHistoryProps["onSearch"]
}

type SessionSnapshot = {
  agentId: string
  openIds: string[]
  historyIds: string[]
}

function reconcileIds(
  previous: readonly string[],
  current: readonly WorkspaceSession[]
) {
  const currentIds = new Set(current.map(({ sessionId }) => sessionId))
  const stable = previous.filter((id) => currentIds.has(id))
  const known = new Set(stable)
  for (const { sessionId } of current) {
    if (!known.has(sessionId)) {
      stable.push(sessionId)
      known.add(sessionId)
    }
  }
  return stable
}

function orderSessions(
  ids: readonly string[],
  sessions: readonly WorkspaceSession[]
) {
  const byId = new Map(sessions.map((item) => [item.sessionId, item]))
  return ids.flatMap((id) => {
    const item = byId.get(id)
    return item ? [item] : []
  })
}

/**
 * Holding a row's place protects the reader from provider churn, but a pin is
 * the reader's own command, so it takes effect where they can see it: pinned
 * rows lead the open list here exactly as they do everywhere else.
 */
function stableOpenOrder(
  previous: readonly string[],
  current: readonly WorkspaceSession[]
) {
  return pinnedFirst(
    orderSessions(reconcileIds(previous, current), current)
  ).map(({ sessionId }) => sessionId)
}

function useStableSessionSections(
  state: MobileNavigatorState,
  catalog: MobileAgentSessionCatalog | undefined
) {
  const [snapshot, updateSnapshot] = useReducer(
    (
      previous: SessionSnapshot | null,
      next: {
        state: MobileNavigatorState
        catalog: MobileAgentSessionCatalog | undefined
      }
    ): SessionSnapshot | null => {
      if (next.state.view !== "sessions" || !next.catalog) return null
      const enteringAgent = !previous || previous.agentId !== next.state.agentId
      return {
        agentId: next.state.agentId,
        openIds: enteringAgent
          ? next.catalog.openSessions.map(({ sessionId }) => sessionId)
          : stableOpenOrder(previous.openIds, next.catalog.openSessions),
        historyIds: enteringAgent
          ? next.catalog.historySessions.map(({ sessionId }) => sessionId)
          : reconcileIds(previous.historyIds, next.catalog.historySessions),
      }
    },
    { state, catalog },
    ({ state: initialState, catalog: initialCatalog }) =>
      initialState.view === "sessions" && initialCatalog
        ? {
            agentId: initialState.agentId,
            openIds: initialCatalog.openSessions.map(
              ({ sessionId }) => sessionId
            ),
            historyIds: initialCatalog.historySessions.map(
              ({ sessionId }) => sessionId
            ),
          }
        : null
  )

  useEffect(() => {
    updateSnapshot({ state, catalog })
  }, [catalog, state])

  if (state.view !== "sessions" || !catalog) {
    return { openSessions: [], historySessions: [] }
  }

  const effectiveSnapshot =
    snapshot?.agentId === state.agentId
      ? snapshot
      : {
          agentId: state.agentId,
          openIds: catalog.openSessions.map(({ sessionId }) => sessionId),
          historyIds: catalog.historySessions.map(({ sessionId }) => sessionId),
        }

  return {
    openSessions: orderSessions(
      effectiveSnapshot.openIds,
      catalog.openSessions
    ),
    historySessions: orderSessions(
      effectiveSnapshot.historyIds,
      catalog.historySessions
    ),
  }
}

/** The event a page's back button sends; the Agent list has no back. */
function backEventOf(
  state: MobileNavigatorState
): "BACK_TO_AGENTS" | "LEAVE_AGENT_SETTINGS" | null {
  switch (state.view) {
    case "sessions":
    case "settings":
      return "BACK_TO_AGENTS"
    case "agentSettings":
      return "LEAVE_AGENT_SETTINGS"
    default:
      return null
  }
}

/** How far a finger travels before the swipe is read as sideways or not. */
const BACK_SWIPE_CLAIM_DISTANCE = 10
/** The share of the width past which a released swipe goes back. */
const BACK_SWIPE_COMPLETE_SHARE = 0.35
/** A flick toward the end goes back however short it was, in px per ms. */
const BACK_SWIPE_FLICK_VELOCITY = 0.5
const BACK_SWIPE_SETTLE_MS = 250
/** The page beneath starts this share of the width toward the start edge. */
const BACK_SWIPE_PARALLAX = 0.3

/**
 * A back swipe is a mostly horizontal movement toward the inline end: to the
 * right in English, to the left in Hebrew, the same way the drawer opened.
 * It waits until the finger has moved far enough to tell.
 */
function readBackSwipe(
  dx: number,
  dy: number,
  direction: "ltr" | "rtl"
): "wait" | "claim" | "ignore" {
  if (Math.hypot(dx, dy) < BACK_SWIPE_CLAIM_DISTANCE) return "wait"
  const toward = direction === "ltr" ? dx : -dx
  return toward > 0 && toward > Math.abs(dy) * 2 ? "claim" : "ignore"
}

/** A released back swipe goes back past a third of the width or on a flick. */
export function completesBackSwipe(
  offset: number,
  width: number,
  velocity: number
): boolean {
  return (
    offset > width * BACK_SWIPE_COMPLETE_SHARE ||
    (offset > 0 && velocity > BACK_SWIPE_FLICK_VELOCITY)
  )
}

function normalizeSearch(value: string, locale: "en" | "he") {
  return value.trim().toLocaleLowerCase(locale)
}

export function MobileNavigator({
  state,
  agents,
  selectedAgentId,
  activeThreadId,
  sessionsByAgentId,
  threadListRuntime,
  pagedAgentId,
  otherAgentsUnread = false,
  locale,
  copy,
  availability,
  sessionMenu,
  onStateChange,
  onOpenSession,
  onCreateSession,
  onRemoveOpenSession,
  onNewAgent,
  onManageAgents,
  settings,
  agentSettings,
  preferences,
  onAgentDetails,
  renderAgentIcon,
  agentMenu,
  className,
  onActionError,
  onSearchSessions,
}: MobileNavigatorProps) {
  const navigatorRef = useRef<HTMLDivElement>(null)
  const [agentQuery, setAgentQuery] = useState("")
  const [sessionQueries, setSessionQueries] = useState<Record<string, string>>(
    {}
  )

  const catalog =
    state.view === "sessions"
      ? sessionsByAgentId.find(({ agentId }) => agentId === state.agentId)
      : undefined
  const browsedAgent =
    state.view === "sessions"
      ? agents.find(({ id }) => id === state.agentId)
      : undefined
  const stableSections = useStableSessionSections(state, catalog)
  const browsedAgentUnavailable =
    state.view === "sessions" && (!browsedAgent || !catalog)

  useEffect(() => {
    if (browsedAgentUnavailable) {
      onStateChange({ type: "BROWSED_AGENT_UNAVAILABLE" })
    }
  }, [browsedAgentUnavailable, onStateChange])

  useLayoutEffect(() => {
    if (state.view === "closed") return
    navigatorRef.current
      ?.querySelector<HTMLElement>(
        "[data-mobile-navigator-heading]:not([inert] *)"
      )
      ?.focus()
  }, [state])

  // On any page with a back button, swiping the same way the drawer opened
  // drags the page off and shows the one it goes back to beneath, as iOS
  // does; released past a third of the width, or flicked, it goes back, else
  // it springs back. The drawer claims a sideways move with a capturing
  // document listener, so this listens on the window, which captures first,
  // and keeps a claimed swipe from the drawer and from scrolling.
  const backEvent = backEventOf(state)
  const swipeDirection = locale === "he" ? "rtl" : "ltr"
  const pageRef = useRef<HTMLDivElement>(null)
  const underPageRef = useRef<HTMLDivElement>(null)
  const [backSwiping, setBackSwiping] = useState(false)
  useEffect(() => {
    if (!backEvent) return
    const sign = swipeDirection === "ltr" ? 1 : -1
    let gesture: {
      x: number
      y: number
      target: EventTarget
      dragging: boolean
      offset: number
      time: number
      velocity: number
    } | null = null
    let settling: number | undefined
    // A claimed swipe stops its moves at the window, so a row waiting for a
    // long press never sees the finger move; a touchcancel sent to where the
    // touch began ends that wait, and this listener lets its own one pass.
    let cancellingTouch = false
    const cancelTouch = (target: EventTarget) => {
      if (typeof TouchEvent !== "function") return
      cancellingTouch = true
      try {
        target.dispatchEvent(
          new TouchEvent("touchcancel", { bubbles: true, cancelable: false })
        )
      } finally {
        cancellingTouch = false
      }
    }
    const width = () =>
      navigatorRef.current?.clientWidth || window.innerWidth || 1
    const place = (offset: number, animate: boolean) => {
      const transition = animate
        ? `transform ${BACK_SWIPE_SETTLE_MS}ms cubic-bezier(0.2, 0.8, 0.2, 1)`
        : ""
      const page = pageRef.current
      if (page) {
        page.style.transition = transition
        page.style.transform = offset ? `translateX(${sign * offset}px)` : ""
      }
      const underPage = underPageRef.current
      if (underPage) {
        underPage.style.transition = transition
        underPage.style.transform = `translateX(${
          sign * (offset - width()) * BACK_SWIPE_PARALLAX
        }px)`
      }
    }
    const onStart = (event: TouchEvent) => {
      const touch = event.touches[0]
      const target = event.target instanceof Node ? event.target : null
      const inside = target && navigatorRef.current?.contains(target)
      gesture =
        settling === undefined && inside && event.touches.length === 1 && touch
          ? {
              target,
              x: touch.clientX,
              y: touch.clientY,
              dragging: false,
              offset: 0,
              time: event.timeStamp,
              velocity: 0,
            }
          : null
    }
    const onMove = (event: TouchEvent) => {
      const touch = event.touches[0]
      if (!gesture || !touch) return
      const dx = touch.clientX - gesture.x
      if (!gesture.dragging) {
        const reading = readBackSwipe(
          dx,
          touch.clientY - gesture.y,
          swipeDirection
        )
        if (reading === "wait") return
        if (reading === "ignore") {
          gesture = null
          return
        }
        gesture.dragging = true
        cancelTouch(gesture.target)
        setBackSwiping(true)
      }
      event.preventDefault()
      event.stopPropagation()
      const offset = Math.max(0, sign * dx)
      gesture.velocity =
        (offset - gesture.offset) / Math.max(1, event.timeStamp - gesture.time)
      gesture.offset = offset
      gesture.time = event.timeStamp
      place(offset, false)
    }
    const onEnd = (event: TouchEvent) => {
      if (cancellingTouch) return
      const released = gesture
      gesture = null
      if (!released?.dragging) return
      event.stopPropagation()
      const back = completesBackSwipe(
        released.offset,
        width(),
        released.velocity
      )
      const animate = !window.matchMedia?.("(prefers-reduced-motion: reduce)")
        .matches
      place(back ? width() : 0, animate)
      settling = window.setTimeout(
        () => {
          settling = undefined
          setBackSwiping(false)
          // The page wrapper is keyed by view, so the page gone back to
          // starts in place; only a page that stays needs its offset cleared.
          if (back) onStateChange({ type: backEvent })
          else place(0, false)
        },
        animate ? BACK_SWIPE_SETTLE_MS : 0
      )
    }
    const options = { capture: true, passive: false }
    window.addEventListener("touchstart", onStart, options)
    window.addEventListener("touchmove", onMove, options)
    window.addEventListener("touchend", onEnd, options)
    window.addEventListener("touchcancel", onEnd, options)
    return () => {
      window.clearTimeout(settling)
      window.removeEventListener("touchstart", onStart, options)
      window.removeEventListener("touchmove", onMove, options)
      window.removeEventListener("touchend", onEnd, options)
      window.removeEventListener("touchcancel", onEnd, options)
    }
  }, [backEvent, swipeDirection, onStateChange])

  /** A draft owns one interview Session, so its row selects that Session. */
  const draftThreadOf = (agentId: string) => {
    if (!isDraftAgentId(agentId)) return undefined
    const entry = sessionsByAgentId.find((item) => item.agentId === agentId)
    return (
      entry?.openSessions[0]?.sessionId ?? entry?.historySessions[0]?.sessionId
    )
  }

  const normalizedAgentQuery = normalizeSearch(agentQuery, locale)
  const visibleAgents = useMemo(
    () =>
      agents.filter((agent) => {
        if (!normalizedAgentQuery) return true
        return normalizeSearch(
          `${agent.name} ${agent.description ?? ""}`,
          locale
        ).includes(normalizedAgentQuery)
      }),
    [agents, locale, normalizedAgentQuery]
  )

  if (state.view === "closed") return null

  if (browsedAgentUnavailable) return null

  const direction = locale === "he" ? "rtl" : "ltr"

  const renderPage = (view: MobileNavigatorState): ReactNode =>
    view.view === "closed" ? null : view.view === "agents" ? (
      <>
        <header className={styles.header}>
          <h2 tabIndex={-1} data-mobile-navigator-heading>
            {copy.agents}
          </h2>
          <Button
            variant="ghost"
            className={styles.iconButton}
            type="button"
            aria-label={copy.close}
            onClick={() => onStateChange({ type: "DISMISS" })}
          >
            <X />
          </Button>
        </header>
        <div className={styles.searchRow}>
          <label className={styles.searchField}>
            <Search aria-hidden="true" />
            <span className={styles.srOnly}>{copy.searchAgents}</span>
            <input
              type="search"
              aria-label={copy.searchAgents}
              placeholder={copy.searchAgents}
              value={agentQuery}
              onChange={(event) => setAgentQuery(event.currentTarget.value)}
            />
          </label>
          {onNewAgent ? (
            <Button
              variant="ghost"
              className={styles.iconButton}
              type="button"
              aria-label={copy.newAgent}
              title={copy.newAgent}
              onClick={onNewAgent}
            >
              <Plus aria-hidden="true" />
            </Button>
          ) : null}
        </div>
        <nav className={styles.list} aria-label={copy.agents}>
          {visibleAgents.length ? (
            visibleAgents.map((agent) => {
              const selected = agent.id === selectedAgentId
              return (
                <AgentRowContextMenu
                  key={agent.id}
                  agentId={agent.id}
                  locale={locale}
                  copy={copy.agentMenu}
                  {...agentMenu?.(agent)}
                >
                  <button
                    type="button"
                    className={styles.navigationRow}
                    aria-label={agentRowLabel(agent, selected, copy.agentRow)}
                    aria-current={selected ? "true" : undefined}
                    onClick={() => {
                      // A draft owns one interview and no Session list, so its
                      // row opens that interview, or closes onto the row it
                      // already selected while the interview has no Session yet.
                      if (isDraftAgentId(agent.id)) {
                        const draftThreadId = draftThreadOf(agent.id)
                        onStateChange({ type: "DISMISS" })
                        if (draftThreadId)
                          onOpenSession(agent.id, draftThreadId)
                        return
                      }
                      onStateChange({
                        type: "BROWSE_AGENT",
                        agentId: agent.id,
                      })
                    }}
                  >
                    <span className={styles.agentIcon}>
                      {renderAgentIcon?.(agent) ?? (
                        <Bot aria-hidden="true" size={20} />
                      )}
                      <AttentionBadge
                        level={agent.attention}
                        runningLabel={copy.agentRow.running}
                        muted={agent.muted}
                      />
                    </span>
                    <span className={styles.rowText}>
                      <span className={styles.rowTitleLine}>
                        <bdi className={styles.rowTitle}>{agent.name}</bdi>
                        {agent.muted ? (
                          <BellOff
                            className={styles.mutedMark}
                            aria-hidden="true"
                          />
                        ) : null}
                      </span>
                      {agent.description ? (
                        <bdi className={styles.rowDescription}>
                          {agent.description}
                        </bdi>
                      ) : null}
                    </span>
                    <ChevronRight
                      className={styles.chevron}
                      aria-hidden="true"
                    />
                  </button>
                </AgentRowContextMenu>
              )
            })
          ) : (
            <p className={styles.empty}>{copy.noAgents}</p>
          )}
        </nav>
        <footer className={styles.footer}>
          {/* With a Settings page (the iPhone app), Manage Agents lives
                inside it, so the footer offers only Settings. */}
          {!settings && (agentSettings || onManageAgents) ? (
            <Button
              variant="ghost"
              onClick={
                agentSettings
                  ? () =>
                      onStateChange({
                        type: "OPEN_AGENT_SETTINGS",
                        from: "agents",
                      })
                  : onManageAgents
              }
            >
              <Settings2 data-icon="inline-start" />
              {copy.manageAgents}
            </Button>
          ) : null}
          {settings ? (
            <Button
              variant="ghost"
              onClick={() => onStateChange({ type: "OPEN_SETTINGS" })}
            >
              <SlidersHorizontal data-icon="inline-start" />
              {copy.preferences}
            </Button>
          ) : (
            preferences
          )}
        </footer>
      </>
    ) : view.view === "settings" ? (
      <>
        <header className={styles.header}>
          <Button
            variant="ghost"
            className={styles.backButton}
            type="button"
            aria-label={copy.backToAgents}
            onClick={() => onStateChange({ type: "BACK_TO_AGENTS" })}
          >
            <ArrowLeft aria-hidden="true" />
            <span>{copy.agents}</span>
          </Button>
          <Button
            variant="ghost"
            className={styles.iconButton}
            type="button"
            aria-label={copy.close}
            onClick={() => onStateChange({ type: "DISMISS" })}
          >
            <X />
          </Button>
        </header>
        <h2
          className={styles.settingsHeading}
          tabIndex={-1}
          data-mobile-navigator-heading
        >
          {copy.preferences}
        </h2>
        <div className={styles.settings}>{settings}</div>
      </>
    ) : view.view === "agentSettings" ? (
      <>
        <header className={styles.header}>
          <Button
            variant="ghost"
            className={styles.backButton}
            type="button"
            aria-label={
              view.from === "settings" ? copy.preferences : copy.backToAgents
            }
            onClick={() => onStateChange({ type: "LEAVE_AGENT_SETTINGS" })}
          >
            <ArrowLeft aria-hidden="true" />
            <span>
              {view.from === "settings" ? copy.preferences : copy.agents}
            </span>
          </Button>
          <Button
            variant="ghost"
            className={styles.iconButton}
            type="button"
            aria-label={copy.close}
            onClick={() => onStateChange({ type: "DISMISS" })}
          >
            <X />
          </Button>
        </header>
        <h2
          className={styles.settingsHeading}
          tabIndex={-1}
          data-mobile-navigator-heading
        >
          {copy.manageAgents}
        </h2>
        <div className={styles.settings}>{agentSettings}</div>
      </>
    ) : (
      <SessionsView
        agent={browsedAgent!}
        threadListRuntime={threadListRuntime}
        pagedAgentId={pagedAgentId}
        activeThreadId={activeThreadId}
        lastSelectedThreadId={catalog!.lastSelectedThreadId}
        openSessions={stableSections.openSessions}
        historySessions={stableSections.historySessions}
        archivedSessions={catalog!.archivedSessions}
        otherAgentsUnread={otherAgentsUnread}
        query={sessionQueries[view.agentId] ?? ""}
        locale={locale}
        copy={copy}
        availability={availability}
        sessionMenu={sessionMenu}
        renderAgentIcon={renderAgentIcon}
        onQueryChange={(query) =>
          setSessionQueries((current) => ({
            ...current,
            [view.agentId]: query,
          }))
        }
        onBack={() => onStateChange({ type: "BACK_TO_AGENTS" })}
        onDismiss={() => onStateChange({ type: "DISMISS" })}
        onOpenSession={(sessionId) => {
          onStateChange({ type: "DISMISS" })
          if (sessionId !== activeThreadId) {
            onOpenSession(view.agentId, sessionId)
          }
        }}
        onCreateSession={() => {
          onStateChange({ type: "DISMISS" })
          onCreateSession(view.agentId)
        }}
        onRemoveOpenSession={
          onRemoveOpenSession
            ? (sessionId) => {
                onStateChange({ type: "DISMISS" })
                onRemoveOpenSession(view.agentId, sessionId)
              }
            : undefined
        }
        onAgentDetails={
          onAgentDetails ? () => onAgentDetails(view.agentId) : undefined
        }
        onActionError={onActionError}
        onSearchSessions={onSearchSessions}
      />
    )

  const page = renderPage(state)

  return (
    <div
      ref={navigatorRef}
      className={cn(styles.navigator, className)}
      dir={direction}
      data-mobile-navigator
    >
      {backEvent ? (
        <div
          className={styles.pageStack}
          data-back-swiping={backSwiping ? "" : undefined}
        >
          {/* While a back swipe drags the page off, the page it goes back
              to shows beneath; it is only a picture until the swipe ends. */}
          {backSwiping ? (
            <div
              ref={underPageRef}
              className={styles.underPage}
              inert
              aria-hidden="true"
            >
              {renderPage(mobileNavigatorReducer(state, { type: backEvent }))}
            </div>
          ) : null}
          <div key={state.view} ref={pageRef} className={styles.page}>
            {page}
          </div>
        </div>
      ) : (
        page
      )}
    </div>
  )
}

type SessionsViewProps = {
  agent: WorkspaceAgent
  threadListRuntime?: ThreadListRuntime
  pagedAgentId?: AgentSessionHistoryProps["pagedAgentId"]
  activeThreadId: string | null
  lastSelectedThreadId: string | null
  openSessions: readonly WorkspaceSession[]
  historySessions: readonly WorkspaceSession[]
  archivedSessions: readonly WorkspaceSession[]
  otherAgentsUnread: boolean
  query: string
  locale: "en" | "he"
  copy: MobileNavigatorCopy
  availability?: SessionActionCapabilities | null
  sessionMenu?: SessionRowMenuHandlers
  renderAgentIcon?: (agent: WorkspaceAgent) => ReactNode
  onQueryChange: (query: string) => void
  onBack: () => void
  onDismiss: () => void
  onOpenSession: (sessionId: string) => void
  onCreateSession: () => void
  onRemoveOpenSession?: (sessionId: string) => void
  onAgentDetails?: () => void
  onActionError?: (error: unknown) => void
  onSearchSessions?: AgentSessionHistoryProps["onSearch"]
}

function SessionsView({
  agent,
  threadListRuntime,
  pagedAgentId,
  activeThreadId,
  lastSelectedThreadId,
  openSessions,
  historySessions,
  archivedSessions,
  otherAgentsUnread,
  query,
  locale,
  copy,
  availability,
  sessionMenu,
  renderAgentIcon,
  onQueryChange,
  onBack,
  onDismiss,
  onOpenSession,
  onCreateSession,
  onRemoveOpenSession,
  onAgentDetails,
  onActionError,
  onSearchSessions,
}: SessionsViewProps) {
  return (
    <>
      <header className={styles.header}>
        <Button
          variant="ghost"
          className={styles.backButton}
          type="button"
          aria-label={[
            copy.backToAgents,
            otherAgentsUnread ? copy.unread : null,
          ]
            .filter(Boolean)
            .join(", ")}
          onClick={onBack}
        >
          <ArrowLeft aria-hidden="true" />
          {otherAgentsUnread ? <UnreadDot label={copy.unread} /> : null}
          <span>{copy.agents}</span>
        </Button>
        <Button
          variant="ghost"
          className={styles.iconButton}
          type="button"
          aria-label={copy.close}
          onClick={onDismiss}
        >
          <X />
        </Button>
      </header>

      <div className={styles.agentIdentity}>
        <span className={styles.agentIcon}>
          {renderAgentIcon?.(agent) ?? <Bot aria-hidden="true" size={20} />}
        </span>
        <span className={styles.rowText}>
          <h2 tabIndex={-1} data-mobile-navigator-heading>
            <bdi>{agent.name}</bdi>
          </h2>
          {agent.description ? <bdi>{agent.description}</bdi> : null}
        </span>
        {onAgentDetails ? (
          <Button
            variant="ghost"
            className={styles.iconButton}
            aria-label={copy.agentDetails}
            onClick={onAgentDetails}
          >
            <ChevronRight aria-hidden="true" />
          </Button>
        ) : null}
      </div>

      <AgentSessionHistory
        navigation={{
          agentId: agent.id,
          openSessions,
          historySessions,
          archivedSessions,
          lastSelectedThreadId,
        }}
        activeThreadId={activeThreadId}
        locale={locale}
        copy={copy}
        query={query}
        availability={availability}
        sessionMenu={sessionMenu}
        onQueryChange={onQueryChange}
        onOpenSession={(_agentId, sessionId) => onOpenSession(sessionId)}
        onCreateSession={() => onCreateSession()}
        onRemoveOpenSession={
          onRemoveOpenSession
            ? (_agentId, sessionId) => onRemoveOpenSession(sessionId)
            : undefined
        }
        threadListRuntime={threadListRuntime}
        pagedAgentId={pagedAgentId}
        onActionError={onActionError}
        onSearch={onSearchSessions}
      />
    </>
  )
}
