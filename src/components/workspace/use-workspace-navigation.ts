import { useStableHandlers } from "@/hooks/use-stable-handlers"
import { useWorkspaceCatalog } from "./use-workspace-catalog"
import { useAvatarAllocation } from "./use-avatar-allocation"
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react"
import { useLocation, useNavigate } from "react-router"
import type { AssistantRuntime } from "@assistant-ui/react"
import {
  resolveAgentIcons,
  visibilityPatch,
} from "@/components/agent-icons/allocation"
import type {
  HarnessRuntime,
  SessionActionCapabilities,
  SessionMetadata,
  TodoItem,
  WorkspaceActivityEvent,
} from "@/runtime-adapters/contracts"
import type { Dictionary } from "@/lib/i18n/dictionary"
import type { Locale } from "@/lib/i18n/config"
import {
  nextSessionEligibilityBoundary,
  resolveSessionSelection,
} from "@/runtime-adapters/session-policy"
import {
  buildAgentSessionView,
  agentStatusFromSessions,
  agentUnreadFromSessions,
} from "@/lib/workspace-view-model"
import { attentionLevel } from "@/lib/attention-level"
import {
  buildWorkspacePathname,
  parseWorkspacePathname,
  workspaceHref,
  type WorkspaceSelection,
} from "@/lib/workspace-routing"
import {
  neighborAfterClose,
  restoreBackgroundLastSelected,
  useSessionTabUndo,
} from "./session-tab-undo"
import { readLastLocation, useRememberLocation } from "./last-location"
import { buildWorkspaceNavigationCatalog } from "./workspace-navigation-catalog"
import {
  getAgentCreator,
  isRosterAgent,
} from "@/runtime-adapters/agent-identity"
import {
  draftAgentId,
  draftSessionId,
  isDraftAgentId,
  nextDraftExpiry,
  PENDING_DRAFT_AGENT_ID,
  projectDraftAgents,
} from "@/runtime-adapters/draft-agents"

const emptySessions: SessionMetadata[] = []
const emptyTodos: TodoItem[] = []
const MAX_TIMEOUT_MS = 2_147_483_647
/** A created Agent can reach the native catalog a moment after its receipt. */
const CREATED_AGENT_CATALOG_RETRY_MS = 1_000

const noSessionActions: SessionActionCapabilities = {
  rename: false,
  archive: false,
  delete: false,
  pin: false,
  unread: false,
}

/**
 * Assistant UI refuses to archive or unarchive a thread whose local status
 * already disagrees with the request. Reloading the list settles which side is
 * stale, so that one error is worth a single retry.
 */
function isThreadStatusError(reason: unknown) {
  return reason instanceof Error && reason.message.includes("has status")
}

function readBrowserPathname() {
  return window.location.pathname
}

function wait(delayMs: number) {
  return new Promise<void>((resolve) => window.setTimeout(resolve, delayMs))
}

function useThreadListState(runtime: AssistantRuntime) {
  const subscribe = useCallback(
    (listener: () => void) => runtime.threads.subscribe(listener),
    [runtime]
  )
  const getSnapshot = useCallback(() => runtime.threads.getState(), [runtime])

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

/**
 * Whether the thread on screen holds no message once loaded: a draft bound to
 * a Session that stores none of its turns is still a draft, not a Session row.
 */
function useMainThreadEmpty(runtime: AssistantRuntime) {
  const subscribe = useCallback(
    (listener: () => void) => runtime.thread.subscribe(listener),
    [runtime]
  )
  const getSnapshot = useCallback(() => {
    const { isLoading, messages } = runtime.thread.getState()
    return !isLoading && messages.length === 0
  }, [runtime])

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

function toError(error: unknown) {
  return error instanceof Error ? error : new Error(String(error))
}

/**
 * A Map that reports each real change, so render can read a copy while
 * handlers and effects keep reading and writing the live Map synchronously.
 */
class ReportingMap<K, V> extends Map<K, V> {
  constructor(private readonly onChange: (current: ReadonlyMap<K, V>) => void) {
    super()
  }

  override set(key: K, value: V) {
    if (this.has(key) && this.get(key) === value) return this
    super.set(key, value)
    this.onChange(new Map(this))
    return this
  }

  override delete(key: K) {
    if (!super.delete(key)) return false
    this.onChange(new Map(this))
    return true
  }
}

type SessionSnapshot = {
  key: string
  sessions: SessionMetadata[]
  error: Error | null
}

type TodoSnapshot = {
  key: string
  todos: TodoItem[]
  error: Error | null
}

type ConversationDraftSelection = {
  agentId: string
  sessionId: string | null
}

/** Coordinates URL selection and provider-owned Session metadata, never messages. */
export function useWorkspaceNavigation({
  bundle,
  locale,
  dictionary,
  now,
  readNow,
}: {
  bundle: Pick<
    HarnessRuntime,
    "assistantRuntime" | "workspace" | "createSessionDraft" | "forkSession"
  >
  locale: Locale
  dictionary: Dictionary
  now: Date
  readNow: () => Date
}) {
  const { assistantRuntime: runtime, workspace, createSessionDraft } = bundle
  const location = useLocation()
  const navigate = useNavigate()
  const pathname = location.pathname || "/"
  const threadState = useThreadListState(runtime)
  const mainThreadEmpty = useMainThreadEmpty(runtime)
  const [sessionSnapshot, setSessionSnapshot] = useState<SessionSnapshot>({
    key: "",
    sessions: [],
    error: null,
  })
  // A tab opened at `/` reopens where this browser was last used, for its
  // first route only.
  const [restoredPathname] = useState(() =>
    pathname === "/" ? readLastLocation() : null
  )
  const restorePending = useRef(restoredPathname !== null)
  useRememberLocation(pathname)
  // A deep link names its Agent before the route applies, so History scopes
  // that Agent's catalog first instead of the default Agent's.
  const [preferredAgentId, setPreferredAgentId] = useState<string | null>(
    () => parseWorkspacePathname(restoredPathname ?? pathname)?.agentId ?? null
  )
  // A notice belongs to the place it was raised.
  const [raisedNotice, setRaisedNotice] = useState<
    { text: string; pathname: string } | undefined
  >(undefined)
  const creatorNotice =
    raisedNotice?.pathname === pathname ? raisedNotice.text : undefined
  const [manuallyOpened, setManuallyOpened] = useState<
    Record<string, string[]>
  >({})
  // The phone lists one Agent's Sessions without selecting it.
  const [browsedAgentId, setBrowsedAgentId] = useState<string | null>(null)
  const [dismissedTabs, setDismissedTabs] = useState<Record<string, string[]>>(
    {}
  )
  // A pinned tab can still be closed, but only until its Session is next
  // active. Remembering the `updatedAt` each dismissal saw is what dates it.
  const [pinnedDismissedAt, setPinnedDismissedAt] = useState<
    Readonly<Record<string, string>>
  >({})
  const tabUndo = useSessionTabUndo()
  // An action's failure is that action's alone; a thread list that cannot
  // reload is the workspace's, and Retry is what clears it.
  const [actionError, setActionError] = useState<Error | null>(null)
  const [threadListError, setThreadListError] = useState<Error | null>(null)
  // The runtime's answer for one workspace and refresh; any other pair still
  // waits for its own, so its actions read null and stay hidden meanwhile.
  const [sessionActionsAnswer, setSessionActionsAnswer] = useState<{
    workspace: HarnessRuntime["workspace"]
    refreshKey: number
    actions: SessionActionCapabilities
  } | null>(null)
  const reconciledDisagreement = useRef<string | null>(null)
  const [catalogSessionIds, setCatalogSessionIds] = useState<readonly string[]>(
    []
  )
  const [todoSnapshot, setTodoSnapshot] = useState<TodoSnapshot>({
    key: "",
    todos: [],
    error: null,
  })
  const [todoSubscriptionKey, setTodoSubscriptionKey] = useState(0)
  const [refreshKey, setRefreshKey] = useState(0)
  const {
    agents,
    setAgents,
    avatarEditableIds,
    muteEditableIds,
    reloadCatalog,
    agentsLoading,
    setAgentsLoading,
    agentError,
    setAgentError,
  } = useWorkspaceCatalog(workspace, refreshKey)
  const initialNowMs = now.getTime()
  const [clockSnapshot, setClockSnapshot] = useState(() => ({
    seedMs: initialNowMs,
    current: now,
  }))
  const eligibilityNow =
    clockSnapshot.seedMs === initialNowMs ? clockSnapshot.current : now
  // null remembers an intentionally empty tab strip; undefined permits initial history fallback.
  // Render reads `lastSelectedView`, the copy the Map reports on each change.
  const [lastSelectedView, setLastSelectedView] = useState<
    ReadonlyMap<string, string | null>
  >(() => new Map())
  const lastSelected = useRef(
    new ReportingMap<string, string | null>(setLastSelectedView)
  )
  const desiredThread = useRef<string | null>(null)
  const localDraftAgent = useRef<string | null>(null)
  const localDraftId = useRef<string | null>(null)
  const localDraftRemoteId = useRef<string | null>(null)
  const localDraftOperation = useRef<symbol | null>(null)
  /** The started interview whose Session is named once its first turn ends. */
  const unnamedInterview = useRef<{
    sessionId: string
    itemId: string
  } | null>(null)
  const [conversationDraft, setConversationDraft] =
    useState<ConversationDraftSelection | null>(null)
  const pendingSelection = useRef<symbol | null>(null)
  const appliedPathname = useRef<string | null>(null)
  const routeTransitionPathname = useRef<string | null>(null)
  const agentCreator = getAgentCreator(agents)
  /**
   * The pending draft is the creator's own local thread while the operator is
   * on its row. An explicit creator route stays the creator's own Session.
   */
  // While the operator holds a creator interview, the preference already names
  // the row it wants: the sentinel until the interview has a Session, then that
  // Session's draft id. Projecting exactly that id keeps the row present across
  // promotion, so selection never falls back while Session metadata catches up.
  const pendingDraftAgentId =
    agentCreator &&
    conversationDraft?.agentId === agentCreator.id &&
    preferredAgentId !== null &&
    isDraftAgentId(preferredAgentId)
      ? preferredAgentId
      : undefined
  // Drafts are derived from the last published metadata rather than the current
  // query, so a selected draft survives a Session metadata refresh.
  const publishedSessions = sessionSnapshot.sessions
  // A draft is named by its interview's own title, so this keeps the title a
  // thread has, never the untitled fallback the Session lists show.
  const threadTitles = useMemo(
    () =>
      new Map(
        Object.values(threadState.threadItems).map((item) => [
          item.remoteId ?? item.externalId ?? item.id,
          item.title,
        ])
      ),
    [threadState.threadItems]
  )
  const draftProjection = useMemo(
    () =>
      projectDraftAgents({
        creator: agentCreator,
        agents,
        sessions: publishedSessions,
        openSessionId: preferredAgentId
          ? draftSessionId(preferredAgentId)
          : undefined,
        now: eligibilityNow.getTime(),
        name: dictionary.actions.newAgent,
        draftLabel: dictionary.creator.draftDescription,
        locale,
        titles: threadTitles,
        pendingDraftAgentId,
      }),
    [
      agentCreator,
      agents,
      pendingDraftAgentId,
      preferredAgentId,
      dictionary.actions.newAgent,
      dictionary.creator.draftDescription,
      eligibilityNow,
      locale,
      publishedSessions,
      threadTitles,
    ]
  )
  // Icons resolve once per catalog, over the Agents the roster shows; every
  // place that draws an Agent reads the same resolution.
  const avatarInputs = useMemo(() => {
    const editable = new Set(avatarEditableIds)
    return agents.filter(isRosterAgent).map(({ id, avatar }) => ({
      id,
      avatar,
      avatarEditable: editable.has(id),
    }))
  }, [agents, avatarEditableIds])
  const agentIcons = useMemo(
    () => resolveAgentIcons(avatarInputs),
    [avatarInputs]
  )
  useAvatarAllocation({
    workspace,
    agents: avatarInputs,
    ready: !agentsLoading && !agentError,
    onConflict: () => void reloadCatalog(),
  })
  const navigableAgents = draftProjection.agents
  const defaultAgentId = agents.find(isRosterAgent)?.id ?? null
  const selectedAgentId = navigableAgents.some(
    ({ id }) => id === preferredAgentId
  )
    ? preferredAgentId
    : defaultAgentId
  const selectedAgentIsDraft = selectedAgentId
    ? isDraftAgentId(selectedAgentId)
    : false
  // A draft row is only ever a projection of the creator, so the creator owns
  // everything the provider must answer for while such a row is selected.
  const selectedProviderAgentId = selectedAgentIsDraft
    ? agentCreator?.id
    : selectedAgentId
  // The Agent whose History is on screen: the one the phone browses, or else
  // the selected one. On a runtime that pages one Agent's catalog at a time,
  // only that Agent's History has a further page to read (see
  // scopeSessionCatalog below).
  const historyAgentId = browsedAgentId ?? selectedProviderAgentId
  const pagedAgentId = workspace.scopeSessionCatalog
    ? (historyAgentId ?? undefined)
    : undefined

  const runtimeThreads = useMemo(() => {
    // Archived threads carry Session metadata and titles too, so the archived
    // list can name them.
    const ids = [
      ...new Set([...threadState.threadIds, ...threadState.archivedThreadIds]),
    ]
    return ids.map((sessionId) => {
      const item = threadState.threadItems[sessionId]
      return {
        sessionId: item?.remoteId ?? item?.externalId ?? sessionId,
        title: item?.title?.trim() || dictionary.actions.newSession,
        status: item?.status,
      }
    })
  }, [
    dictionary.actions.newSession,
    threadState.archivedThreadIds,
    threadState.threadIds,
    threadState.threadItems,
  ])
  const runtimeThreadIds = useMemo(
    () => runtimeThreads.map(({ sessionId }) => sessionId),
    [runtimeThreads]
  )
  const mainItem = threadState.threadItems[threadState.mainThreadId]
  const mainItemId = mainItem?.id
  const openSessionId = mainItem?.remoteId ?? mainItem?.externalId
  // A draft keeps its local id once bound, so one bound to a Session that holds
  // none of its messages renders as the conversation but lists no row.
  const mainRemoteId = mainItem?.remoteId
  const unsentDraftIds = useMemo(
    () =>
      new Set(
        mainRemoteId !== undefined &&
          mainItemId !== mainRemoteId &&
          mainThreadEmpty
          ? [mainRemoteId]
          : []
      ),
    [mainItemId, mainRemoteId, mainThreadEmpty]
  )
  // A reload lists page one only, so a shown Session can drop out of the
  // thread list; its metadata is still read, so the conversation stays up.
  // One not shown yet waits for the list: mounting it sooner races its replay.
  const keepsOpenSession =
    openSessionId !== undefined &&
    !runtimeThreadIds.includes(openSessionId) &&
    sessionSnapshot.sessions.some(
      ({ sessionId }) => sessionId === openSessionId
    )
  const sessionQueryIds = useMemo(
    () =>
      keepsOpenSession && openSessionId
        ? [...runtimeThreadIds, openSessionId]
        : runtimeThreadIds,
    [keepsOpenSession, openSessionId, runtimeThreadIds]
  )
  const sessionQueryKey = `${refreshKey}:${sessionQueryIds.join("\u001f")}`
  const sessionSnapshotIsCurrent = sessionSnapshot.key === sessionQueryKey
  // While a changed list's metadata loads, the previous snapshot keeps the
  // rows still queried, so neither History nor the open conversation blanks.
  const sessions = useMemo(() => {
    if (sessionSnapshotIsCurrent) return draftProjection.sessions
    if (!sessionSnapshot.key.startsWith(`${refreshKey}:`)) return emptySessions
    const queried = new Set(sessionQueryIds)
    return draftProjection.sessions.filter(({ sessionId }) =>
      queried.has(sessionId)
    )
  }, [
    draftProjection.sessions,
    refreshKey,
    sessionQueryIds,
    sessionSnapshot.key,
    sessionSnapshotIsCurrent,
  ])
  const sessionError = sessionSnapshotIsCurrent ? sessionSnapshot.error : null
  const sessionsLoading =
    threadState.isLoading ||
    (sessionQueryIds.length > 0 && !sessionSnapshotIsCurrent)
  const titles = useMemo(
    () =>
      new Map(runtimeThreads.map(({ sessionId, title }) => [sessionId, title])),
    [runtimeThreads]
  )
  const activeThreadId =
    mainItem?.remoteId ??
    mainItem?.externalId ??
    (sessions.some(({ sessionId }) => sessionId === threadState.mainThreadId)
      ? threadState.mainThreadId
      : null)
  const visibleThreadId =
    activeThreadId &&
    sessions.some(
      (session) =>
        session.sessionId === activeThreadId &&
        session.agentId === selectedAgentId
    )
      ? activeThreadId
      : null
  const conversationThreadId = conversationDraft
    ? conversationDraft.agentId === selectedProviderAgentId &&
      conversationDraft.sessionId !== null &&
      mainItemId === conversationDraft.sessionId
      ? conversationDraft.sessionId
      : null
    : visibleThreadId
  // Automatic selection never lands on an archived Session, but the operator
  // may still be reading the one on screen.
  const listedSessions = useMemo(
    () =>
      sessions.filter(
        (session) =>
          session.archived !== true || session.sessionId === visibleThreadId
      ),
    [sessions, visibleThreadId]
  )

  /**
   * Dismissals as the lists should read them now: a pinned Session's dismissal
   * expires as soon as the Session moves on, so its tab comes back when it is
   * next active. A dismissal nobody dated stays in force.
   */
  const liveDismissedTabs = useMemo(() => {
    const byThread = new Map(
      sessions.map((session) => [session.sessionId, session] as const)
    )
    return Object.fromEntries(
      Object.entries(dismissedTabs).map(([agentId, sessionIds]) => [
        agentId,
        sessionIds.filter((sessionId) => {
          const session = byThread.get(sessionId)
          if (session?.pinned !== true) return true
          const dismissedAt = pinnedDismissedAt[sessionId] ?? ""
          return !(Date.parse(session.updatedAt) > Date.parse(dismissedAt))
        }),
      ])
    )
  }, [dismissedTabs, pinnedDismissedAt, sessions])

  const updateRoute = useCallback(
    (selection: WorkspaceSelection, mode: "push" | "replace") => {
      const targetPathname = buildWorkspacePathname(selection)
      routeTransitionPathname.current = null
      appliedPathname.current = targetPathname
      const href = workspaceHref(window.location.href, selection)
      void navigate(href, { replace: mode === "replace" })
    },
    [navigate]
  )

  useEffect(() => {
    const boundary = Math.min(
      nextSessionEligibilityBoundary(sessions, eligibilityNow) ??
        Number.POSITIVE_INFINITY,
      nextDraftExpiry(
        publishedSessions,
        agentCreator?.id,
        agents,
        eligibilityNow.getTime()
      ) ?? Number.POSITIVE_INFINITY
    )
    if (!Number.isFinite(boundary)) return

    const delay = Math.min(
      Math.max(0, boundary - readNow().getTime()),
      MAX_TIMEOUT_MS
    )
    const timeout = window.setTimeout(() => {
      setClockSnapshot({ seedMs: initialNowMs, current: readNow() })
    }, delay)

    return () => window.clearTimeout(timeout)
  }, [
    agentCreator?.id,
    agents,
    eligibilityNow,
    initialNowMs,
    publishedSessions,
    readNow,
    sessions,
  ])

  /**
   * Re-reads the roster after a write. A runtime with a management catalog is
   * read through it, which knows what a roster read does not, such as which
   * Agents are archived; resolves undefined when that read failed, which the
   * catalog reports as its own error.
   */
  const refreshAgentCatalog = useCallback(async () => {
    if (workspace.listAgentCatalog) return reloadCatalog()
    const next = await workspace.refreshAgents()
    setAgents(next)
    return next
  }, [reloadCatalog, setAgents, workspace])

  /** Forgets the open local draft, leaving provider-owned selection alone. */
  const clearLocalDraft = useCallback(() => {
    localDraftOperation.current = null
    localDraftAgent.current = null
    localDraftId.current = null
    localDraftRemoteId.current = null
    setConversationDraft(null)
  }, [])

  const selectRuntimeThread = useCallback(
    async (sessionId: string) => {
      clearLocalDraft()
      const operation = Symbol("selection")
      pendingSelection.current = operation
      desiredThread.current = sessionId
      const settle = () => {
        if (pendingSelection.current === operation)
          pendingSelection.current = null
      }
      const supersededBy = () => {
        const latestDesired = desiredThread.current
        return latestDesired && latestDesired !== sessionId
          ? latestDesired
          : null
      }
      // A catch-and-rethrow rather than `finally`, and no conditional
      // expression inside `try`: React Compiler cannot compile either yet.
      try {
        await runtime.threads.switchToThread(sessionId)
        const latestDesired = supersededBy()
        if (latestDesired) {
          await runtime.threads.switchToThread(latestDesired)
        }
      } catch (error) {
        settle()
        throw error
      }
      settle()
    },
    [clearLocalDraft, runtime]
  )
  const switchToNewThread = useCallback(
    async (agentId: string) => {
      const operation = Symbol("local-draft")
      localDraftOperation.current = operation
      localDraftAgent.current = agentId
      localDraftId.current = null
      localDraftRemoteId.current = null
      setConversationDraft({ agentId, sessionId: null })

      const publishDraft = (draftId: string) => {
        const state = runtime.threads.getState()
        const selectedItem = state.threadItems[state.mainThreadId]
        if (
          localDraftOperation.current !== operation ||
          localDraftAgent.current !== agentId ||
          (state.mainThreadId !== draftId && selectedItem?.id !== draftId)
        ) {
          return
        }
        localDraftId.current = draftId
        setConversationDraft({ agentId, sessionId: draftId })
      }

      // Outside `try`: React Compiler cannot compile optional chaining there.
      const createDraft = () => createSessionDraft?.(agentId)
      try {
        const draftId = await createDraft()
        if (draftId) {
          publishDraft(draftId)
          return true
        }
        await runtime.threads.switchToNewThread()
        publishDraft(runtime.threads.getState().mainThreadId)
        return false
      } catch (error) {
        if (localDraftOperation.current === operation) clearLocalDraft()
        throw error
      }
    },
    [clearLocalDraft, createSessionDraft, runtime]
  )
  /** An Agent's default place: its New session, routed the way `mode` says. */
  const openNewSession = useCallback(
    async (agentId: string, mode: "push" | "replace") => {
      lastSelected.current.set(agentId, null)
      desiredThread.current = null
      updateRoute({ agentId, sessionId: null }, mode)
      return switchToNewThread(agentId)
    },
    [switchToNewThread, updateRoute]
  )

  useEffect(() => {
    const agentId = localDraftAgent.current
    if (!agentId || !activeThreadId || mainItemId !== localDraftId.current)
      return
    if (localDraftRemoteId.current === activeThreadId) return
    localDraftRemoteId.current = activeThreadId
    localDraftOperation.current = null
    // A promoted interview becomes the draft row that owns its new Session;
    // the creator itself is never a place the operator can be.
    const isInterview = agentId === agentCreator?.id
    const rowAgentId = isInterview ? draftAgentId(activeThreadId) : agentId
    if (isInterview && mainItemId)
      unnamedInterview.current = {
        sessionId: activeThreadId,
        itemId: mainItemId,
      }
    setPreferredAgentId(rowAgentId)
    setManuallyOpened((current) => ({
      ...current,
      [rowAgentId]: [
        ...new Set([...(current[rowAgentId] ?? []), activeThreadId]),
      ],
    }))
    lastSelected.current.set(rowAgentId, activeThreadId)
    updateRoute({ agentId: rowAgentId, sessionId: activeThreadId }, "replace")
  }, [activeThreadId, agentCreator?.id, mainItemId, updateRoute])

  useEffect(() => {
    if (
      !visibleThreadId ||
      activeThreadId !== visibleThreadId ||
      !localDraftId.current ||
      mainItemId !== localDraftId.current
    )
      return
    clearLocalDraft()
  }, [activeThreadId, clearLocalDraft, mainItemId, visibleThreadId])

  useEffect(() => {
    if (threadState.isLoading) return
    let active = true
    let generation = 0

    const publish = (metadata: SessionMetadata[]) => {
      if (!active) return
      generation += 1
      setSessionSnapshot({
        key: sessionQueryKey,
        sessions: metadata,
        error: null,
      })
    }
    const publishError = (reason: unknown) => {
      if (!active) return
      generation += 1
      setSessionSnapshot({
        key: sessionQueryKey,
        sessions: [],
        error: toError(reason),
      })
    }

    let unsubscribe: (() => void) | undefined
    if (workspace.subscribeSessionMetadata) {
      try {
        unsubscribe = workspace.subscribeSessionMetadata(
          sessionQueryIds,
          publish,
          publishError
        )
      } catch (reason) {
        // Bound outside the closure: React Compiler cannot capture a catch
        // parameter yet.
        const error = reason
        queueMicrotask(() => publishError(error))
      }
    }

    generation += 1
    const loadGeneration = generation
    void workspace
      .getSessionMetadata(sessionQueryIds)
      .then((metadata) => {
        if (active && generation === loadGeneration) {
          setSessionSnapshot({
            key: sessionQueryKey,
            sessions: metadata,
            error: null,
          })
        }
      })
      .catch((reason: unknown) => {
        if (active && generation === loadGeneration) {
          setSessionSnapshot({
            key: sessionQueryKey,
            sessions: [],
            error: toError(reason),
          })
        }
      })
    return () => {
      active = false
      generation += 1
      unsubscribe?.()
    }
  }, [sessionQueryIds, sessionQueryKey, threadState.isLoading, workspace])

  const scopedCatalogAgent = useRef<string | null>(null)
  /**
   * History pages one Agent's Sessions. Naming a different Agent reloads the
   * thread list, so its cursor, and "Load more" with it, is that Agent's.
   */
  const scopeSessionCatalog = useCallback(
    (agentId: string) => {
      if (!workspace.scopeSessionCatalog) return
      if (scopedCatalogAgent.current === agentId) return
      scopedCatalogAgent.current = agentId
      workspace.scopeSessionCatalog(agentId)
      void runtime.threads.reload().catch((reason: unknown) => {
        setThreadListError(toError(reason))
      })
    },
    [runtime, workspace]
  )

  useEffect(() => {
    if (historyAgentId) scopeSessionCatalog(historyAgentId)
  }, [historyAgentId, scopeSessionCatalog])

  useEffect(() => {
    if (readBrowserPathname() !== pathname) return
    if (agentsLoading || threadState.isLoading || sessionsLoading) return
    if (
      localDraftAgent.current &&
      !activeThreadId &&
      appliedPathname.current !== pathname &&
      routeTransitionPathname.current !== pathname
    ) {
      // Only Back and Forward move the route without `updateRoute`: they
      // leave the New session for the place they name.
      clearLocalDraft()
    }
    const localDraftAgentId = localDraftAgent.current
    if (localDraftAgentId && !activeThreadId) {
      // A pending draft keeps its own row; others keep their own Agent.
      const rowAgentId =
        preferredAgentId === PENDING_DRAFT_AGENT_ID
          ? PENDING_DRAFT_AGENT_ID
          : localDraftAgentId
      if (selectedAgentId !== rowAgentId) setPreferredAgentId(rowAgentId)
      lastSelected.current.set(localDraftAgentId, null)
      const selection = { agentId: rowAgentId, sessionId: null }
      const canonicalPathname = buildWorkspacePathname(selection)
      if (pathname !== canonicalPathname) updateRoute(selection, "replace")
      else appliedPathname.current = canonicalPathname
      return
    }
    if (appliedPathname.current !== pathname) {
      if (routeTransitionPathname.current === pathname) return
      routeTransitionPathname.current = pathname
      const requested = parseWorkspacePathname(
        restorePending.current && pathname === "/" && restoredPathname
          ? restoredPathname
          : pathname
      )
      restorePending.current = false
      const requestedAgent = requested?.agentId
        ? navigableAgents.find(({ id }) => id === requested.agentId)
        : undefined
      const agentId = requestedAgent?.id ?? defaultAgentId
      if (!agentId) {
        routeTransitionPathname.current = null
        appliedPathname.current = pathname
        return
      }

      const knownSession = requested?.sessionId
        ? sessions.find(({ sessionId }) => sessionId === requested.sessionId)
        : undefined
      // A Session the browser has not listed is known only to the URL: the
      // runtime resolves it from the provider's catalog, and one the catalog
      // cannot answer for normalizes below like any stale route.
      const unlistedSession =
        requested?.sessionId && !knownSession ? requested.sessionId : undefined
      // A route that names no Session this Agent owns opens its New session.
      const sessionId =
        (knownSession?.agentId === agentId
          ? knownSession.sessionId
          : undefined) ??
        unlistedSession ??
        null
      setPreferredAgentId(agentId)
      if (sessionId) {
        setDismissedTabs((current) => ({
          ...current,
          [agentId]: (current[agentId] ?? []).filter(
            (candidate) => candidate !== sessionId
          ),
        }))
        setManuallyOpened((current) => ({
          ...current,
          [agentId]: [...new Set([...(current[agentId] ?? []), sessionId])],
        }))
      }
      lastSelected.current.set(agentId, sessionId)
      // The runtime looks for an unlisted Session in its Agent's own catalog.
      if (unlistedSession) scopeSessionCatalog(agentId)
      const selection = { agentId, sessionId }
      const canonicalPathname = buildWorkspacePathname(selection)
      const select = sessionId
        ? selectRuntimeThread(sessionId)
        : switchToNewThread(agentId)
      void select
        .then(() => {
          if (routeTransitionPathname.current !== pathname) return
          routeTransitionPathname.current = null
          if (readBrowserPathname() !== pathname) return
          if (canonicalPathname !== pathname) {
            updateRoute(selection, "replace")
          } else {
            appliedPathname.current = canonicalPathname
          }
        })
        .catch((reason: unknown) => {
          if (routeTransitionPathname.current !== pathname) return
          routeTransitionPathname.current = null
          // A URL can name a Session the provider no longer has. It opens the
          // Agent's New session instead of stranding the operator.
          if (sessionId === unlistedSession) {
            void openNewSession(agentId, "replace").catch((error: unknown) =>
              setActionError(toError(error))
            )
            return
          }
          setActionError(toError(reason))
        })
      return
    }
    if (!selectedAgentId) return
    if (localDraftAgent.current) return
    // Browser navigation can supersede an in-flight adapter switch. Only
    // automatic selection repair waits for that switch to settle.
    if (pendingSelection.current) return
    const selectedSession = activeThreadId
      ? sessions.find(({ sessionId }) => sessionId === activeThreadId)
      : undefined
    const manual = new Set([...(manuallyOpened[selectedAgentId] ?? [])])
    const dismissed = new Set(liveDismissedTabs[selectedAgentId] ?? [])
    const openSessions = buildAgentSessionView({
      agentId: selectedAgentId,
      sessions,
      manuallyOpenedThreadIds: manual,
      titles,
      now: eligibilityNow,
      untitledLabel: dictionary.actions.newSession,
      visibleThreadId,
    }).openSessions.filter(({ sessionId }) => !dismissed.has(sessionId))
    if (
      selectedSession?.agentId === selectedAgentId &&
      !dismissed.has(selectedSession.sessionId)
    ) {
      if (
        !openSessions.some(
          ({ sessionId }) => sessionId === selectedSession.sessionId
        ) &&
        !lastSelected.current.has(selectedAgentId)
      ) {
        setManuallyOpened((current) => ({
          ...current,
          [selectedAgentId]: [
            ...new Set([
              ...(current[selectedAgentId] ?? []),
              selectedSession.sessionId,
            ]),
          ],
        }))
      }
      lastSelected.current.set(selectedAgentId, selectedSession.sessionId)
      return
    }

    const nextThread =
      openSessions.length === 0 &&
      lastSelected.current.get(selectedAgentId) === null
        ? null
        : resolveSessionSelection({
            agentId: selectedAgentId,
            sessions: listedSessions.filter(
              ({ sessionId }) => !dismissed.has(sessionId)
            ),
            activeSessions: openSessions,
            lastSelectedThreadId: dismissed.has(
              lastSelected.current.get(selectedAgentId) ?? ""
            )
              ? undefined
              : lastSelected.current.get(selectedAgentId),
          })
    // Repairing the selection is the workspace's own doing, not an action,
    // so its failure is the workspace's, and Retry runs the repair again.
    const repairFailed = (reason: unknown) =>
      setThreadListError(toError(reason))
    if (nextThread) {
      void selectRuntimeThread(nextThread).catch(repairFailed)
    } else if (activeThreadId) {
      desiredThread.current = null
      void switchToNewThread(selectedAgentId).catch(repairFailed)
    }
  }, [
    activeThreadId,
    preferredAgentId,
    navigableAgents,
    agentsLoading,
    dictionary.actions.newSession,
    defaultAgentId,
    liveDismissedTabs,
    listedSessions,
    manuallyOpened,
    eligibilityNow,
    visibleThreadId,
    selectRuntimeThread,
    selectedAgentId,
    sessions,
    sessionsLoading,
    threadState.isLoading,
    titles,
    runtime,
    scopeSessionCatalog,
    switchToNewThread,
    clearLocalDraft,
    openNewSession,
    restoredPathname,
    pathname,
    updateRoute,
  ])

  useEffect(() => {
    let active = true
    if (!visibleThreadId || !workspace.subscribeTodos) return

    const subscriptionKey = `${visibleThreadId}:${todoSubscriptionKey}`

    try {
      const unsubscribe = workspace.subscribeTodos(
        visibleThreadId,
        (nextTodos) => {
          if (active) {
            setTodoSnapshot({
              key: subscriptionKey,
              todos: nextTodos,
              error: null,
            })
          }
        },
        (reason) => {
          if (active) {
            setTodoSnapshot({
              key: subscriptionKey,
              todos: [],
              error: toError(reason),
            })
          }
        }
      )
      return () => {
        active = false
        unsubscribe()
      }
    } catch (reason) {
      // Bound outside the closure: React Compiler cannot capture a catch
      // parameter yet.
      const error = toError(reason)
      queueMicrotask(() => {
        if (active) {
          setTodoSnapshot({
            key: subscriptionKey,
            todos: [],
            error,
          })
        }
      })
      return () => {
        active = false
      }
    }
  }, [todoSubscriptionKey, visibleThreadId, workspace])

  // A runtime that declares nothing, or cannot answer, offers no Session
  // actions; the workspace itself stays usable either way.
  useEffect(() => {
    const read = workspace.sessionActionCapabilities
    if (!read) return
    let active = true
    const answer = (actions: SessionActionCapabilities) => {
      if (active) setSessionActionsAnswer({ workspace, refreshKey, actions })
    }
    void read
      .call(workspace)
      .then(answer)
      .catch(() => answer(noSessionActions))
    return () => {
      active = false
    }
  }, [refreshKey, workspace])
  const sessionActions = !workspace.sessionActionCapabilities
    ? noSessionActions
    : sessionActionsAnswer?.workspace === workspace &&
        sessionActionsAnswer.refreshKey === refreshKey
      ? sessionActionsAnswer.actions
      : null

  useEffect(() => {
    if (!workspace.subscribeSessionCatalog) return
    return workspace.subscribeSessionCatalog(setCatalogSessionIds)
  }, [workspace])

  // Archival can change, and Sessions can appear, outside this browser. When
  // provider metadata or its catalog page disagrees with the loaded thread
  // list, one reload settles which of them is stale.
  useEffect(() => {
    if (threadState.isLoading) return
    const disagreeing = [
      ...runtimeThreads
        .filter(({ sessionId, status }) => {
          if (status !== "regular" && status !== "archived") return false
          const archived = sessions.find(
            (session) => session.sessionId === sessionId
          )?.archived
          return archived !== undefined && archived !== (status === "archived")
        })
        .map(({ sessionId }) => sessionId),
      ...catalogSessionIds.filter(
        (sessionId) => !runtimeThreadIds.includes(sessionId)
      ),
    ]
    if (disagreeing.length === 0) {
      reconciledDisagreement.current = null
      return
    }
    const key = disagreeing.join("\u001f")
    if (reconciledDisagreement.current === key) return
    reconciledDisagreement.current = key
    void runtime.threads.reload().catch((reason: unknown) => {
      setThreadListError(toError(reason))
    })
  }, [
    catalogSessionIds,
    runtime,
    runtimeThreadIds,
    runtimeThreads,
    sessions,
    threadState.isLoading,
  ])

  const todoQueryKey = `${visibleThreadId ?? ""}:${todoSubscriptionKey}`
  const todoSnapshotIsCurrent = todoSnapshot.key === todoQueryKey
  const todos = todoSnapshotIsCurrent ? todoSnapshot.todos : emptyTodos
  const todoError = todoSnapshotIsCurrent ? todoSnapshot.error : null

  const displayAgents = navigableAgents.map((agent) => {
    const status = agentStatusFromSessions(agent, sessions)
    return {
      ...agent,
      avatar: agentIcons.get(agent.id)?.token,
      status,
      muteEditable: muteEditableIds.includes(agent.id),
      unread: agentUnreadFromSessions(agent, sessions),
      // The Agent's own status knows its native activity too.
      attention: attentionLevel(
        sessions.filter(({ agentId }) => agentId === agent.id),
        status === "running" || status === "active"
      ),
    }
  })
  const selectedAgent =
    displayAgents.find((agent) => agent.id === selectedAgentId) ?? null
  const selectedDismissedTabs = new Set(
    selectedAgentId ? (liveDismissedTabs[selectedAgentId] ?? []) : []
  )
  const rawSessionView = selectedAgentId
    ? buildAgentSessionView({
        agentId: selectedAgentId,
        sessions,
        manuallyOpenedThreadIds: new Set([
          ...(manuallyOpened[selectedAgentId] ?? []),
        ]),
        titles,
        now: eligibilityNow,
        untitledLabel: dictionary.actions.newSession,
        visibleThreadId,
        unsentDraftIds,
      })
    : { openSessions: [], allSessions: [], archivedSessions: [] }
  const sessionView = {
    ...rawSessionView,
    openSessions: rawSessionView.openSessions.filter(
      ({ sessionId }) => !selectedDismissedTabs.has(sessionId)
    ),
  }
  const shellOpenSessions = sessionView.openSessions.map((session) => ({
    ...session,
    canClose: true,
  }))
  const navigationCatalog = buildWorkspaceNavigationCatalog({
    agentIds: displayAgents.map(({ id }) => id),
    sessions,
    manuallyOpened,
    dismissedTabs: liveDismissedTabs,
    lastSelected: lastSelectedView,
    titles,
    now: eligibilityNow,
    untitledLabel: dictionary.actions.newSession,
    visibleThreadId,
    unsentDraftIds,
  })

  async function selectAgent(agentId: string) {
    // The pending draft owns no Session: reselecting it would replace the
    // interview it is showing with a second empty one.
    if (agentId === PENDING_DRAFT_AGENT_ID) return
    // Picking the Agent on screen is not a change of Agent.
    if (agentId === selectedAgentId) return
    // A draft row's one Session is its interview, never a New session.
    const interview = draftSessionId(agentId)
    if (interview) return openSession(interview, agentId)
    setPreferredAgentId(agentId)
    await openNewSession(agentId, "push")
  }

  /**
   * A created Agent is one the provider owns. The catalog decides when the
   * draft is done, but never moves the operator: the interview stays exactly
   * where they left it, and its row leaves the rail once they leave it.
   */
  const acceptCreatedAgent = useEffectEvent(
    async (event: WorkspaceActivityEvent) => {
      const owner = publishedSessions.find(
        ({ sessionId }) => sessionId === event.sessionId
      )?.agentId
      if (!agentCreator || owner !== agentCreator.id) return
      let catalog = await reloadCatalog()
      if (catalog && !catalog.some(({ id }) => id === event.agentId)) {
        await wait(CREATED_AGENT_CATALOG_RETRY_MS)
        catalog = await reloadCatalog()
      }
      // A catalog that cannot be read reports its own error, and the draft
      // stays exactly where the operator left it.
      if (!catalog) return
      if (!catalog.some(({ id }) => id === event.agentId)) {
        setRaisedNotice({ text: dictionary.creator.createdPending, pathname })
        return
      }
      if (event.type === "agent-activation-failed")
        setRaisedNotice({ text: dictionary.creator.createdHidden, pathname })
    }
  )

  /**
   * An interview started without a title would take its kickoff as one, so
   * its Session is named New Agent once its first turn ends, when the
   * provider has stored the Session a rename writes to.
   */
  const nameInterview = useEffectEvent((sessionId: string) => {
    const interview = unnamedInterview.current
    if (interview?.sessionId !== sessionId) return
    unnamedInterview.current = null
    void runtime.threads
      .getItemById(interview.itemId)
      .rename(dictionary.actions.newAgent)
      .catch(() => undefined)
  })

  useEffect(() => {
    if (!workspace.subscribeActivity) return
    return workspace.subscribeActivity((event) => {
      if (event.type === "turn-finished" || event.type === "turn-failed")
        nameInterview(event.sessionId)
      if (
        event.type === "agent-ready" ||
        event.type === "agent-activation-failed"
      )
        void acceptCreatedAgent(event).catch((reason: unknown) =>
          setActionError(toError(reason))
        )
    })
  }, [workspace])

  async function openSession(sessionId: string, verifiedAgentId?: string) {
    const session =
      sessions.find((item) => item.sessionId === sessionId) ??
      (verifiedAgentId ? { sessionId, agentId: verifiedAgentId } : undefined)
    if (!session) throw new Error(`Session not found: ${sessionId}`)
    if (session.agentId !== selectedAgentId)
      setPreferredAgentId(session.agentId)
    setDismissedTabs((current) => ({
      ...current,
      [session.agentId]: (current[session.agentId] ?? []).filter(
        (candidate) => candidate !== sessionId
      ),
    }))
    setManuallyOpened((current) => ({
      ...current,
      [session.agentId]: [
        ...new Set([...(current[session.agentId] ?? []), sessionId]),
      ],
    }))
    lastSelected.current.set(session.agentId, sessionId)
    updateRoute({ agentId: session.agentId, sessionId }, "push")
    await selectRuntimeThread(sessionId)
  }

  /**
   * Moves selection off a Session the operator is leaving behind. Archival and
   * deletion run this before mutating, because Assistant UI would otherwise
   * strand the operator on an unrouted draft of its own choosing.
   */
  async function leaveSession(sessionId: string, agentId: string) {
    if (agentId !== selectedAgentId || sessionId !== activeThreadId) return
    const next = neighborAfterClose(
      sessionView.openSessions.map((session) => session.sessionId),
      sessionId,
      activeThreadId
    )
    if (next) {
      lastSelected.current.set(agentId, next)
      updateRoute({ agentId, sessionId: next }, "replace")
      await selectRuntimeThread(next)
      return
    }
    await openNewSession(agentId, "replace")
  }

  async function closeSession(sessionId: string, verifiedAgentId?: string) {
    const metadata = sessions.find((session) => session.sessionId === sessionId)
    const agentId = metadata?.agentId ?? verifiedAgentId
    const closed = agentId
      ? navigationCatalog
          .get(agentId)
          ?.openSessions.find((session) => session.sessionId === sessionId)
      : undefined
    if (!agentId || !closed?.canClose) return
    const selectionChanged =
      agentId === selectedAgentId && sessionId === activeThreadId
    const previousLastSelectedThreadId = lastSelected.current.get(agentId)
    const clearedLastSelected = previousLastSelectedThreadId === sessionId
    tabUndo.remember({
      kind: "closed",
      agentId,
      sessionId,
      title: closed.title,
      selectedThreadId: selectionChanged ? activeThreadId : null,
      selectionChanged,
      previousLastSelectedThreadId,
      clearedLastSelected,
    })
    if (closed.pinned === true) {
      setPinnedDismissedAt((current) => ({
        ...current,
        [sessionId]: closed.updatedAt,
      }))
    }
    setDismissedTabs((current) => ({
      ...current,
      [agentId]: [...new Set([...(current[agentId] ?? []), sessionId])],
    }))
    setManuallyOpened((current) => ({
      ...current,
      [agentId]: (current[agentId] ?? []).filter(
        (candidate) => candidate !== sessionId
      ),
    }))
    if (clearedLastSelected) {
      lastSelected.current.delete(agentId)
    }
    await leaveSession(sessionId, agentId)
  }

  function owningAgentId(sessionId: string, verifiedAgentId?: string) {
    const agentId =
      sessions.find((session) => session.sessionId === sessionId)?.agentId ??
      verifiedAgentId
    if (!agentId) throw new Error(`Session not found: ${sessionId}`)
    return agentId
  }

  /**
   * Keeps tab bookkeeping in step with a Session that left the strip. `dismiss`
   * hides it while provider metadata catches up; `forget` drops every reference
   * to one that is gone or restored, so a stale id never holds a tab open.
   */
  function forgetTab(
    agentId: string,
    sessionId: string,
    mode: "dismiss" | "forget"
  ) {
    setDismissedTabs((current) => {
      const remaining = (current[agentId] ?? []).filter(
        (candidate) => candidate !== sessionId
      )
      return {
        ...current,
        [agentId]: mode === "dismiss" ? [...remaining, sessionId] : remaining,
      }
    })
    setManuallyOpened((current) => ({
      ...current,
      [agentId]: (current[agentId] ?? []).filter(
        (candidate) => candidate !== sessionId
      ),
    }))
    if (lastSelected.current.get(agentId) === sessionId) {
      lastSelected.current.delete(agentId)
    }
  }

  async function renameSession(sessionId: string, title: string) {
    await runtime.threads.getItemById(sessionId).rename(title)
  }

  async function setSessionPinned(sessionId: string, pinned: boolean) {
    if (!workspace.setSessionPinned)
      throw new Error("Pinning Sessions is unavailable from this provider")
    await workspace.setSessionPinned(sessionId, pinned)
  }

  async function setSessionUnread(sessionId: string, unread: boolean) {
    if (unread) {
      if (!workspace.markSessionUnread)
        throw new Error(
          "Marking Sessions unread is unavailable from this provider"
        )
      await workspace.markSessionUnread(sessionId)
    } else {
      if (!workspace.markSessionRead)
        throw new Error(
          "Marking Sessions read is unavailable from this provider"
        )
      await workspace.markSessionRead(sessionId)
    }
  }

  async function archiveSession(sessionId: string, verifiedAgentId?: string) {
    const agentId = owningAgentId(sessionId, verifiedAgentId)
    const title = titles.get(sessionId) ?? ""
    await leaveSession(sessionId, agentId)
    forgetTab(agentId, sessionId, "dismiss")
    await runtime.threads.getItemById(sessionId).archive()
    tabUndo.remember({ kind: "archived", agentId, sessionId, title })
  }

  async function unarchiveSession(sessionId: string, verifiedAgentId?: string) {
    const agentId = owningAgentId(sessionId, verifiedAgentId)
    try {
      await runtime.threads.getItemById(sessionId).unarchive()
    } catch (reason) {
      if (!isThreadStatusError(reason)) throw reason
      await runtime.threads.reload()
      await runtime.threads.getItemById(sessionId).unarchive()
    }
    // Archiving dismissed the tab; restoring the Session lets it list again.
    forgetTab(agentId, sessionId, "forget")
  }

  async function deleteSession(sessionId: string, verifiedAgentId?: string) {
    const agentId = owningAgentId(sessionId, verifiedAgentId)
    await leaveSession(sessionId, agentId)
    await runtime.threads.getItemById(sessionId).delete()
    forgetTab(agentId, sessionId, "forget")
  }

  async function undoLastAction() {
    const closed = tabUndo.take()
    if (closed?.kind === "hidden") return showAgent(closed.agentId)
    if (closed?.kind === "archived")
      return unarchiveSession(closed.sessionId, closed.agentId)
    if (!closed || !agents.some(({ id }) => id === closed.agentId)) return
    setDismissedTabs((current) => ({
      ...current,
      [closed.agentId]: (current[closed.agentId] ?? []).filter(
        (id) => id !== closed.sessionId
      ),
    }))
    setManuallyOpened((current) => ({
      ...current,
      [closed.agentId]: [
        ...new Set([...(current[closed.agentId] ?? []), closed.sessionId]),
      ],
    }))
    if (closed.selectionChanged === false) {
      restoreBackgroundLastSelected(lastSelected.current, closed)
      return
    }
    setPreferredAgentId(closed.agentId)
    if (closed.selectedThreadId) {
      lastSelected.current.set(closed.agentId, closed.selectedThreadId)
      updateRoute(
        { agentId: closed.agentId, sessionId: closed.selectedThreadId },
        "push"
      )
      await selectRuntimeThread(closed.selectedThreadId)
      requestAnimationFrame(() =>
        document
          .getElementById(
            `workspace-tab-${encodeURIComponent(closed.selectedThreadId!)}`
          )
          ?.focus()
      )
    }
  }

  async function createSession(agentId: string) {
    await createAndOpenSession(agentId)
  }

  /** Opens a new Session with an Agent; its id once the provider made one. */
  async function createAndOpenSession(agentId: string) {
    // A draft row is a projection of the creator, never an Agent a Session can
    // belong to, and its interview is the one Session it is allowed to own.
    if (isDraftAgentId(agentId)) return
    setPreferredAgentId(agentId)
    lastSelected.current.set(agentId, null)
    desiredThread.current = null
    updateRoute({ agentId, sessionId: null }, "push")
    if (await switchToNewThread(agentId)) {
      return
    }
    const created = await workspace.createSession(agentId, {
      title: dictionary.actions.newSession,
    })
    await workspace.getSessionMetadata([created.sessionId])
    setManuallyOpened((current) => ({
      ...current,
      [agentId]: [...new Set([...(current[agentId] ?? []), created.sessionId])],
    }))
    lastSelected.current.set(agentId, created.sessionId)
    await runtime.threads.reload()
    updateRoute({ agentId, sessionId: created.sessionId }, "push")
    await selectRuntimeThread(created.sessionId)
    return created.sessionId
  }

  /** Opens a new Session with an Agent and sends its first message. */
  async function startSession(agentId: string, text: string) {
    const sessionId = await createAndOpenSession(agentId)
    const threads = runtime.threads.getState()
    const open = threads.threadItems[threads.mainThreadId]
    const here = sessionId
      ? (open?.remoteId ?? open?.externalId ?? threads.mainThreadId) ===
        sessionId
      : localDraftId.current !== null && localDraftAgent.current === agentId
    // Never send it to whichever Session a newer navigation won.
    if (!here) throw new Error("Session selection changed before it started")
    runtime.thread.append({ role: "user", content: [{ type: "text", text }] })
  }

  /**
   * Forks a Session and opens the fork, as a created Session opens: the
   * runtime's copy belongs to the source's Agent and lists like any Session.
   * Resolves with the fork's id.
   */
  async function forkSession(sessionId: string) {
    const fork = bundle.forkSession
    if (!fork) throw new Error("Forking is unavailable from this provider")
    const agentId =
      sessions.find((session) => session.sessionId === sessionId)?.agentId ??
      selectedAgentId
    if (!agentId) throw new Error(`Session not found: ${sessionId}`)
    const forked = await fork(sessionId)
    if (agentId !== selectedAgentId) setPreferredAgentId(agentId)
    await workspace.getSessionMetadata([forked.sessionId])
    setManuallyOpened((current) => ({
      ...current,
      [agentId]: [...new Set([...(current[agentId] ?? []), forked.sessionId])],
    }))
    lastSelected.current.set(agentId, forked.sessionId)
    await runtime.threads.reload()
    updateRoute({ agentId, sessionId: forked.sessionId }, "push")
    await selectRuntimeThread(forked.sessionId)
    return forked.sessionId
  }

  async function openAgentBuilder() {
    const creator = agentCreator
    if (!creator)
      throw new Error("Agent creation is unavailable from this provider")
    // A provider that owns Session creation only lists the interview once its
    // first turn persists it, so the interview opens as a creator-owned local
    // draft and the operator sees it as the pending draft Agent.
    setPreferredAgentId(PENDING_DRAFT_AGENT_ID)
    desiredThread.current = null
    updateRoute({ agentId: PENDING_DRAFT_AGENT_ID, sessionId: null }, "push")
    if (await switchToNewThread(creator.id)) {
      // Never submit the interview to whichever Session a newer navigation won.
      if (!localDraftId.current || localDraftAgent.current !== creator.id) {
        if (defaultAgentId) await selectAgent(defaultAgentId)
        throw new Error(
          "Creator Session selection changed before the interview started"
        )
      }
      runtime.thread.append({
        role: "user",
        content: [{ type: "text", text: dictionary.creator.kickoff }],
      })
      return
    }
    const { sessionId } = await workspace.createSession(creator.id, {
      title: dictionary.actions.newAgent,
    })
    await runtime.threads.reload()
    const metadata = await workspace.getSessionMetadata([sessionId])
    if (metadata[0]?.agentId !== creator.id) {
      throw new Error(
        "Agent creation did not confirm creator Session ownership"
      )
    }
    // The roster refreshes on its own: a catalog that cannot be read reports
    // its own error and never costs the interview.
    void reloadCatalog()
    // The operator only ever sees the interview as its own draft Agent.
    const draftId = draftAgentId(sessionId)
    setPreferredAgentId(draftId)
    setManuallyOpened((current) => ({
      ...current,
      [draftId]: [...new Set([...(current[draftId] ?? []), sessionId])],
    }))
    lastSelected.current.set(draftId, sessionId)
    updateRoute({ agentId: draftId, sessionId }, "push")
    await selectRuntimeThread(sessionId)
    // A newer navigation may have won while the asynchronous switch completed.
    // Never submit the interview to whichever unrelated Session is now selected.
    const selected = runtime.threads.getState()
    const item = selected.threadItems[selected.mainThreadId]
    if (
      (item?.remoteId ?? item?.externalId ?? selected.mainThreadId) !==
      sessionId
    ) {
      throw new Error(
        "Creator Session selection changed before the interview started"
      )
    }
    runtime.thread.append({
      role: "user",
      content: [{ type: "text", text: dictionary.creator.kickoff }],
    })
  }

  /**
   * Deleting the interview Session is the only way to retire a draft that has
   * one; a pending draft has nothing to delete but its own local thread. The
   * row names itself, so any draft row can be discarded, not just the selected.
   */
  async function discardDraft(agentId: string) {
    if (!isDraftAgentId(agentId)) return
    const sessionId = draftSessionId(agentId)
    if (!sessionId) {
      clearLocalDraft()
      // Its first turn may still be creating the interview's Session, and
      // Assistant UI opens the next New session only once that settles. The
      // operator moves at once; the discard does not wait for it.
      if (defaultAgentId)
        void selectAgent(defaultAgentId).catch((error: unknown) =>
          setActionError(toError(error))
        )
      return
    }
    // Leave the interview before deleting it. Deleting the open thread strands
    // Assistant UI on a draft of its own choosing, which locks the page up, so
    // this follows the same order archival and Session deletion already use.
    if (defaultAgentId) await selectAgent(defaultAgentId)
    else await runtime.threads.switchToNewThread()
    await runtime.threads.getItemById(sessionId).delete()
    forgetTab(agentId, sessionId, "forget")
  }

  async function refreshAfterVisibilityChange() {
    const nextAgents = await refreshAgentCatalog()
    if (!nextAgents) return
    // An interview is never left for a roster change; neither is an Agent
    // that stays.
    if (
      selectedAgentIsDraft ||
      nextAgents.some(
        (agent) => agent.id === selectedAgentId && isRosterAgent(agent)
      )
    )
      return
    const nextAgentId = nextAgents.find(isRosterAgent)?.id ?? null
    setPreferredAgentId(nextAgentId)
    // Losing the Agent on screen is a change of Agent, so the next one opens
    // its New session, in place of the one that left.
    if (nextAgentId) {
      await openNewSession(nextAgentId, "replace")
      return
    }
    clearLocalDraft()
    desiredThread.current = null
    await runtime.threads.switchToNewThread()
  }

  /** The rail's way into the visibility rule Agent management already owns. */
  async function hideAgent(agentId: string) {
    if (!workspace.updateAgent)
      throw new Error("Agent visibility is unavailable from this provider")
    const editable = avatarInputs.some(
      (agent) => agent.id === agentId && agent.avatarEditable
    )
    await workspace.updateAgent(
      agentId,
      editable
        ? visibilityPatch("hidden", avatarInputs)
        : { visibility: "hidden" }
    )
    await refreshAfterVisibilityChange()
    const title = agents.find(({ id }) => id === agentId)?.name ?? ""
    tabUndo.remember({ kind: "hidden", agentId, title })
  }

  async function showAgent(agentId: string) {
    await workspace.updateAgent?.(
      agentId,
      avatarEditableIds.includes(agentId)
        ? visibilityPatch("visible", avatarInputs)
        : { visibility: "visible" }
    )
    await refreshAfterVisibilityChange()
  }

  /** A mute is the runtime's to store, like visibility; the roster re-reads. */
  async function setAgentMuted(agentId: string, muted: boolean) {
    if (!workspace.updateAgent)
      throw new Error("Agent updates are unavailable from this provider")
    await workspace.updateAgent(agentId, { muted })
    await refreshAgentCatalog()
  }

  function retryWorkspace() {
    setAgentError(null)
    setThreadListError(null)
    setActionError(null)
    setAgentsLoading(true)
    setRefreshKey((key) => key + 1)
    void runtime.threads.reload().catch((reason: unknown) => {
      setThreadListError(toError(reason))
    })
  }

  const retryTodos = useCallback(
    () => setTodoSubscriptionKey((key) => key + 1),
    []
  )
  const handlers = useStableHandlers({
    selectAgent,
    openSession,
    closeSession,
    undoLastAction,
    renameSession,
    setSessionPinned,
    setSessionUnread,
    archiveSession,
    unarchiveSession,
    deleteSession,
    createSession,
    startSession,
    forkSession,
    openAgentBuilder,
    discardDraft,
    hideAgent,
    setAgentMuted,
    refreshAfterVisibilityChange,
    retryWorkspace,
  })

  return {
    agentCreator,
    creatorNotice,
    selectedAgentIsDraft,
    displayAgents,
    shellOpenSessions,
    sessionView,
    navigationCatalog,
    selectedAgentId,
    pagedAgentId,
    browseAgent: setBrowsedAgentId,
    visibleThreadId,
    conversationThreadId,
    selectedAgent,
    agentsLoading,
    sessionsLoading,
    agentError,
    sessionError,
    threadListError,
    actionError,
    setActionError,
    tabUndo,
    todos,
    todoError,
    retryTodos,
    sessions,
    titles,
    sessionActions,
    setPreferredAgentId,
    ...handlers,
  }
}
