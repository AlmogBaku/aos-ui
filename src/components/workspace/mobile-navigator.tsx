"use client"

import type { ThreadListRuntime } from "@assistant-ui/react"
import {
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react"
import { ChevronLeft, ChevronRight, Settings, Settings2 } from "lucide-react"
import { flushSync } from "react-dom"

import { Button } from "@/components/ui/button"
import { attentionLabels, type AttentionLevel } from "@/lib/attention-level"
import { pinnedFirst } from "@/lib/workspace-view-model"
import { cn } from "@/lib/utils"
import type { SessionActionCapabilities } from "@/runtime-adapters/contracts"
import type { WorkspaceAgent, WorkspaceSession } from "./workspace-shell"
import styles from "./mobile-navigator.module.css"
import {
  completesSwipe,
  listenForSwipe,
  PAGE_SLIDE_MS,
  slides,
  changeBar,
  heldControls,
  releaseSlide,
  slidBy,
  slidePage,
  stopSliding,
  TAP_SLIDE,
  type Slide,
  SWIPE_PARALLAX,
} from "./page-swipe"
import {
  AgentSessionHistory,
  type AgentSessionHistoryCopy,
  type AgentSessionHistoryProps,
} from "./agent-session-history"
import type { SessionRowMenuHandlers } from "./session-row-menu"
import { AttentionBadge } from "./attention-badge"
import { isDraftAgentId } from "@/runtime-adapters/draft-agents"
import type { AgentRowCopy } from "./agent-row-label"
import { ActivityPanel } from "./activity"
import { MobileHome } from "./mobile-home"
import {
  AgentRowMenuButton,
  type AgentRowMenuCopy,
  type AgentRowMenuHandlers,
} from "./agent-row-menu"

export type SettingsPage = "server" | "notifications"

export type MobileNavigatorState =
  /** `agentId`: the Agent page left open behind the conversation. */
  | { view: "closed"; agentId?: string }
  | { view: "agents" }
  | { view: "sessions"; agentId: string }
  | { view: "settings" }
  /** One of the app's Settings pages, a level below Settings. */
  | { view: "settingsPage"; page: SettingsPage }
  /** Activity, opened from the first screen and left back to it. */
  | { view: "activity" }
  /** The Agent list, opened from Settings or the Agents footer. */
  | { view: "agentSettings"; from: "agents" | "settings" }

export type MobileNavigatorEvent =
  | { type: "OPEN"; selectedAgentId: string | null }
  | { type: "BROWSE_AGENT"; agentId: string }
  | { type: "OPEN_SETTINGS" }
  | { type: "OPEN_SETTINGS_PAGE"; page: SettingsPage }
  | { type: "OPEN_ACTIVITY" }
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
      // Back leads where the conversation was opened from: its Agent's page,
      // or the first screen.
      return state.view === "closed" &&
        state.agentId &&
        state.agentId === event.selectedAgentId
        ? { view: "sessions", agentId: state.agentId }
        : { view: "agents" }
    case "BROWSE_AGENT":
      return { view: "sessions", agentId: event.agentId }
    case "OPEN_SETTINGS_PAGE":
      return { view: "settingsPage", page: event.page }
    case "OPEN_ACTIVITY":
      return { view: "activity" }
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
      if (state.view === "closed") return state
      return state.view === "sessions"
        ? { view: "closed", agentId: state.agentId }
        : { view: "closed" }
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
  search: string
  newAgent: string
  manageAgents: string
  preferences: string
  agentDetails: string
  noAgents: string
  nothingFound: string
  newSessionWith: string
  holdForMore: string
  agentRow: AgentRowCopy
  agentMenu: AgentRowMenuCopy
}

export type MobileNavigatorProps = {
  state: MobileNavigatorState
  /** The Agents and Sessions have not arrived yet. */
  loading?: boolean
  /** The first screen's title. */
  title: string
  /** Opens Activity from the first screen. */
  bell?: ReactNode
  /** What Activity shows as a page of the navigator. */
  activity?: ComponentProps<typeof ActivityPanel>
  agents: readonly WorkspaceAgent[]
  selectedAgentId: string | null
  activeThreadId: string | null
  sessionsByAgentId: readonly MobileAgentSessionCatalog[]
  threadListRuntime?: ThreadListRuntime
  pagedAgentId?: AgentSessionHistoryProps["pagedAgentId"]
  /** True while any other roster Agent holds an unread Session. */
  /** What the Agents other than the one shown hold for the person. */
  otherAgents?: AttentionLevel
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
  /** The pages Settings leads to. */
  settingsPages?: Record<SettingsPage, { title: string; content: ReactNode }>
  /**
   * The Agent list as a page of the navigator (the iOS app), where Manage
   * Agents opens it instead of calling `onManageAgents`.
   */
  agentSettings?: ReactNode
  preferences?: ReactNode
  onAgentDetails?: (agentId: string) => void
  renderAgentIcon: (agent: WorkspaceAgent, size: number) => ReactNode
  /** What each Agent row's long press offers, the same as the rail's. */
  /** Said over the pages, such as what was just archived, with its Undo. */
  notice?: ReactNode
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
): "BACK_TO_AGENTS" | "LEAVE_AGENT_SETTINGS" | "OPEN_SETTINGS" | null {
  switch (state.view) {
    case "sessions":
    case "settings":
    case "activity":
      return "BACK_TO_AGENTS"
    case "settingsPage":
      return "OPEN_SETTINGS"
    case "agentSettings":
      return "LEAVE_AGENT_SETTINGS"
    default:
      return null
  }
}

/** How far in each page is, so a move knows which page lies on top. */
const PAGE_DEPTH = {
  activity: 1,
  // Opening the drawer is the drawer's own move, not a page's.
  closed: 9,
  agents: 0,
  settings: 1,
  sessions: 1,
  agentSettings: 2,
  settingsPage: 2,
} satisfies Record<MobileNavigatorState["view"], number>

/**
 * The phone's navigator. While it closes it keeps drawing its last page, so
 * the conversation slides over something.
 */
export function MobileNavigator(props: MobileNavigatorProps) {
  const [open, setOpen] = useState<MobileNavigatorState>(
    props.state.view === "closed" ? { view: "agents" } : props.state
  )
  if (props.state.view !== "closed" && props.state !== open)
    setOpen(props.state)
  return props.state.view === "closed" ? (
    <NavigatorPages {...props} state={open} closing />
  ) : (
    <NavigatorPages {...props} />
  )
}

function NavigatorPages({
  state,
  closing = false,
  loading,
  title,
  bell,
  activity,
  agents,
  selectedAgentId,
  activeThreadId,
  sessionsByAgentId,
  threadListRuntime,
  pagedAgentId,
  otherAgents,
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
  settingsPages,
  agentSettings,
  preferences,
  onAgentDetails,
  renderAgentIcon,
  agentMenu,
  className,
  notice,
  onActionError,
  onSearchSessions,
}: MobileNavigatorProps & { closing?: boolean }) {
  const navigatorRef = useRef<HTMLDivElement>(null)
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
    if (browsedAgentUnavailable && !closing) {
      onStateChange({ type: "BROWSED_AGENT_UNAVAILABLE" })
    }
  }, [browsedAgentUnavailable, closing, onStateChange])

  // What a swipe left on the first screen would hold it still in the next
  // slide.
  useLayoutEffect(() => {
    homeRef.current?.removeAttribute("style")
  }, [state])

  useLayoutEffect(() => {
    if (closing) return
    navigatorRef.current
      ?.querySelector<HTMLElement>(
        "[data-mobile-navigator-heading]:not([inert] *)"
      )
      // Its page is still sliding in, and scrolling to it would end the slide.
      ?.focus({ preventScroll: true })
  }, [state, closing])

  // A page one level down slides over the one it came from, which stays as a
  // picture until the slide ends. That page is never a Session list.
  const [shown, setShown] = useState({
    state,
    under: null as typeof state | null,
  })
  if (shown.state !== state)
    setShown({
      state,
      under:
        PAGE_DEPTH[state.view] > PAGE_DEPTH[shown.state.view] && slides()
          ? shown.state
          : null,
    })
  useEffect(() => {
    if (!shown.under) return
    const timer = window.setTimeout(
      () => setShown((current) => ({ ...current, under: null })),
      PAGE_SLIDE_MS
    )
    return () => window.clearTimeout(timer)
  }, [shown.under])

  // On any page with a back button, swiping the same way the drawer opened
  // drags the page off and shows the one it goes back to beneath, as iOS
  // does; released past a third of the width, or flicked, it goes back, else
  // it springs back.
  const backEvent = backEventOf(state)
  const swipeDirection = locale === "he" ? "rtl" : "ltr"
  const pageRef = useRef<HTMLDivElement>(null)
  const underPageRef = useRef<HTMLDivElement>(null)
  const homeRef = useRef<HTMLDivElement>(null)
  const slideBackRef = useRef<() => void>(() => undefined)
  const [backSwiping, setBackSwiping] = useState(false)
  useEffect(() => {
    if (!backEvent) return
    const sign = swipeDirection === "ltr" ? 1 : -1
    let settling: number | undefined
    let start = 0
    const width = () =>
      navigatorRef.current?.clientWidth || window.innerWidth || 1
    const place = (offset: number, slide?: Slide) => {
      if (pageRef.current) {
        slidePage(pageRef.current, sign * offset, slide)
        changeBar(pageRef.current, offset / width(), slide)
      }
      const underPage = underPageRef.current ?? homeRef.current
      if (underPage) {
        slidePage(underPage, sign * (offset - width()) * SWIPE_PARALLAX, slide)
        changeBar(underPage, offset / width(), slide)
      }
    }
    const settle = (back: boolean, slide: Slide) => {
      place(back ? width() : 0, slide)
      settling = window.setTimeout(() => {
        settling = undefined
        setBackSwiping(false)
        // The page wrapper is keyed by view, so the page gone back to starts
        // in place; only a page that stays is handed back.
        // The first screen is one that stays, so it is handed back either way.
        const stay = back
          ? [homeRef.current]
          : [pageRef.current, homeRef.current]
        if (back) flushSync(() => onStateChange({ type: backEvent }))
        for (const page of stay)
          if (page) [page, ...heldControls(page)].forEach(stopSliding)
      }, slide.duration)
    }
    // A tap on Back moves the page as a completed swipe does.
    slideBackRef.current = () => {
      if (settling !== undefined) return
      if (!slides()) return onStateChange({ type: backEvent })
      flushSync(() => setBackSwiping(true))
      place(0)
      // Read once, so the start is laid out before the slide is asked for.
      void pageRef.current?.offsetWidth
      settle(true, TAP_SLIDE)
    }
    const stop = listenForSwipe({
      sign,
      accepts: (target) => Boolean(navigatorRef.current?.contains(target)),
      // At once, so the page beneath is there to be placed by the first move.
      // A finger may catch a page still on its way.
      onClaim: () => {
        const caught = settling !== undefined
        window.clearTimeout(settling)
        settling = undefined
        start = caught && pageRef.current ? slidBy(pageRef.current) : 0
        flushSync(() => setBackSwiping(true))
      },
      onMove: (offset) => place(Math.min(width(), start + offset)),
      onRelease: (moved, velocity) => {
        const offset = Math.min(width(), start + moved)
        const back = completesSwipe(offset, width(), velocity)
        settle(
          back,
          releaseSlide(
            back ? width() - offset : offset,
            back ? velocity : -velocity
          )
        )
      },
    })
    return () => {
      window.clearTimeout(settling)
      stop()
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

  if (browsedAgentUnavailable) return null

  const direction = locale === "he" ? "rtl" : "ltr"

  const renderPage = (view: MobileNavigatorState): ReactNode =>
    view.view === "closed" ? null : view.view === "agents" ? (
      <MobileHome
        loading={loading}
        title={title}
        agents={agents}
        selectedAgentId={selectedAgentId}
        sessionsByAgentId={sessionsByAgentId}
        locale={locale}
        copy={copy}
        availability={availability}
        sessionMenu={sessionMenu}
        agentMenu={agentMenu}
        bell={bell}
        renderAgentIcon={renderAgentIcon}
        onActionError={onActionError}
        onSearch={onSearchSessions}
        onSettings={
          settings ? () => onStateChange({ type: "OPEN_SETTINGS" }) : undefined
        }
        onNewAgent={onNewAgent}
        onOpenAgent={(agentId) => {
          // A draft owns one interview and no Session list, so its face opens
          // that interview, or closes onto the one already selected while the
          // interview has no Session yet.
          if (!isDraftAgentId(agentId))
            return onStateChange({ type: "BROWSE_AGENT", agentId })
          const draftThreadId = draftThreadOf(agentId)
          onStateChange({ type: "DISMISS" })
          if (draftThreadId) onOpenSession(agentId, draftThreadId)
        }}
        onOpenSession={(agentId, sessionId) => {
          onStateChange({ type: "DISMISS" })
          if (sessionId !== activeThreadId) onOpenSession(agentId, sessionId)
        }}
        onCreateSession={(agentId) => {
          onStateChange({ type: "DISMISS" })
          onCreateSession(agentId)
        }}
        footer={
          settings ? undefined : (
            <>
              {agentSettings || onManageAgents ? (
                <Button
                  variant="ghost"
                  className={styles.footerButton}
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
              {preferences}
            </>
          )
        }
      />
    ) : view.view === "activity" ? (
      activity ? (
        <ActivityPanel {...activity} onBack={() => slideBackRef.current()} />
      ) : null
    ) : view.view === "settings" ? (
      <>
        <header className={styles.header}>
          <span className={styles.held} data-hold="">
            <Button
              variant="ghost"
              className={styles.backButton}
              type="button"
              aria-label={copy.backToAgents}
              onClick={() => slideBackRef.current()}
            >
              <BackGlyph />
            </Button>
          </span>
          <h2
            className={styles.settingsHeading}
            tabIndex={-1}
            data-mobile-navigator-heading
          >
            {copy.preferences}
          </h2>
        </header>
        <div className={cn(styles.settings, styles.grouped)}>{settings}</div>
      </>
    ) : view.view === "settingsPage" ? (
      <>
        <header className={styles.header}>
          <span className={styles.held} data-hold="">
            <Button
              variant="ghost"
              className={styles.backButton}
              type="button"
              aria-label={copy.preferences}
              onClick={() => slideBackRef.current()}
            >
              <ChevronLeft aria-hidden="true" />
            </Button>
          </span>
          <h2
            className={styles.settingsHeading}
            tabIndex={-1}
            data-mobile-navigator-heading
          >
            {settingsPages?.[view.page].title}
          </h2>
        </header>
        <div className={cn(styles.settings, styles.grouped)}>
          {settingsPages?.[view.page].content}
        </div>
      </>
    ) : view.view === "agentSettings" ? (
      <>
        <header className={styles.header}>
          <span className={styles.held} data-hold="">
            <Button
              variant="ghost"
              className={styles.backButton}
              type="button"
              aria-label={
                view.from === "settings" ? copy.preferences : copy.backToAgents
              }
              onClick={() => slideBackRef.current()}
            >
              {view.from === "settings" ? (
                <ChevronLeft aria-hidden="true" />
              ) : (
                <BackGlyph />
              )}
            </Button>
          </span>
          <h2
            className={styles.settingsHeading}
            tabIndex={-1}
            data-mobile-navigator-heading
          >
            {copy.agents}
          </h2>
        </header>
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
        otherAgents={otherAgents}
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
        onBack={() => slideBackRef.current()}
        agentMenu={agentMenu?.(browsedAgent!)}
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

  const onHome = state.view === "agents"
  const under =
    backSwiping && backEvent
      ? mobileNavigatorReducer(state, { type: backEvent })
      : shown.under

  return (
    <div
      ref={navigatorRef}
      className={cn(styles.navigator, className)}
      dir={direction}
      data-mobile-navigator
    >
      <div
        className={styles.pageStack}
        data-back-swiping={backSwiping ? "" : undefined}
        data-sliding-in={shown.under ? "" : undefined}
      >
        {/* The first screen stays under every page, so going back to it
            rebuilds nothing and finds it scrolled where it was. */}
        <div
          ref={homeRef}
          className={onHome ? styles.page : styles.underPage}
          inert={!onHome}
          aria-hidden={!onHome || undefined}
          data-covered={
            !onHome && !backSwiping && !shown.under ? "" : undefined
          }
        >
          {renderPage({ view: "agents" })}
        </div>
        {/* A deeper page's own way back shows beneath it while it moves; it
            is only a picture until the move ends. */}
        {under && under.view !== "agents" ? (
          <div
            ref={underPageRef}
            className={styles.underPage}
            inert
            aria-hidden="true"
          >
            {renderPage(under)}
          </div>
        ) : null}
        {onHome ? null : (
          <div key={state.view} ref={pageRef} className={styles.page}>
            {renderPage(state)}
          </div>
        )}
      </div>
      {notice}
    </div>
  )
}

/** Back, for a page over the first screen: as it leaves, that one's Settings. */
function BackGlyph() {
  return (
    <>
      <ChevronLeft data-glyph="leaving" aria-hidden="true" />
      <Settings
        className={styles.nextGlyph}
        data-glyph="arriving"
        aria-hidden="true"
      />
    </>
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
  otherAgents?: AttentionLevel
  query: string
  locale: "en" | "he"
  copy: MobileNavigatorCopy
  availability?: SessionActionCapabilities | null
  sessionMenu?: SessionRowMenuHandlers
  agentMenu?: AgentRowMenuHandlers
  renderAgentIcon: (agent: WorkspaceAgent, size: number) => ReactNode
  onQueryChange: (query: string) => void
  onBack: () => void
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
  otherAgents,
  query,
  locale,
  copy,
  availability,
  sessionMenu,
  renderAgentIcon,
  onQueryChange,
  onBack,
  agentMenu,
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
        <span className={styles.held} data-hold="">
          <Button
            variant="ghost"
            className={styles.backButton}
            type="button"
            aria-label={[
              copy.backToAgents,
              ...(otherAgents?.count
                ? attentionLabels(otherAgents, copy.agentRow)
                : []),
            ].join(", ")}
            onClick={onBack}
          >
            <BackGlyph />
            <AttentionBadge
              level={otherAgents}
              runningLabel={copy.agentRow.running}
            />
          </Button>
        </span>
        <span className={styles.held} data-hold="end">
          <AgentRowMenuButton
            agentId={agent.id}
            label={agent.name}
            locale={locale}
            copy={copy.agentMenu}
            className={styles.iconButton}
            {...agentMenu}
          />
        </span>
      </header>

      <div className={styles.agentIdentity}>
        <span className={styles.portrait}>{renderAgentIcon(agent, 76)}</span>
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
        phone
      />
    </>
  )
}
