"use client"

import {
  ThreadListPrimitive,
  type ThreadListRuntime,
} from "@assistant-ui/react"
import { Drawer } from "@base-ui/react/drawer"
import {
  BellOff,
  ChevronLeft,
  Ellipsis,
  Menu,
  PanelRightClose,
  PanelRightOpen,
  Pin,
  Plus,
  Settings,
  Settings2,
  SlidersHorizontal,
  X,
} from "lucide-react"
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  type ReactNode,
} from "react"
import { flushSync } from "react-dom"

import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { SystemNotice } from "@/components/ui/system-notice"
import { getLocaleDirection, type Locale } from "@/lib/i18n/config"
import type { Dictionary } from "@/lib/i18n/dictionary"
import { cn } from "@/lib/utils"
import { isSessionUnread } from "@/lib/workspace-view-model"
import type {
  SessionActionCapabilities,
  SessionPlatform,
  TailnetState,
} from "@/runtime-adapters/contracts"

import {
  AgentRowContextMenu,
  agentRowMenuCopy,
  type AgentRowMenuHandlers,
} from "./agent-row-menu"
import { WorkspacePreferences } from "./workspace-preferences"
import { TailnetNotice } from "./tailnet-notice"
import {
  completesSwipe,
  listenForSwipe,
  scrollsSideways,
  slides,
  changeBar,
  heldControls,
  releaseSlide,
  slidBy,
  slidePage,
  slideTo,
  stopSliding,
  TAP_SLIDE,
  type Slide,
  SWIPE_PARALLAX,
  SWIPE_SHADE,
} from "./page-swipe"
import styles from "./workspace-shell.module.css"
import { currentHost } from "@/host"
import {
  SessionRowContextMenu,
  SessionRowMenuButton,
  sessionRowMenuCopy,
  withSessionLinks,
  type SessionRowMenuHandlers,
} from "./session-row-menu"
import { SessionRenameDialog } from "./session-rename-dialog"
import { SessionDeleteDialog } from "./session-delete-dialog"
import { MobileSessionMenu } from "./mobile-session-menu"
import { neighborAfterClose } from "./session-tab-undo"
import {
  ActivityAsk,
  ActivityBell,
  ActivityNotice,
  ActivityPanel,
  type BrowserSettingsView,
} from "./activity"
import type { ActivityView } from "./use-activity-coordinator"
import type { WorkspaceSurfaceRequests } from "@/components/assistant-ui/surface-requests"
import type { WorkspaceCommand } from "./workspace-commands"
import { WorkspaceKeyboard } from "@/components/keyboard/workspace-keyboard"
import {
  MobileNavigator,
  mobileNavigatorReducer,
  type MobileAgentSessionCatalog,
  type MobileNavigatorCopy,
  type SettingsPage,
} from "./mobile-navigator"
import type { AgentSessionNavigation } from "./workspace-navigation-catalog"
import {
  AgentSessionHistory,
  type AgentSessionHistoryProps,
} from "./agent-session-history"
import { SessionPlatformIcon } from "./session-platform-icon"
import {
  SessionThreadListItem,
  SessionThreadListTitle,
  SessionThreadListTrigger,
} from "./session-thread-list-item"
import { RowIndicators, StatusDot } from "./status-dots"
import { useRestHint } from "./use-rest-hint"
import { WorkspaceAgentTile } from "./workspace-agent-tile"
import { AttentionBadge } from "./attention-badge"
import { agentRowCopy, agentRowLabel } from "./agent-row-label"
import { OpenAppSettingsContext } from "./workspace-status-notice"
import {
  attentionLevel,
  combineAttention,
  type AttentionLevel,
} from "@/lib/attention-level"
import { draftSessionId } from "@/runtime-adapters/draft-agents"

/** The iOS app's Settings, loaded only inside the app. */
const AppSettings = lazy(() =>
  import("@/app/app-settings").then(({ AppSettings }) => ({
    default: AppSettings,
  }))
)
const AppServerSettings = lazy(() =>
  import("@/app/app-settings").then(({ AppServerSettings }) => ({
    default: AppServerSettings,
  }))
)
const AppNotificationsPage = lazy(() =>
  import("@/app/app-settings").then(({ AppNotificationsPage }) => ({
    default: AppNotificationsPage,
  }))
)

export type WorkspaceAgentStatus =
  | "idle"
  | "active"
  | "running"
  | "attention"
  | "unknown"
export type WorkspaceSessionStatus =
  | "idle"
  | "running"
  | "waiting-for-input"
  | "failed"
  | "unknown"

type WorkspaceAgentBase = {
  visibility?: "visible" | "hidden"
  role?: "creator"
  id: string
  name: string
  description?: string
  status?: WorkspaceAgentStatus
  /** Provider unread state aggregated from this Agent's Sessions. */
  unread?: boolean
  /** The icon token `resolveAgentIcons` chose for this Agent. */
  avatar?: string
  /** What this Agent's Sessions hold for the operator, for its tile badge. */
  attention?: AttentionLevel
  /** The operator silenced this Agent's notifications. */
  muted?: true
  /** Whether the runtime can store a mute for this Agent. */
  muteEditable?: boolean
}

export type WorkspaceAgent = WorkspaceAgentBase & { kind?: "ready" }

export type WorkspaceSession = {
  sessionId: string
  title: string
  status: WorkspaceSessionStatus
  updatedAt: string
  unread?: boolean
  /** Provider archival state; absent until a provider read reports it. */
  archived?: boolean
  /** Provider pin; absent when the runtime does not track it. */
  pinned?: boolean
  /** External platform the Session came from; absent for AOS-native Sessions. */
  platform?: SessionPlatform
  canClose?: boolean
}

export type WorkspaceActionResult = void | Promise<unknown>

export type WorkspaceShellProps = {
  activity?: ActivityView
  browserSettings?: BrowserSettingsView
  locale: Locale
  dictionary: Dictionary
  agents: readonly WorkspaceAgent[]
  agentCreatorId?: string
  openSessions: readonly WorkspaceSession[]
  olderSessions: readonly WorkspaceSession[]
  navigationCatalog?: ReadonlyMap<string, AgentSessionNavigation>
  threadListRuntime?: ThreadListRuntime
  /**
   * The Agent whose catalog the thread list pages, on a runtime that pages one
   * Agent at a time; only that Agent's History offers "Load more".
   */
  pagedAgentId?: string
  /** The Agent the phone navigator lists Sessions for, or `null` once it lists none. */
  onBrowseAgent?: (agentId: string | null) => void
  /** The Agents and Sessions have not arrived yet. */
  catalogLoading?: boolean
  selectedAgentId: string | null
  activeThreadId: string | null
  environmentLabel?: string
  agentBuilderAvailable?: boolean
  /** What AOS owes the operator about an Agent the creator just made. */
  creatorNotice?: string
  /** The gateway's Tailscale node, on an operator surface that reports it. */
  tailnet?: TailnetState
  /** The selected Agent is an unfinished interview, not a provider Agent. */
  selectedAgentIsDraft?: boolean
  onSelectAgent: (agentId: string) => WorkspaceActionResult
  /**
   * A hint that the operator may pick the Agent soon: the pointer rests on its
   * row in the Agent list, or focus stays there. Absent, nothing is hinted.
   */
  onPrepareAgent?: (agentId: string) => void
  /** Absent when the runtime cannot change Agent visibility. */
  onHideAgent?: (agentId: string) => WorkspaceActionResult
  /** Absent when the runtime cannot update Agents; per Agent, `muteEditable`. */
  onSetAgentMuted?: (agentId: string, muted: boolean) => WorkspaceActionResult
  onDiscardDraft?: (agentId: string) => WorkspaceActionResult
  /** `agentId` names the owner of a Session the catalog has not loaded. */
  onOpenSession: (sessionId: string, agentId?: string) => WorkspaceActionResult
  onCloseSession: (sessionId: string, agentId?: string) => WorkspaceActionResult
  onCreateSession: (agentId: string) => WorkspaceActionResult
  onRenameSession?: (sessionId: string, title: string) => WorkspaceActionResult
  onSetSessionPinned?: (
    sessionId: string,
    pinned: boolean
  ) => WorkspaceActionResult
  onSetSessionUnread?: (
    sessionId: string,
    unread: boolean
  ) => WorkspaceActionResult
  onArchiveSession?: (sessionId: string) => WorkspaceActionResult
  onUnarchiveSession?: (sessionId: string) => WorkspaceActionResult
  /** Absent where the runtime does not fork Sessions. */
  onForkSession?: (sessionId: string) => WorkspaceActionResult
  onDeleteSession?: (sessionId: string) => WorkspaceActionResult
  /** Runtime-declared Session actions, or `null` until the runtime answers. */
  sessionActions?: SessionActionCapabilities | null
  onOpenAgentBuilder: () => WorkspaceActionResult
  onManageAgents?: () => void
  /**
   * The Agent list, for the iOS app's navigator to show as a page of its
   * own instead of the Manage Agents dialog.
   */
  agentSettings?: ReactNode
  onConversationObscuredChange?: (obscured: boolean) => void
  agentFocusRequest?: { agentId: string; nonce: number } | null
  /**
   * Each new value closes the phone navigator and Activity, so a Session
   * opened from outside them, such as from a notification, is in view.
   */
  conversationRevealRequest?: number
  onActionError?: (error: unknown) => void
  /** The last action that can be taken back, for as long as it can. */
  tabUndo?: {
    kind: "closed" | "archived" | "hidden"
    title: string
    onUndo: () => WorkspaceActionResult
  } | null
  artifactOutputs?: ReactNode
  sidePanel?: ReactNode
  sidePanelOpen?: boolean
  sidePanelLabel?: string
  onCloseSidePanel?: () => void
  conversationHeader?: ReactNode
  navigationHidden?: boolean
  /** The provider's Session search; absent, the search box filters titles. */
  onSearchSessions?: AgentSessionHistoryProps["onSearch"]
  /** The workspace's slash commands, which the palette also offers. */
  commands?: readonly WorkspaceCommand[] | undefined
  /** Requests from a command to open the palette or close the active tab. */
  surface?: WorkspaceSurfaceRequests | undefined
  children: ReactNode
}

export type WorkspaceConversationShellProps = Pick<
  WorkspaceShellProps,
  | "locale"
  | "dictionary"
  | "sidePanel"
  | "sidePanelOpen"
  | "sidePanelLabel"
  | "onCloseSidePanel"
  | "children"
> & {
  header: ReactNode
}

const noWorkspaceAction = () => undefined
const noAttention = attentionLevel([])

export function WorkspaceConversationShell({
  header,
  ...props
}: WorkspaceConversationShellProps) {
  return (
    <WorkspaceShell
      {...props}
      agents={[]}
      openSessions={[]}
      olderSessions={[]}
      selectedAgentId={null}
      activeThreadId={null}
      onSelectAgent={noWorkspaceAction}
      onOpenSession={noWorkspaceAction}
      onCloseSession={noWorkspaceAction}
      onCreateSession={noWorkspaceAction}
      onOpenAgentBuilder={noWorkspaceAction}
      conversationHeader={header}
      navigationHidden
    />
  )
}

const inspectorPreferenceKey = "aos_ui:workspace:inspector-open"
const inspectorPreferenceEvent = "aos_ui:inspector-preference-change"
const artifactWidthPreferenceKey = "aos_ui:workspace:artifact-width"
const artifactWidthMin = 320
const noNavigation: ReadonlyMap<string, AgentSessionNavigation> = new Map()
const artifactConversationWidthMin = 320
const artifactWidthMaxRatio = 0.8
const artifactWidthStep = 16
const artifactWidthDefault = 416

function getArtifactWidthBounds(shellWidth: number, navigationWidth: number) {
  if (shellWidth <= 0) {
    return { min: artifactWidthMin, max: artifactWidthMin }
  }
  const usableWidth = Math.max(0, shellWidth - navigationWidth)
  const proportionalMax = usableWidth * artifactWidthMaxRatio
  const conversationSafeMax = usableWidth - artifactConversationWidthMin
  return {
    min: artifactWidthMin,
    max: Math.max(
      artifactWidthMin,
      Math.floor(Math.min(proportionalMax, conversationSafeMax))
    ),
  }
}

function readArtifactWidthPreference() {
  try {
    const width = Number(
      window.localStorage.getItem(artifactWidthPreferenceKey)
    )
    return Number.isFinite(width) && width >= artifactWidthMin ? width : null
  } catch {
    return null
  }
}

function subscribeToInspectorPreference(listener: () => void) {
  window.addEventListener("storage", listener)
  window.addEventListener(inspectorPreferenceEvent, listener)

  return () => {
    window.removeEventListener("storage", listener)
    window.removeEventListener(inspectorPreferenceEvent, listener)
  }
}

function getInspectorPreference() {
  try {
    const preference = window.localStorage.getItem(inspectorPreferenceKey)
    if (preference === "false") return false
    if (preference === "true") return true
    return true
  } catch {
    return true
  }
}

function getTabId(sessionId: string) {
  return `workspace-tab-${encodeURIComponent(sessionId)}`
}

/** The rename and delete dialogs are hosted once and shared by every surface. */
type SessionDialog = {
  kind: "rename" | "delete"
  sessionId: string
  title: string
}

/** Returns focus to the control that opened a Session dialog. */
function sessionDialogOpener(sessionId: string) {
  return (
    [...document.querySelectorAll<HTMLElement>("[data-session-menu]")].find(
      (element) => element.dataset.sessionMenu === sessionId
    ) ??
    document.getElementById(getTabId(sessionId)) ??
    null
  )
}

function reportActionError(
  error: unknown,
  onActionError: WorkspaceShellProps["onActionError"]
) {
  if (onActionError) {
    onActionError(error)
    return
  }

  console.error("AOS workspace action failed", error)
}

function runAction(
  action: () => WorkspaceActionResult,
  onActionError: WorkspaceShellProps["onActionError"]
) {
  try {
    void Promise.resolve(action()).catch((error: unknown) => {
      reportActionError(error, onActionError)
    })
  } catch (error) {
    reportActionError(error, onActionError)
  }
}

function agentStatusLabel(
  status: WorkspaceAgentStatus | undefined,
  dictionary: Dictionary
) {
  if (status === "active") return dictionary.status.active
  if (status === "running") return dictionary.status.running
  if (status === "attention") return dictionary.status.attention
  if (status === "unknown") return dictionary.status.unknown
  return dictionary.status.idle
}

function sessionStatusLabel(
  status: WorkspaceSessionStatus,
  dictionary: Dictionary
) {
  if (status === "running") return dictionary.status.running
  if (status === "waiting-for-input") return dictionary.status.waitingForInput
  if (status === "failed") return dictionary.status.failed
  if (status === "unknown") return dictionary.status.unknown
  return dictionary.status.idle
}

function mobileNavigatorCopy(dictionary: Dictionary): MobileNavigatorCopy {
  return {
    agents: dictionary.workspace.agents,
    sessions: dictionary.workspace.sessions,
    backToAgents: dictionary.mobileNavigation.backToAgents,
    search: dictionary.mobileNavigation.search,
    searchSessions: dictionary.mobileNavigation.searchSessions,
    searchingSessions: dictionary.mobileNavigation.searchingSessions,
    openSessions: dictionary.mobileNavigation.openSessions,
    history: dictionary.mobileNavigation.history,
    newAgent: dictionary.actions.newAgent,
    newSession: dictionary.actions.newSession,
    manageAgents: dictionary.workspace.manageAgents,
    preferences: dictionary.mobileNavigation.preferences,
    agentDetails: dictionary.workspace.agentDetails,
    clearSearch: dictionary.mobileNavigation.clearSearch,
    loadMoreSessions: dictionary.mobileNavigation.loadMoreSessions,
    loadingMoreSessions: dictionary.mobileNavigation.loadingMoreSessions,
    noAgents: dictionary.empty.noAgents,
    noSessions: dictionary.empty.noSessions,
    noSearchResults: dictionary.mobileNavigation.noSearchResults,
    nothingFound: dictionary.mobileNavigation.nothingFound,
    newSessionWith: dictionary.mobileNavigation.newSessionWith,
    holdForMore: dictionary.mobileNavigation.holdForMore,
    openSession: dictionary.actions.openSession,
    sessionActions: dictionary.actions.sessionActions,
    removeOpenSession: dictionary.mobileNavigation.removeOpenSession,
    selected: dictionary.mobileNavigation.selected,
    lastSelected: dictionary.mobileNavigation.lastSelected,
    archivedSessions: dictionary.mobileNavigation.archived,
    noArchivedSessions: dictionary.mobileNavigation.noArchivedSessions,
    pinned: dictionary.status.pinned,
    archived: dictionary.status.archived,
    platform: dictionary.platform,
    sessionMenu: sessionRowMenuCopy(dictionary),
    statusLabel: dictionary.status.label,
    status: {
      idle: dictionary.status.idle,
      running: dictionary.status.running,
      unknown: dictionary.status.unknown,
      waitingForInput: dictionary.status.waitingForInput,
      failed: dictionary.status.failed,
    },
    unread: dictionary.status.unread,
    agentRow: agentRowCopy(dictionary),
    agentMenu: agentRowMenuCopy(dictionary),
  }
}

type AgentsPanelProps = Pick<
  WorkspaceShellProps,
  | "agents"
  | "locale"
  | "selectedAgentId"
  | "dictionary"
  | "environmentLabel"
  | "agentBuilderAvailable"
  | "onSelectAgent"
  | "onPrepareAgent"
  | "onOpenAgentBuilder"
  | "onManageAgents"
  | "onActionError"
> & {
  onAfterSelectAgent?: () => void
  activityButton?: ReactNode
  commandsHost?: boolean
  /** What each row's menu offers, the same as the phone's Agent list. */
  agentMenu?: (agent: WorkspaceAgent) => AgentRowMenuHandlers
}

function AgentsPanel({
  agents,
  locale,
  selectedAgentId,
  dictionary,
  environmentLabel,
  agentBuilderAvailable = true,
  onSelectAgent,
  onPrepareAgent,
  onOpenAgentBuilder,
  onManageAgents,
  onActionError,
  onAfterSelectAgent,
  agentMenu,
  activityButton,
  commandsHost = false,
}: AgentsPanelProps) {
  const rowCopy = agentRowCopy(dictionary)
  const restHint = useRestHint(onPrepareAgent)
  return (
    <div className={styles.agentsPanel}>
      <div className={styles.panelHeading}>
        <h2>{dictionary.workspace.agents}</h2>
        {environmentLabel ? (
          <span className={styles.environmentLabel}>{environmentLabel}</span>
        ) : null}
        <div className={styles.headingActions}>
          {activityButton}
          {agentBuilderAvailable ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={dictionary.actions.newAgent}
              onClick={() => runAction(onOpenAgentBuilder, onActionError)}
            >
              <Plus />
            </Button>
          ) : null}
        </div>
      </div>

      <nav
        className={cn(styles.agentList, "gap-1 py-3")}
        aria-label={dictionary.workspace.agents}
      >
        {agents.map((agent) => {
          const isSelected = agent.id === selectedAgentId

          return (
            <AgentRowContextMenu
              key={agent.id}
              agentId={agent.id}
              locale={locale}
              copy={agentRowMenuCopy(dictionary)}
              {...agentMenu?.(agent)}
            >
              <button
                className={cn(styles.agentButton, "gap-2 p-2")}
                type="button"
                data-agent-id={agent.id}
                aria-current={isSelected ? "true" : undefined}
                aria-label={agentRowLabel(agent, isSelected, rowCopy)}
                {...restHint(agent.id)}
                onClick={() => {
                  runAction(() => onSelectAgent(agent.id), onActionError)
                  onAfterSelectAgent?.()
                }}
              >
                <span className={styles.agentTile}>
                  <WorkspaceAgentTile agent={agent} size={36} />
                  <AttentionBadge
                    level={agent.attention}
                    runningLabel={rowCopy.running}
                    muted={agent.muted}
                  />
                </span>
                <span className={styles.agentText}>
                  <span
                    className={cn(styles.agentName, "text-sm leading-5")}
                    data-new={
                      agent.attention?.count && !agent.muted ? "" : undefined
                    }
                  >
                    <bdi>{agent.name}</bdi>
                    {agent.muted ? (
                      <BellOff
                        className={styles.mutedMark}
                        aria-hidden="true"
                      />
                    ) : null}
                  </span>
                  {agent.description ? (
                    <bdi
                      className={cn(
                        styles.agentDescription,
                        "text-xs leading-4"
                      )}
                    >
                      {agent.description}
                    </bdi>
                  ) : null}
                </span>
              </button>
            </AgentRowContextMenu>
          )
        })}
      </nav>

      <Button
        className={styles.manageButton}
        type="button"
        variant="ghost"
        onClick={onManageAgents}
        data-manage-agents
      >
        <Settings2 data-icon="inline-start" />
        {dictionary.workspace.manageAgents}
      </Button>

      <WorkspacePreferences
        locale={locale}
        dictionary={dictionary}
        commandsHost={commandsHost}
      />
    </div>
  )
}

type SessionTabsProps = Pick<
  WorkspaceShellProps,
  | "locale"
  | "dictionary"
  | "openSessions"
  | "activeThreadId"
  | "selectedAgentId"
  | "onOpenSession"
  | "onCloseSession"
  | "onCreateSession"
  | "onActionError"
  | "threadListRuntime"
  | "sessionActions"
  | "surface"
> & {
  sessionMenu: SessionRowMenuHandlers
  /** The inspector lists the Sessions, so the strip is out of reach. */
  replaced: boolean
}

function SessionTabs({
  locale,
  dictionary,
  openSessions,
  activeThreadId,
  selectedAgentId,
  onOpenSession,
  onCloseSession,
  onCreateSession,
  onActionError,
  threadListRuntime,
  sessionActions,
  surface,
  sessionMenu,
  replaced,
}: SessionTabsProps) {
  const tabRefs = useRef(new Map<string, HTMLButtonElement>())
  const [hoveredThreadId, setHoveredThreadId] = useState<string | null>(null)
  const [focusedThreadId, setFocusedThreadId] = useState<string | null>(null)
  const activeIndex = openSessions.findIndex(
    (session) => session.sessionId === activeThreadId
  )
  const activeSession = openSessions[activeIndex]
  const closingTab = useRef<{
    sessionId: string
    replacement: string | null
  } | null>(null)
  const newSessionRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (
      !closingTab.current ||
      openSessions.some(
        ({ sessionId }) => sessionId === closingTab.current?.sessionId
      )
    )
      return
    const { replacement } = closingTab.current
    // Removing the local tab can render before the provider publishes selection.
    // Keep the handoff until its intended neighbor is both selected and mounted.
    const target = replacement ? tabRefs.current.get(replacement) : null
    if (replacement && (activeThreadId !== replacement || !target)) return
    if (!replacement && openSessions.length > 0) return
    closingTab.current = null
    ;(
      target ??
      newSessionRef.current ??
      document.getElementById("workspace-conversation-panel")
    )?.focus()
  }, [openSessions, activeThreadId])

  function closeTab(sessionId: string) {
    closingTab.current = {
      sessionId,
      replacement: neighborAfterClose(
        openSessions.map((session) => session.sessionId),
        sessionId,
        activeThreadId
      ),
    }
    runAction(
      () => onCloseSession(sessionId, selectedAgentId ?? undefined),
      onActionError
    )
  }

  // `/quit` closes the tab in view as its close button does, focus handoff
  // and all; a tab that cannot close stays.
  const closeActiveTab = useEffectEvent(() => {
    if (activeSession?.canClose) closeTab(activeSession.sessionId)
  })
  useEffect(
    () =>
      surface?.subscribe((kind) => {
        if (kind === "closeActiveTab") closeActiveTab()
      }),
    [surface]
  )

  function moveToTab(index: number, event: KeyboardEvent<HTMLButtonElement>) {
    const session = openSessions[index]
    if (!session) return

    event.preventDefault()
    tabRefs.current.get(session.sessionId)?.focus()
    runAction(() => onOpenSession(session.sessionId), onActionError)
  }

  function handleTabKeyDown(
    event: KeyboardEvent<HTMLButtonElement>,
    currentIndex: number
  ) {
    if (openSessions.length === 0) return

    const lastIndex = openSessions.length - 1
    if (event.key === "Home") {
      moveToTab(0, event)
      return
    }
    if (event.key === "End") {
      moveToTab(lastIndex, event)
      return
    }

    const visualNextKey = locale === "he" ? "ArrowLeft" : "ArrowRight"
    const visualPreviousKey = locale === "he" ? "ArrowRight" : "ArrowLeft"
    if (event.key !== visualNextKey && event.key !== visualPreviousKey) return

    const delta = event.key === visualNextKey ? 1 : -1
    const nextIndex =
      (currentIndex + delta + openSessions.length) % openSessions.length
    moveToTab(nextIndex, event)
  }

  const menuCopy = sessionRowMenuCopy(dictionary)
  // Every tab is a Session of the selected Agent.
  const tabMenu = withSessionLinks(
    sessionMenu,
    selectedAgentId,
    menuCopy,
    (error) => reportActionError(error, onActionError)
  )

  return (
    <div
      className={styles.tabBar}
      aria-hidden={replaced || undefined}
      inert={replaced ? true : undefined}
    >
      <div
        className={styles.tabViewport}
        data-tab-viewport
        onMouseLeave={() => setHoveredThreadId(null)}
      >
        <div
          className={styles.tabTrack}
          style={
            {
              "--workspace-session-count": Math.max(openSessions.length, 1),
            } as CSSProperties
          }
        >
          <ThreadListPrimitive.Root
            className={styles.tabList}
            role="tablist"
            aria-label={dictionary.workspace.sessions}
            aria-orientation="horizontal"
          >
            {openSessions.map((session, index) => {
              const isActive = session.sessionId === activeThreadId
              // Tabs name their state in the same order the rows do.
              const stateLabels = [
                session.unread ? dictionary.status.unread : null,
                session.pinned ? dictionary.status.pinned : null,
                session.platform ? dictionary.platform[session.platform] : null,
              ].filter(Boolean)

              return (
                <SessionRowContextMenu
                  key={session.sessionId}
                  session={session}
                  copy={menuCopy}
                  locale={locale}
                  availability={sessionActions}
                  handlers={{
                    ...tabMenu,
                    onCloseTab: session.canClose
                      ? () => closeTab(session.sessionId)
                      : undefined,
                  }}
                >
                  <SessionThreadListItem
                    runtime={threadListRuntime}
                    sessionId={session.sessionId}
                    onSwitch={() => onOpenSession(session.sessionId)}
                    onActionError={onActionError}
                    className={styles.threadItemContents}
                    onKeyDown={(event) => {
                      if (
                        event.key === "ArrowUp" ||
                        event.key === "ArrowDown"
                      ) {
                        event.preventDefault()
                      }
                    }}
                  >
                    <SessionThreadListTrigger
                      className={styles.tab}
                      data-active={isActive ? "true" : undefined}
                      data-new={isSessionUnread(session) ? "" : undefined}
                      data-closable={session.canClose ? "true" : undefined}
                      ref={(element) => {
                        if (element)
                          tabRefs.current.set(session.sessionId, element)
                        else tabRefs.current.delete(session.sessionId)
                      }}
                      id={getTabId(session.sessionId)}
                      type="button"
                      role="tab"
                      aria-selected={isActive}
                      title={session.title}
                      aria-label={
                        stateLabels.length > 0
                          ? [session.title, ...stateLabels].join(", ")
                          : undefined
                      }
                      aria-controls="workspace-conversation-panel"
                      tabIndex={
                        isActive || (activeIndex === -1 && index === 0) ? 0 : -1
                      }
                      onKeyDown={(event) => handleTabKeyDown(event, index)}
                      onMouseEnter={() => setHoveredThreadId(session.sessionId)}
                      onFocus={() => setFocusedThreadId(session.sessionId)}
                      onBlur={() => setFocusedThreadId(null)}
                    >
                      <span className={styles.tabLabel}>
                        <RowIndicators
                          status={session.status}
                          statusLabel={sessionStatusLabel(
                            session.status,
                            dictionary
                          )}
                          unread={session.unread}
                          unreadLabel={dictionary.status.unread}
                        />
                        {session.pinned ? (
                          <Pin
                            className="size-3 shrink-0 text-muted-foreground"
                            aria-hidden="true"
                          />
                        ) : null}
                        {session.platform ? (
                          <SessionPlatformIcon
                            platform={session.platform}
                            className="size-3 shrink-0 text-muted-foreground"
                          />
                        ) : null}
                        <bdi>
                          <SessionThreadListTitle fallback={session.title} />
                        </bdi>
                      </span>
                    </SessionThreadListTrigger>
                  </SessionThreadListItem>
                </SessionRowContextMenu>
              )
            })}
          </ThreadListPrimitive.Root>

          <div className={styles.tabCloseList}>
            {openSessions.map((session) => (
              <span
                className={styles.tabCloseSlot}
                key={session.sessionId}
                onMouseEnter={() => setHoveredThreadId(session.sessionId)}
              >
                {session.canClose ? (
                  <Button
                    className={styles.tabClose}
                    data-visible={
                      hoveredThreadId === session.sessionId ||
                      focusedThreadId === session.sessionId
                        ? "true"
                        : undefined
                    }
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label={`${dictionary.actions.closeSession}: ${session.title}`}
                    onClick={() => closeTab(session.sessionId)}
                  >
                    <X />
                  </Button>
                ) : null}
              </span>
            ))}
          </div>
        </div>
      </div>
      <div className={styles.sessionActions} data-session-actions>
        {selectedAgentId ? (
          <Button
            ref={newSessionRef}
            className={styles.newSessionButton}
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={dictionary.actions.newSession}
            onClick={() =>
              runAction(() => onCreateSession(selectedAgentId), onActionError)
            }
          >
            <Plus />
          </Button>
        ) : null}
        {activeSession ? (
          <SessionRowMenuButton
            session={activeSession}
            copy={menuCopy}
            locale={locale}
            availability={sessionActions}
            handlers={{
              ...tabMenu,
              onCloseTab: activeSession.canClose
                ? () => closeTab(activeSession.sessionId)
                : undefined,
            }}
            className={styles.sessionAction}
          />
        ) : null}
      </div>
    </div>
  )
}

type InspectorPanelProps = Pick<
  WorkspaceShellProps,
  | "locale"
  | "dictionary"
  | "activeThreadId"
  | "onOpenSession"
  | "onCreateSession"
  | "onActionError"
  | "threadListRuntime"
  | "pagedAgentId"
  | "sessionActions"
  | "onSearchSessions"
> & {
  agent: WorkspaceAgent | null
  navigation: AgentSessionNavigation | null
  artifactOutputs?: ReactNode
  sessionMenu: SessionRowMenuHandlers
}

function InspectorPanel({
  locale,
  dictionary,
  activeThreadId,
  onOpenSession,
  onCreateSession,
  onActionError,
  threadListRuntime,
  pagedAgentId,
  sessionActions,
  sessionMenu,
  agent,
  navigation,
  artifactOutputs,
  onSearchSessions,
}: InspectorPanelProps) {
  const [query, setQuery] = useState("")

  if (!agent) {
    return (
      <div className={cn(styles.inspectorPanel, "p-4")}>
        <p className={styles.emptyText}>{dictionary.empty.noAgentSelected}</p>
      </div>
    )
  }

  const statusLabel = agentStatusLabel(agent.status, dictionary)

  return (
    <div className={styles.inspectorPanel}>
      <div className={styles.inspectorHeader}>
        {/* The inspector sits past the conversation's inline end. */}
        <WorkspaceAgentTile agent={agent} size={28} lookToward="inline-start" />
        <bdi className={cn(styles.inspectorName, "truncate text-sm leading-5")}>
          {agent.name}
        </bdi>
        <span className={cn(styles.inspectorStatus, "text-xs leading-4")}>
          <StatusDot status={agent.status} label={statusLabel} />
          <span>{statusLabel}</span>
        </span>
      </div>

      {agent.description ? (
        <bdi
          className={cn(
            styles.inspectorDescription,
            "line-clamp-2 text-xs leading-4"
          )}
        >
          {agent.description}
        </bdi>
      ) : null}

      {navigation ? (
        <div className={styles.recentSessions}>
          <AgentSessionHistory
            navigation={navigation}
            activeThreadId={activeThreadId}
            locale={locale}
            copy={mobileNavigatorCopy(dictionary)}
            query={query}
            onQueryChange={setQuery}
            onOpenSession={(agentId, sessionId) =>
              onOpenSession(sessionId, agentId)
            }
            onCreateSession={onCreateSession}
            availability={sessionActions}
            sessionMenu={sessionMenu}
            threadListRuntime={threadListRuntime}
            pagedAgentId={pagedAgentId}
            onActionError={onActionError}
            onSearch={onSearchSessions}
          />
        </div>
      ) : null}
      {artifactOutputs ? (
        <div className={styles.inspectorOutputs}>{artifactOutputs}</div>
      ) : null}
    </div>
  )
}

type FocusDrawerProps = {
  desktop?: boolean
  open: boolean
  side: "start" | "end"
  /** The shell's direction, which places the inline side on a physical edge. */
  dir: "ltr" | "rtl"
  title: string
  closeLabel: string
  onClose: () => void
  /** Lets a swipe in from the drawer's edge open it, following the finger. */
  onSwipeOpen?: () => void
  /** Hosts the drawer inside the shell, so its tokens and layout apply. */
  container: RefObject<HTMLElement | null>
  returnFocusRef?: RefObject<HTMLElement | null>
  children: ReactNode
  chrome?: boolean
  swipeToClose?: boolean
  /** Stays built while closed, for one that opens often. */
  keepMounted?: boolean
  initialFocusSelector?: string
}

/**
 * On a phone, the conversation slides off the navigator and back over it, with a
 * finger or after a tap. The pages are moved directly: the drawer's own progress is a custom
 * property that Safari does not pass on to them while it changes.
 */
function useChatSwipe({
  shellRef,
  dir,
  phone,
  opened,
  leads,
  onOpen,
  onClose,
}: {
  shellRef: RefObject<HTMLElement | null>
  dir: "ltr" | "rtl"
  phone: boolean
  /** Whether the navigator is the page shown. */
  opened: boolean
  leads: "to the navigator" | "back to chat" | null
  onOpen: () => void
  onClose: () => void
}) {
  const open = useEffectEvent(onOpen)
  const close = useEffectEvent(onClose)
  // A swipe opens the navigator as it starts, which changes where the next
  // one leads; the one in hand goes on to its end.
  const leading = useRef(leads)
  useEffect(() => {
    leading.current = leads
  }, [leads])
  // A tap opens or closes the navigator at once; the pages then make the move
  // a finger would have made.
  const follow = useRef<(away: boolean) => void>(() => undefined)
  const followed = useRef(opened)
  useLayoutEffect(() => {
    if (followed.current === opened) return
    followed.current = opened
    if (phone) follow.current(opened)
  }, [opened, phone])
  useEffect(() => {
    const side = dir === "ltr" ? 1 : -1
    // Where a released conversation is on its way to; a finger may catch it.
    let heading: "navigator" | "chat" | null = null
    let settling: number | undefined
    let start = 0
    // A finger has the pages, or has just put them where they belong.
    let inHand = false
    const width = () => shellRef.current?.clientWidth || window.innerWidth
    const part = (name: string) =>
      shellRef.current?.querySelector<HTMLElement>(`:scope > .${name}`)
    const chat = () => part(styles.conversationColumn)
    // The bar stays where it is and turns into the navigator's own.
    const bar = () => part(styles.mobileHeader)
    const navigator = () =>
      shellRef.current?.querySelector<HTMLElement>(
        `.${styles.drawer}[data-side="start"]`
      )
    /** Puts the conversation `x` px off the navigator. */
    const place = (x: number, slide?: Slide) => {
      const page = chat()
      if (page) slideTo(page, side * x, slide)
      const held = bar()
      if (held) changeBar(held, x / width(), slide)
      const under = navigator()
      if (!under) return
      slidePage(under, side * (x - width()) * SWIPE_PARALLAX, slide)
      under.style.setProperty("--page-shade-time", `${slide?.duration ?? 0}ms`)
      under.style.setProperty(
        "--page-shade",
        String((1 - x / width()) * SWIPE_SHADE)
      )
    }
    const settle = (away: boolean, slide: Slide) => {
      heading = away ? "navigator" : "chat"
      place(away ? width() : 0, slide)
      settling = window.setTimeout(() => {
        heading = null
        const shell = shellRef.current
        // The bars trade places now, not after the time a tap's slide takes.
        shell?.style.setProperty("--bar-wait", "0ms")
        shell?.removeAttribute("data-chat-moving")
        if (inHand && !away) flushSync(close)
        inHand = false
        const under = navigator()
        for (const moved of [
          chat(),
          bar(),
          under,
          ...(under ? heldControls(under) : []),
        ])
          if (moved) stopSliding(moved)
        void shell?.offsetWidth
        shell?.style.removeProperty("--bar-wait")
        navigator()?.style.removeProperty("--page-shade")
        navigator()?.style.removeProperty("--page-shade-time")
      }, slide.duration)
    }
    follow.current = (away) => {
      if (inHand || !slides()) return
      window.clearTimeout(settling)
      shellRef.current?.setAttribute("data-chat-moving", "")
      const page = chat()
      const from = heading && page ? slidBy(page) : away ? 0 : width()
      place(from)
      // Read once, so the start is laid out before the slide is asked for.
      void page?.offsetWidth
      settle(away, TAP_SLIDE)
    }
    const listen = (from: NonNullable<typeof leads>) => {
      const opening = from === "to the navigator"
      const reached = (offset: number) =>
        opening
          ? Math.min(width(), start + offset)
          : Math.max(0, start - offset)
      return listenForSwipe({
        sign: opening === (side === 1) ? 1 : -1,
        accepts: (target) =>
          (heading
            ? heading === (opening ? "chat" : "navigator")
            : leading.current === from) &&
          Boolean(shellRef.current?.contains(target)) &&
          !target.closest('input[type="range"]') &&
          !scrollsSideways(target) &&
          // The handles of selected text are dragged too.
          (window.getSelection()?.isCollapsed ?? true),
        onClaim: () => {
          inHand = true
          window.clearTimeout(settling)
          shellRef.current?.setAttribute("data-chat-moving", "")
          const caught = heading !== null
          heading = null
          const page = chat()
          start = opening ? 0 : width()
          if (caught && page) start = slidBy(page)
          else if (opening) flushSync(open)
          place(start)
        },
        onMove: (offset) => place(reached(offset)),
        onRelease: (offset, velocity) => {
          const completes = completesSwipe(offset, width(), velocity)
          const away = opening === completes
          const x = reached(offset)
          settle(
            away,
            releaseSlide(
              away ? width() - x : x,
              completes ? velocity : -velocity
            )
          )
        },
      })
    }
    const stops = [listen("to the navigator"), listen("back to chat")]
    return () => {
      window.clearTimeout(settling)
      for (const stop of stops) stop()
    }
  }, [shellRef, dir])
}

/** On a phone, a swipe takes Activity off the conversation it was opened over. */
function useActivitySwipe({
  shellRef,
  dir,
  active,
  onClose,
}: {
  shellRef: RefObject<HTMLElement | null>
  dir: "ltr" | "rtl"
  active: boolean
  onClose: () => void
}) {
  const close = useEffectEvent(onClose)
  useEffect(() => {
    if (!active) return
    const sign = dir === "ltr" ? 1 : -1
    let settling: number | undefined
    let start = 0
    const shell = shellRef.current
    const page = () =>
      shell?.querySelector<HTMLElement>(`.${styles.drawer}[data-side="end"]`)
    const bar = () =>
      shell?.querySelector<HTMLElement>(`:scope > .${styles.mobileHeader}`)
    const width = () => shell?.clientWidth || window.innerWidth
    const place = (x: number, slide?: Slide) => {
      const moved = page()
      if (moved) slideTo(moved, sign * x, slide)
      const held = bar()
      if (held) changeBar(held, 1 - x / width(), slide)
    }
    const end = () => {
      // The bars trade places now, not after the time a tap's slide takes.
      shell?.style.setProperty("--bar-wait", "0ms")
      shell?.removeAttribute("data-activity-moving")
      const held = bar()
      if (held) stopSliding(held)
      void shell?.offsetWidth
      shell?.style.removeProperty("--bar-wait")
    }
    const stop = listenForSwipe({
      sign,
      accepts: (target) =>
        Boolean(page()?.contains(target)) && !scrollsSideways(target),
      // A finger may catch a page still on its way.
      onClaim: () => {
        window.clearTimeout(settling)
        shell?.setAttribute("data-activity-moving", "")
        const caught = page()
        start = caught ? slidBy(caught) : 0
      },
      onMove: (offset) => place(Math.min(width(), start + offset)),
      onRelease: (moved, velocity) => {
        const offset = Math.min(width(), start + moved)
        const closes = completesSwipe(offset, width(), velocity)
        const slide = releaseSlide(
          closes ? width() - offset : offset,
          closes ? velocity : -velocity
        )
        place(closes ? width() : 0, slide)
        settling = window.setTimeout(() => {
          const left = page()
          // One that closes stays off the screen until it is taken down.
          if (closes) {
            if (left) left.style.transition = "none"
            flushSync(close)
          } else if (left) stopSliding(left)
          end()
        }, slide.duration)
      },
    })
    return () => {
      window.clearTimeout(settling)
      stop()
      end()
    }
  }, [active, dir, shellRef])
}

/**
 * A modal side drawer: Base UI traps focus, locks scroll, closes on Escape or
 * an outside press, and returns focus. A swipe back toward the drawer's own
 * edge closes it, and one in from that edge opens it when `onSwipeOpen` is set.
 */
function FocusDrawer({
  desktop = false,
  open,
  side,
  dir,
  title,
  closeLabel,
  onClose,
  onSwipeOpen,
  container,
  returnFocusRef,
  children,
  chrome = true,
  swipeToClose = true,
  keepMounted = false,
  initialFocusSelector,
}: FocusDrawerProps) {
  const popupRef = useRef<HTMLDivElement>(null)
  // Base UI names physical edges: the start side is the left one in LTR.
  const swipeDirection =
    (side === "start") === (dir === "ltr") ? "left" : "right"

  return (
    <Drawer.Root
      open={open}
      swipeDirection={swipeDirection}
      onOpenChange={(next) => (next ? onSwipeOpen?.() : onClose())}
    >
      {onSwipeOpen ? (
        <Drawer.SwipeArea
          className={styles.drawerSwipeArea}
          data-desktop={desktop || undefined}
        />
      ) : null}
      <Drawer.Portal container={container} keepMounted={keepMounted}>
        <Drawer.Backdrop
          className={styles.drawerScrim}
          data-side={side}
          data-desktop={desktop || undefined}
        />
        <Drawer.Viewport
          className={styles.drawerLayer}
          data-side={side}
          data-desktop={desktop || undefined}
        >
          <Drawer.Popup
            ref={popupRef}
            className={styles.drawer}
            data-side={side}
            initialFocus={
              initialFocusSelector
                ? () =>
                    popupRef.current?.querySelector<HTMLElement>(
                      initialFocusSelector
                    ) ?? true
                : true
            }
            finalFocus={returnFocusRef ?? true}
          >
            <Drawer.Title className={styles.srOnly}>{title}</Drawer.Title>
            {chrome ? (
              <div className={styles.drawerHeader}>
                <Drawer.Close
                  data-hold=""
                  render={
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={closeLabel}
                    />
                  }
                >
                  <X className={styles.menuGlyph} />
                  <ChevronLeft className={styles.backGlyph} />
                </Drawer.Close>
              </div>
            ) : null}
            <Drawer.Content
              className={styles.drawerContent}
              data-chrome={chrome || undefined}
              data-base-ui-swipe-ignore={swipeToClose ? undefined : ""}
            >
              {children}
            </Drawer.Content>
          </Drawer.Popup>
        </Drawer.Viewport>
      </Drawer.Portal>
    </Drawer.Root>
  )
}

export function WorkspaceShell({
  activity,
  browserSettings,
  locale,
  dictionary,
  agents,
  agentCreatorId,
  openSessions,
  olderSessions,
  navigationCatalog = noNavigation,
  threadListRuntime,
  pagedAgentId,
  onBrowseAgent,
  catalogLoading = false,
  selectedAgentId,
  activeThreadId,
  environmentLabel,
  agentBuilderAvailable = true,
  creatorNotice,
  tailnet,
  selectedAgentIsDraft = false,
  onSelectAgent,
  onPrepareAgent,
  onHideAgent,
  onSetAgentMuted,
  onDiscardDraft,
  onOpenSession,
  onCloseSession,
  onCreateSession,
  onRenameSession,
  onSetSessionPinned,
  onSetSessionUnread,
  onArchiveSession,
  onUnarchiveSession,
  onForkSession,
  onDeleteSession,
  sessionActions,
  onOpenAgentBuilder,
  onManageAgents,
  agentSettings,
  onConversationObscuredChange,
  agentFocusRequest,
  conversationRevealRequest,
  onActionError,
  tabUndo,
  artifactOutputs,
  sidePanel,
  sidePanelOpen = false,
  sidePanelLabel,
  onCloseSidePanel,
  conversationHeader,
  navigationHidden = false,
  onSearchSessions,
  commands,
  surface,
  children,
}: WorkspaceShellProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const shellRef = useRef<HTMLElement>(null)
  const artifactPanelRef = useRef<HTMLElement>(null)
  const [artifactWidth, setArtifactWidth] = useState<number | null>(
    readArtifactWidthPreference
  )
  const [artifactWidthMaximum, setArtifactWidthMaximum] = useState<
    number | null
  >(null)
  const [mobileNavigator, dispatchMobileNavigator] = useReducer(
    mobileNavigatorReducer,
    { view: "closed" }
  )
  const [activityOpen, setActivityOpen] = useState(false)
  const [sessionDialog, setSessionDialog] = useState<SessionDialog | null>(null)
  const [draftDiscard, setDraftDiscard] = useState<{
    agentId: string
    name: string
  } | null>(null)
  const [desktopLayout, setDesktopLayout] = useState(false)
  /** The navigator fills a phone, where nothing lies beside it to swipe to. */
  const [phoneLayout, setPhoneLayout] = useState(false)
  const [artifactResizing, setArtifactResizing] = useState(false)
  const storedInspectorOpen = useSyncExternalStore(
    subscribeToInspectorPreference,
    getInspectorPreference,
    () => true
  )
  const [volatileInspectorOpen, setVolatileInspectorOpen] = useState<
    boolean | null
  >(null)
  const desktopInspectorOpen = volatileInspectorOpen ?? storedInspectorOpen
  // A draft owns one interview Session and no Agent details worth inspecting.
  const inspectorAvailable = !navigationHidden && !selectedAgentIsDraft
  const effectiveInspectorOpen = inspectorAvailable
    ? desktopInspectorOpen || sidePanelOpen
    : sidePanelOpen
  const agentDrawerTriggerRef = useRef<HTMLButtonElement>(null)
  const mobileNavigatorOpen = mobileNavigator.view !== "closed"
  const openMobileNavigator = () =>
    dispatchMobileNavigator({
      type: "OPEN",
      // A draft has no Session list to browse.
      selectedAgentId: selectedAgentIsDraft ? null : selectedAgentId,
    })
  // What lies, or last lay, where the chat's bar is, for its buttons to turn
  // into: a page that is leaving still shows what it turns back from.
  const covering = activityOpen
    ? "activity"
    : mobileNavigatorOpen
      ? "navigator"
      : null
  const [covered, setCovered] = useState<"activity" | "navigator">("navigator")
  if (covering && covering !== covered) setCovered(covering)
  const pageBeneath =
    mobileNavigator.view !== "closed"
      ? mobileNavigator.view
      : selectedAgentId && mobileNavigator.agentId === selectedAgentId
        ? "sessions"
        : "agents"
  useChatSwipe({
    shellRef,
    dir: getLocaleDirection(locale),
    phone: phoneLayout,
    opened: mobileNavigatorOpen,
    // Between the conversation and the page it was opened from; the other
    // pages go back by themselves.
    leads:
      !phoneLayout || navigationHidden
        ? null
        : mobileNavigator.view === "agents" ||
            mobileNavigator.view === "sessions"
          ? "back to chat"
          : mobileNavigatorOpen ||
              activityOpen ||
              (sidePanelOpen && !desktopLayout)
            ? null
            : "to the navigator",
    onOpen: openMobileNavigator,
    onClose: () => dispatchMobileNavigator({ type: "DISMISS" }),
  })
  useActivitySwipe({
    shellRef,
    dir: getLocaleDirection(locale),
    active: phoneLayout && activityOpen,
    onClose: () => setActivityOpen(false),
  })
  const browsedAgentId =
    mobileNavigator.view === "sessions" ? mobileNavigator.agentId : null
  // Served as the request arrives, during render, so a drawer opened after it
  // stays open.
  const [servedRevealRequest, setServedRevealRequest] = useState(
    conversationRevealRequest
  )
  if (conversationRevealRequest !== servedRevealRequest) {
    setServedRevealRequest(conversationRevealRequest)
    dispatchMobileNavigator({ type: "DISMISS" })
    setActivityOpen(false)
  }
  useEffect(() => {
    onBrowseAgent?.(browsedAgentId)
  }, [browsedAgentId, onBrowseAgent])
  const artifactDrawerOpen = sidePanelOpen && !desktopLayout
  // While the inspector lists the Agent's Sessions, it stands in for the tab
  // strip on desktop; an App view in its place brings the tabs back.
  const inspectorShowsSessions =
    inspectorAvailable && desktopInspectorOpen && !sidePanelOpen
  const modalDrawerOpen =
    mobileNavigatorOpen || activityOpen || artifactDrawerOpen
  useEffect(() => {
    onConversationObscuredChange?.(modalDrawerOpen)
    return () => onConversationObscuredChange?.(false)
  }, [modalDrawerOpen, onConversationObscuredChange])
  const openActivity = () => {
    activity?.dismissNotice()
    // Over the navigator it is one of its pages, so Back leads there.
    if (mobileNavigatorOpen) dispatchMobileNavigator({ type: "OPEN_ACTIVITY" })
    else setActivityOpen(true)
  }
  const host = currentHost()
  // One bell per layout. Closing Activity returns focus to the one on screen,
  // since the notice that may have opened it is gone by then.
  const headerBellRef = useRef<HTMLButtonElement>(null)
  const railBellRef = useRef<HTMLButtonElement>(null)
  const activityBellProps = {
    dictionary,
    attention: activity?.attention ?? noAttention,
    ring: activity?.ring ?? 0,
    open: activityOpen,
    onOpen: openActivity,
  }
  const selectedAgent =
    agents.find((agent) => agent.id === selectedAgentId) ?? null
  const selectedNavigation = useMemo<AgentSessionNavigation | null>(() => {
    if (!selectedAgentId) return null
    const catalog = navigationCatalog.get(selectedAgentId)
    if (catalog) return catalog
    const openIds = new Set(openSessions.map((session) => session.sessionId))
    return {
      agentId: selectedAgentId,
      openSessions,
      historySessions: olderSessions.filter(
        (session) => !openIds.has(session.sessionId)
      ),
      archivedSessions: [],
      lastSelectedThreadId: activeThreadId,
    }
  }, [
    activeThreadId,
    navigationCatalog,
    olderSessions,
    openSessions,
    selectedAgentId,
  ])
  const rosterAgents = useMemo(
    () =>
      agents.filter(
        (agent) =>
          agent.id !== agentCreatorId &&
          agent.role !== "creator" &&
          agent.visibility !== "hidden"
      ),
    [agentCreatorId, agents]
  )
  // The iOS app keeps its Settings in the navigator, as a destination.
  const appSettings =
    host.kind === "app" && host.os === "ios" ? (
      <Suspense fallback={null}>
        <AppSettings
          locale={locale}
          dictionary={dictionary}
          settings={browserSettings}
          host={host}
          faces={rosterAgents.slice(0, 4).map((agent) => (
            <WorkspaceAgentTile key={agent.id} agent={agent} size={26} />
          ))}
          onOpenPage={(page) =>
            dispatchMobileNavigator({ type: "OPEN_SETTINGS_PAGE", page })
          }
          onManageAgents={
            agentSettings
              ? () =>
                  dispatchMobileNavigator({
                    type: "OPEN_AGENT_SETTINGS",
                    from: "settings",
                  })
              : onManageAgents
                ? () => {
                    dispatchMobileNavigator({ type: "DISMISS" })
                    onManageAgents()
                  }
                : undefined
          }
        />
      </Suspense>
    ) : undefined
  // The status notice's way to the server settings on iOS.
  const openSettingsPage = (page: SettingsPage) =>
    appSettings
      ? () => {
          setActivityOpen(false)
          dispatchMobileNavigator({ type: "OPEN_SETTINGS_PAGE", page })
        }
      : undefined
  const activityPanelProps = {
    activity,
    locale,
    dictionary,
    settings: browserSettings,
    phone: phoneLayout,
    onOpenSettings: openSettingsPage("notifications"),
  }
  const activeTabId =
    activeThreadId && !selectedAgentIsDraft
      ? getTabId(activeThreadId)
      : undefined
  const activeSession = [...openSessions, ...olderSessions].find(
    ({ sessionId }) => sessionId === activeThreadId
  )
  const retainUndoFocus = useCallback((node: HTMLDivElement | null) => {
    if (!node) return
    // Ref cleanup runs before removal, while focused Undo is still detectable.
    return () => {
      if (!node.contains(document.activeElement)) return
      const shell = node.closest("section")
      const selectedTab = shell?.querySelector<HTMLElement>(
        '[role="tab"][aria-selected="true"]'
      )
      // While the inspector lists the Sessions the strip is inert, and an
      // inert tab cannot take focus.
      const target =
        selectedTab && !selectedTab.closest("[inert]")
          ? selectedTab
          : shell?.querySelector<HTMLElement>("#workspace-conversation-panel")
      target?.focus()
    }
  }, [])

  useEffect(() => {
    if (!agentFocusRequest) return
    const target = [
      ...document.querySelectorAll<HTMLButtonElement>("[data-agent-id]"),
    ].find(({ dataset }) => dataset.agentId === agentFocusRequest.agentId)
    target?.focus()
  }, [agentFocusRequest])

  // The CSS lays the shell out by the `workspace` container's width, so this
  // reads the same box; the shell's own border would put the two apart.
  useEffect(() => {
    const container = containerRef.current
    const shell = shellRef.current
    if (!container || !shell || typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return
      const desktop = entry.contentRect.width >= 1024
      setDesktopLayout(desktop)
      setPhoneLayout(entry.contentRect.width < 640)
      const navigationWidth = navigationHidden
        ? 0
        : (shell
            .querySelector<HTMLElement>(`.${styles.desktopAgents}`)
            ?.getBoundingClientRect().width ?? 0)
      setArtifactWidthMaximum(
        getArtifactWidthBounds(entry.contentRect.width, navigationWidth).max
      )
      if (desktop) dispatchMobileNavigator({ type: "ENTER_DESKTOP" })
    })
    observer.observe(container)
    return () => observer.disconnect()
  }, [navigationHidden])

  function toggleDesktopInspector() {
    const nextValue = !desktopInspectorOpen
    try {
      window.localStorage.setItem(inspectorPreferenceKey, String(nextValue))
      setVolatileInspectorOpen(null)
      window.dispatchEvent(new Event(inspectorPreferenceEvent))
    } catch {
      setVolatileInspectorOpen(nextValue)
    }
  }

  const artifactWidthBounds = useCallback(() => {
    const shellWidth = shellRef.current?.getBoundingClientRect().width ?? 0
    if (shellWidth <= 0 && artifactWidthMaximum !== null) {
      return { min: artifactWidthMin, max: artifactWidthMaximum }
    }
    const navigationWidth = navigationHidden
      ? 0
      : (shellRef.current
          ?.querySelector<HTMLElement>(`.${styles.desktopAgents}`)
          ?.getBoundingClientRect().width ?? 0)
    return getArtifactWidthBounds(shellWidth, navigationWidth)
  }, [artifactWidthMaximum, navigationHidden])

  const effectiveArtifactWidth =
    artifactWidth === null || artifactWidthMaximum === null
      ? artifactWidth
      : Math.min(artifactWidth, artifactWidthMaximum)

  const commitArtifactWidth = useCallback(
    (width: number) => {
      const bounds = artifactWidthBounds()
      const next = Math.round(Math.min(bounds.max, Math.max(bounds.min, width)))
      setArtifactWidth(next)
      try {
        window.localStorage.setItem(artifactWidthPreferenceKey, String(next))
      } catch {
        // The in-memory preference still works when storage is unavailable.
      }
    },
    [artifactWidthBounds]
  )

  const resizeArtifactFromPointer = useCallback(
    (clientX: number) => {
      const shell = shellRef.current?.getBoundingClientRect()
      if (!shell) return
      commitArtifactWidth(
        getLocaleDirection(locale) === "rtl"
          ? clientX - shell.left
          : shell.right - clientX
      )
    },
    [commitArtifactWidth, locale]
  )

  const onArtifactResizePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      event.preventDefault()
      event.currentTarget.setPointerCapture(event.pointerId)
      setArtifactResizing(true)
      resizeArtifactFromPointer(event.clientX)
    },
    [resizeArtifactFromPointer]
  )

  const onArtifactResizePointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!event.currentTarget.hasPointerCapture(event.pointerId)) return
      resizeArtifactFromPointer(event.clientX)
    },
    [resizeArtifactFromPointer]
  )

  const onArtifactResizeKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      const bounds = artifactWidthBounds()
      const renderedWidth =
        artifactPanelRef.current?.getBoundingClientRect().width
      const current =
        effectiveArtifactWidth || renderedWidth || artifactWidthDefault
      let next: number | undefined
      if (event.key === "Home") next = bounds.min
      if (event.key === "End") next = bounds.max
      if (event.key === "ArrowLeft")
        next =
          current +
          (getLocaleDirection(locale) === "rtl"
            ? -artifactWidthStep
            : artifactWidthStep)
      if (event.key === "ArrowRight")
        next =
          current +
          (getLocaleDirection(locale) === "rtl"
            ? artifactWidthStep
            : -artifactWidthStep)
      if (next === undefined) return
      event.preventDefault()
      commitArtifactWidth(next)
    },
    [artifactWidthBounds, commitArtifactWidth, effectiveArtifactWidth, locale]
  )

  const sessionMenu = useMemo<SessionRowMenuHandlers>(
    () => ({
      onRename: onRenameSession
        ? (session) =>
            setSessionDialog({
              kind: "rename",
              sessionId: session.sessionId,
              title: session.title,
            })
        : undefined,
      onTogglePin: onSetSessionPinned
        ? (session) =>
            runAction(
              () => onSetSessionPinned(session.sessionId, !session.pinned),
              onActionError
            )
        : undefined,
      onToggleUnread: onSetSessionUnread
        ? (session) =>
            runAction(
              () => onSetSessionUnread(session.sessionId, !session.unread),
              onActionError
            )
        : undefined,
      onToggleArchive:
        onArchiveSession && onUnarchiveSession
          ? (session) =>
              runAction(
                () =>
                  session.archived
                    ? onUnarchiveSession(session.sessionId)
                    : onArchiveSession(session.sessionId),
                onActionError
              )
          : undefined,
      onFork: onForkSession
        ? (session) =>
            runAction(() => onForkSession(session.sessionId), onActionError)
        : undefined,
      onDelete: onDeleteSession
        ? (session) =>
            setSessionDialog({
              kind: "delete",
              sessionId: session.sessionId,
              title: session.title,
            })
        : undefined,
    }),
    [
      onActionError,
      onArchiveSession,
      onDeleteSession,
      onForkSession,
      onRenameSession,
      onSetSessionPinned,
      onSetSessionUnread,
      onUnarchiveSession,
    ]
  )
  /** One menu per Agent row, for the rail and the phone's Agent list alike. */
  const agentMenu = (agent: WorkspaceAgent): AgentRowMenuHandlers => ({
    muted: agent.muted === true,
    onSetMuted:
      onSetAgentMuted && agent.muteEditable
        ? (muted) =>
            runAction(() => onSetAgentMuted(agent.id, muted), onActionError)
        : undefined,
    onHide:
      onHideAgent &&
      (() => runAction(() => onHideAgent(agent.id), onActionError)),
    onDiscardDraft:
      onDiscardDraft &&
      (() => {
        // A pending interview destroys nothing, so it needs no question; one
        // that owns a Session does.
        if (draftSessionId(agent.id))
          setDraftDiscard({ agentId: agent.id, name: agent.name })
        else runAction(() => onDiscardDraft(agent.id), onActionError)
      }),
  })
  const agentsPanelProps: AgentsPanelProps = {
    agents: rosterAgents,
    locale,
    selectedAgentId,
    dictionary,
    environmentLabel,
    agentBuilderAvailable,
    onSelectAgent,
    onPrepareAgent,
    agentMenu,
    onOpenAgentBuilder,
    onManageAgents: () => {
      dispatchMobileNavigator({ type: "DISMISS" })
      onManageAgents?.()
    },
    onActionError,
  }
  const inspectorPanelProps: InspectorPanelProps = {
    locale,
    dictionary,
    navigation: selectedNavigation,
    threadListRuntime,
    pagedAgentId,
    activeThreadId,
    onOpenSession,
    onCreateSession,
    onActionError,
    sessionActions,
    sessionMenu,
    agent: selectedAgent,
    artifactOutputs,
    onSearchSessions,
  }
  const skipLink = (
    <a
      className={styles.skipLink}
      href="#workspace-conversation-panel"
      aria-hidden={modalDrawerOpen || undefined}
      inert={modalDrawerOpen ? true : undefined}
    >
      {dictionary.accessibility.skipToConversation}
    </a>
  )

  // An open navigator covers the shell, and the row acted on was in it, so the
  // way back shows there.
  const undoBar = tabUndo ? (
    <div
      key={`${tabUndo.kind}:${tabUndo.title}`}
      ref={retainUndoFocus}
      className={styles.tabUndo}
      role="status"
      aria-atomic="true"
      aria-hidden={(modalDrawerOpen && !mobileNavigatorOpen) || undefined}
      inert={modalDrawerOpen && !mobileNavigatorOpen ? true : undefined}
    >
      <span>
        {
          {
            closed: dictionary.actions.tabClosed,
            archived: dictionary.actions.sessionArchived,
            hidden: dictionary.actions.agentHidden,
          }[tabUndo.kind]
        }
        : <bdi>{tabUndo.title}</bdi>
      </span>
      <Button
        variant="ghost"
        onClick={() => runAction(tabUndo.onUndo, onActionError)}
      >
        {dictionary.actions.undo}
      </Button>
    </div>
  ) : null

  return (
    <Drawer.Provider>
      <div ref={containerRef} className={styles.workspaceContainer}>
        {/* On a phone the conversation lies over the navigator and slides off
          it, following the finger (`useChatSwipe`). */}
        <section
          ref={shellRef}
          className={styles.shell}
          data-navigator-open={mobileNavigatorOpen || undefined}
          data-activity-open={activityOpen || undefined}
          data-inspector-open={effectiveInspectorOpen ? "true" : "false"}
          data-artifact-viewer-open={sidePanelOpen ? "true" : "false"}
          data-tabs-replaced={inspectorShowsSessions ? "true" : undefined}
          data-artifact-resizing={artifactResizing ? "true" : undefined}
          data-navigation-hidden={navigationHidden ? "true" : undefined}
          dir={getLocaleDirection(locale)}
          style={
            {
              ...(navigationHidden
                ? {
                    "--workspace-artifact-default-width": "min(40rem, 50cqi)",
                  }
                : {}),
              ...(effectiveArtifactWidth === null
                ? {}
                : {
                    "--workspace-artifact-width": `${effectiveArtifactWidth}px`,
                  }),
            } as CSSProperties
          }
        >
          {!navigationHidden ? skipLink : null}

          {!navigationHidden ? (
            <header
              className={styles.mobileHeader}
              data-under-activity={covered === "activity" || undefined}
              data-bell-leaves={
                (covered === "navigator" &&
                  pageBeneath !== "agents" &&
                  pageBeneath !== "sessions" &&
                  pageBeneath !== "activity") ||
                undefined
              }
              aria-hidden={modalDrawerOpen || undefined}
              inert={modalDrawerOpen ? true : undefined}
            >
              <Button
                className={styles.drawerTrigger}
                ref={agentDrawerTriggerRef}
                type="button"
                variant="ghost"
                size="icon"
                data-open-navigator
                aria-label={
                  !phoneLayout
                    ? dictionary.actions.openAgents
                    : selectedAgent &&
                        mobileNavigator.view === "closed" &&
                        mobileNavigator.agentId === selectedAgent.id
                      ? dictionary.mobileNavigation.backTo.replace(
                          "{name}",
                          () => selectedAgent.name
                        )
                      : dictionary.mobileNavigation.backToAgents
                }
                aria-expanded={mobileNavigatorOpen}
                onClick={openMobileNavigator}
              >
                <Menu className={styles.menuGlyph} />
                <ChevronLeft
                  className={styles.backGlyph}
                  data-glyph={
                    covered === "navigator" && pageBeneath === "agents"
                      ? "leaving"
                      : undefined
                  }
                />
                {covered === "navigator" &&
                pageBeneath === "agents" &&
                appSettings ? (
                  <Settings
                    className={styles.nextGlyph}
                    data-glyph="arriving"
                    aria-hidden="true"
                  />
                ) : null}
              </Button>
              {selectedAgent ? (
                <div
                  className={styles.mobileIdentity}
                  role="group"
                  aria-label={[
                    selectedAgent.name,
                    activeSession?.title,
                    activeSession &&
                      `${dictionary.status.label}: ${sessionStatusLabel(
                        activeSession.status,
                        dictionary
                      )}`,
                  ]
                    .filter(Boolean)
                    .join(", ")}
                >
                  <MobileSessionMenu
                    session={activeSession}
                    locale={locale}
                    dictionary={dictionary}
                    availability={sessionActions}
                    handlers={withSessionLinks(
                      sessionMenu,
                      selectedAgent.id,
                      sessionRowMenuCopy(dictionary),
                      (error) => reportActionError(error, onActionError)
                    )}
                    className={styles.mobileIdentityButton}
                    disabled={selectedAgentIsDraft}
                    onNewSession={() =>
                      runAction(
                        () => onCreateSession(selectedAgent.id),
                        onActionError
                      )
                    }
                  >
                    <WorkspaceAgentTile
                      agent={selectedAgent}
                      size={28}
                      watches={
                        activeSession && {
                          id: activeSession.sessionId,
                          status: activeSession.status,
                        }
                      }
                      tells
                    />
                    <span className={styles.mobileIdentityText}>
                      <bdi className={styles.mobileAgentName}>
                        {selectedAgent.name}
                      </bdi>
                      {activeSession ? (
                        <bdi className={styles.mobileSessionName}>
                          {activeSession.title}
                        </bdi>
                      ) : null}
                    </span>
                    {activeSession ? (
                      <StatusDot
                        status={activeSession.status}
                        label={sessionStatusLabel(
                          activeSession.status,
                          dictionary
                        )}
                      />
                    ) : null}
                  </MobileSessionMenu>
                </div>
              ) : (
                <div className={styles.mobileIdentity}>
                  {catalogLoading ? (
                    <Skeleton
                      aria-hidden="true"
                      className="h-11 w-40 rounded-full motion-reduce:animate-none"
                    />
                  ) : (
                    <span className={styles.mobileAgentName}>
                      {dictionary.productName}
                    </span>
                  )}
                </div>
              )}
              <ActivityBell
                ref={headerBellRef}
                {...activityBellProps}
                next={
                  covered === "activity" ? (
                    <SlidersHorizontal />
                  ) : pageBeneath === "sessions" ? (
                    <Ellipsis />
                  ) : undefined
                }
              />
              {environmentLabel ? (
                <span className={styles.environmentLabel}>
                  {environmentLabel}
                </span>
              ) : null}
            </header>
          ) : null}

          {!navigationHidden ? (
            <aside
              className={styles.desktopAgents}
              data-keyboard-region="agents"
              aria-label={dictionary.workspace.agents}
              aria-hidden={modalDrawerOpen || undefined}
              inert={modalDrawerOpen ? true : undefined}
            >
              <AgentsPanel
                {...agentsPanelProps}
                activityButton={
                  <ActivityBell ref={railBellRef} {...activityBellProps} />
                }
                commandsHost
              />
            </aside>
          ) : null}

          <div
            className={styles.conversationColumn}
            aria-hidden={modalDrawerOpen || undefined}
            inert={modalDrawerOpen ? true : undefined}
          >
            {navigationHidden ? skipLink : null}
            {conversationHeader}
            {!navigationHidden && !selectedAgentIsDraft ? (
              <div data-keyboard-region="sessions" className="contents">
                <SessionTabs
                  locale={locale}
                  dictionary={dictionary}
                  openSessions={openSessions}
                  activeThreadId={activeThreadId}
                  selectedAgentId={selectedAgentId}
                  onOpenSession={onOpenSession}
                  onCloseSession={onCloseSession}
                  onCreateSession={onCreateSession}
                  onActionError={onActionError}
                  threadListRuntime={threadListRuntime}
                  sessionActions={sessionActions}
                  surface={surface}
                  sessionMenu={sessionMenu}
                  replaced={inspectorShowsSessions}
                />
              </div>
            ) : null}
            {/* The one Sessions-pane toggle rides the conversation's end edge, so it
              sits beside the inspector and travels with it. An App view in the
              pane brings its own close control instead. */}
            {inspectorAvailable && !sidePanelOpen ? (
              <Button
                className={styles.desktopInspectorToggle}
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={
                  effectiveInspectorOpen
                    ? dictionary.actions.hideAgentDetails
                    : dictionary.actions.showAgentDetails
                }
                aria-controls="workspace-agent-inspector"
                aria-expanded={effectiveInspectorOpen}
                onClick={toggleDesktopInspector}
              >
                {effectiveInspectorOpen ? (
                  <PanelRightClose
                    style={{
                      transform: locale === "he" ? "scaleX(-1)" : undefined,
                    }}
                  />
                ) : (
                  <PanelRightOpen
                    style={{
                      transform: locale === "he" ? "scaleX(-1)" : undefined,
                    }}
                  />
                )}
              </Button>
            ) : null}
            {creatorNotice ? (
              <div className={cn("px-4 pt-3", styles.conversationNotice)}>
                <SystemNotice
                  tone="info"
                  title={creatorNotice}
                  locale={locale}
                />
              </div>
            ) : null}
            {tailnet?.state === "needs_login" ? (
              <div className={cn("px-4 pt-3", styles.conversationNotice)}>
                <TailnetNotice
                  tailnet={tailnet}
                  locale={locale}
                  dictionary={dictionary}
                />
              </div>
            ) : null}
            {/* The ask persists until answered, so it sits above the conversation
              instead of over the composer. */}
            {!navigationHidden && !modalDrawerOpen ? (
              <div className={styles.conversationNotice}>
                <ActivityAsk
                  dictionary={dictionary}
                  settings={browserSettings}
                />
              </div>
            ) : null}
            <main
              className={styles.conversation}
              data-keyboard-region="conversation"
              aria-label={dictionary.workspace.conversation}
            >
              <div
                className={styles.conversationPanel}
                id="workspace-conversation-panel"
                role={inspectorShowsSessions ? "region" : "tabpanel"}
                aria-labelledby={
                  inspectorShowsSessions ? undefined : activeTabId
                }
                aria-label={
                  inspectorShowsSessions ? activeSession?.title : undefined
                }
                tabIndex={-1}
              >
                <OpenAppSettingsContext.Provider
                  value={openSettingsPage("server")}
                >
                  {children}
                </OpenAppSettingsContext.Provider>
              </div>
            </main>
          </div>

          {inspectorAvailable || sidePanelOpen ? (
            <aside
              ref={artifactPanelRef}
              id="workspace-agent-inspector"
              className={styles.desktopInspector}
              data-keyboard-region="inspector"
              aria-label={
                sidePanelOpen
                  ? (sidePanelLabel ?? dictionary.workspace.agentDetails)
                  : dictionary.workspace.agentDetails
              }
              aria-hidden={
                modalDrawerOpen || !effectiveInspectorOpen || undefined
              }
              inert={
                modalDrawerOpen || !effectiveInspectorOpen ? true : undefined
              }
              data-collapsed={effectiveInspectorOpen ? undefined : "true"}
            >
              {sidePanelOpen ? (
                <div
                  className={styles.artifactResizeHandle}
                  role="separator"
                  aria-label={`${dictionary.workspace.resizeArtifact} ${(
                    sidePanelLabel ?? dictionary.workspace.agentDetails
                  ).toLocaleLowerCase(locale)}`}
                  aria-orientation="vertical"
                  aria-valuemin={artifactWidthMin}
                  aria-valuemax={
                    artifactWidthMaximum ??
                    Math.max(artifactWidth ?? 0, artifactWidthDefault)
                  }
                  aria-valuenow={effectiveArtifactWidth ?? artifactWidthDefault}
                  tabIndex={0}
                  onKeyDown={onArtifactResizeKeyDown}
                  onPointerDown={onArtifactResizePointerDown}
                  onPointerMove={onArtifactResizePointerMove}
                  onLostPointerCapture={() => setArtifactResizing(false)}
                />
              ) : null}
              {sidePanelOpen && desktopLayout && sidePanel ? (
                sidePanel
              ) : (
                <InspectorPanel
                  key={selectedAgentId ?? "no-agent"}
                  {...inspectorPanelProps}
                />
              )}
            </aside>
          ) : null}

          {!navigationHidden ? (
            <WorkspaceKeyboard
              locale={locale}
              rootRef={shellRef}
              agents={rosterAgents}
              openSessions={openSessions}
              olderSessions={olderSessions}
              selectedAgentId={selectedAgentId}
              activeThreadId={activeThreadId}
              agentBuilderAvailable={agentBuilderAvailable}
              canCreateSession={
                Boolean(selectedAgentId) && !selectedAgentIsDraft
              }
              onSelectAgent={onSelectAgent}
              onOpenSession={onOpenSession}
              onCreateSession={onCreateSession}
              onOpenAgentBuilder={onOpenAgentBuilder}
              commands={commands}
              surface={surface}
            />
          ) : null}

          {mobileNavigatorOpen ? null : undoBar}

          {!navigationHidden ? (
            <FocusDrawer
              open={mobileNavigatorOpen}
              side="start"
              dir={getLocaleDirection(locale)}
              container={shellRef}
              onSwipeOpen={phoneLayout ? undefined : openMobileNavigator}
              title={
                mobileNavigator.view === "sessions"
                  ? dictionary.workspace.sessions
                  : mobileNavigator.view === "activity"
                    ? dictionary.activity.title
                    : dictionary.workspace.agents
              }
              closeLabel={dictionary.actions.closePanel}
              onClose={() => dispatchMobileNavigator({ type: "DISMISS" })}
              returnFocusRef={agentDrawerTriggerRef}
              chrome={false}
              swipeToClose={!phoneLayout}
              keepMounted={phoneLayout}
              initialFocusSelector="[data-mobile-navigator-heading]"
            >
              <MobileNavigator
                state={mobileNavigator}
                loading={catalogLoading}
                title={dictionary.productName}
                bell={<ActivityBell {...activityBellProps} />}
                activity={{
                  ...activityPanelProps,
                  agents: rosterAgents,
                  onOpened: () => dispatchMobileNavigator({ type: "DISMISS" }),
                }}
                threadListRuntime={threadListRuntime}
                pagedAgentId={pagedAgentId}
                agents={rosterAgents}
                selectedAgentId={selectedAgentId}
                activeThreadId={activeThreadId}
                sessionsByAgentId={
                  [
                    ...navigationCatalog.values(),
                  ] satisfies MobileAgentSessionCatalog[]
                }
                otherAgents={combineAttention(
                  rosterAgents.flatMap(({ id, muted, attention }) =>
                    muted ||
                    !attention ||
                    id ===
                      (mobileNavigator.view === "sessions"
                        ? mobileNavigator.agentId
                        : selectedAgentId)
                      ? []
                      : [attention]
                  )
                )}
                locale={locale}
                copy={mobileNavigatorCopy(dictionary)}
                availability={sessionActions}
                sessionMenu={sessionMenu}
                onActionError={onActionError}
                onSearchSessions={onSearchSessions}
                onStateChange={dispatchMobileNavigator}
                onOpenSession={(agentId, sessionId) =>
                  runAction(
                    () => onOpenSession(sessionId, agentId),
                    onActionError
                  )
                }
                onCreateSession={(agentId) =>
                  runAction(() => onCreateSession(agentId), onActionError)
                }
                onRemoveOpenSession={(agentId, sessionId) =>
                  runAction(
                    () => onCloseSession(sessionId, agentId),
                    onActionError
                  )
                }
                onNewAgent={
                  agentBuilderAvailable
                    ? () => {
                        dispatchMobileNavigator({ type: "DISMISS" })
                        runAction(onOpenAgentBuilder, onActionError)
                      }
                    : undefined
                }
                onManageAgents={
                  onManageAgents
                    ? () => {
                        dispatchMobileNavigator({ type: "DISMISS" })
                        onManageAgents()
                      }
                    : undefined
                }
                settings={appSettings}
                settingsPages={
                  appSettings && host.kind === "app"
                    ? {
                        server: {
                          title: dictionary.nativeApp.settings.address,
                          content: (
                            <Suspense fallback={null}>
                              <AppServerSettings
                                dictionary={dictionary}
                                host={host}
                                tailnet={tailnet}
                              />
                            </Suspense>
                          ),
                        },
                        notifications: {
                          title: dictionary.nativeApp.settings.notifications,
                          content: (
                            <Suspense fallback={null}>
                              <AppNotificationsPage
                                dictionary={dictionary}
                                host={host}
                                settings={browserSettings}
                              />
                            </Suspense>
                          ),
                        },
                      }
                    : undefined
                }
                agentSettings={appSettings ? agentSettings : undefined}
                preferences={
                  <WorkspacePreferences
                    locale={locale}
                    dictionary={dictionary}
                    commandsHost
                  />
                }
                renderAgentIcon={(agent, size) => (
                  <WorkspaceAgentTile
                    agent={agent}
                    size={size}
                    watches={{
                      id: agent.id,
                      status: agent.attention?.failed ? "failed" : agent.status,
                    }}
                  />
                )}
                agentMenu={agentMenu}
                notice={undoBar}
              />
            </FocusDrawer>
          ) : null}

          <FocusDrawer
            open={artifactDrawerOpen}
            side="end"
            dir={getLocaleDirection(locale)}
            container={shellRef}
            title={sidePanelLabel ?? dictionary.workspace.agentDetails}
            closeLabel={dictionary.actions.closePanel}
            onClose={() => onCloseSidePanel?.()}
            chrome={false}
          >
            {sidePanel}
          </FocusDrawer>

          {sessionDialog?.kind === "rename" && onRenameSession ? (
            <SessionRenameDialog
              key={sessionDialog.sessionId}
              open
              locale={locale}
              copy={{
                title: dictionary.actions.renameSessionTitle,
                label: dictionary.actions.sessionTitleLabel,
                save: dictionary.actions.save,
                cancel: dictionary.actions.cancel,
              }}
              sessionTitle={sessionDialog.title}
              finalFocus={() => sessionDialogOpener(sessionDialog.sessionId)}
              onOpenChange={(open) => {
                if (!open) setSessionDialog(null)
              }}
              onSave={(title) => {
                setSessionDialog(null)
                runAction(
                  () => onRenameSession(sessionDialog.sessionId, title),
                  onActionError
                )
              }}
            />
          ) : null}

          {onDiscardDraft && draftDiscard ? (
            <SessionDeleteDialog
              key={draftDiscard.agentId}
              open
              locale={locale}
              copy={{
                title: dictionary.creator.discardTitle,
                description: dictionary.creator.discardDescription,
                confirm: dictionary.actions.discardDraft,
                cancel: dictionary.actions.cancel,
              }}
              sessionTitle={draftDiscard.name}
              onOpenChange={(open) => {
                if (!open) setDraftDiscard(null)
              }}
              onConfirm={() => {
                const { agentId } = draftDiscard
                setDraftDiscard(null)
                runAction(() => onDiscardDraft(agentId), onActionError)
              }}
            />
          ) : null}

          {sessionDialog?.kind === "delete" && onDeleteSession ? (
            <SessionDeleteDialog
              key={sessionDialog.sessionId}
              open
              locale={locale}
              copy={{
                title: dictionary.actions.deleteSessionTitle,
                description: dictionary.actions.deleteSessionDescription,
                confirm: dictionary.actions.deleteSessionConfirm,
                cancel: dictionary.actions.cancel,
              }}
              sessionTitle={sessionDialog.title}
              finalFocus={() => sessionDialogOpener(sessionDialog.sessionId)}
              onOpenChange={(open) => {
                if (!open) setSessionDialog(null)
              }}
              onConfirm={() => {
                setSessionDialog(null)
                runAction(
                  () => onDeleteSession(sessionDialog.sessionId),
                  onActionError
                )
              }}
            />
          ) : null}

          {!navigationHidden && !modalDrawerOpen ? (
            <ActivityNotice
              notice={activity?.notice ?? null}
              dictionary={dictionary}
              onOpen={openActivity}
              onDismiss={() => activity?.dismissNotice()}
            />
          ) : null}
          {!navigationHidden ? (
            <FocusDrawer
              open={activityOpen}
              desktop
              side="end"
              dir={getLocaleDirection(locale)}
              container={shellRef}
              title={dictionary.activity.title}
              closeLabel={dictionary.actions.closePanel}
              onClose={() => setActivityOpen(false)}
              swipeToClose={!phoneLayout}
              returnFocusRef={desktopLayout ? railBellRef : headerBellRef}
            >
              <ActivityPanel
                {...activityPanelProps}
                onOpened={() => setActivityOpen(false)}
              />
            </FocusDrawer>
          ) : null}
        </section>
      </div>
    </Drawer.Provider>
  )
}
