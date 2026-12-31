"use client"

import { ConversationLoading } from "@/components/conversation-skeleton"
import {
  AssistantRuntimeProvider,
  AuiConfig,
  Tools,
  useAuiState,
  type AssistantState,
} from "@assistant-ui/react"
import {
  AlertCircle,
  Check,
  ChevronDown,
  Circle,
  LoaderCircle,
  RotateCw,
} from "lucide-react"
import {
  useEffect,
  createContext,
  memo,
  useCallback,
  useContext,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react"

import {
  Thread,
  type ThreadComponents,
} from "@/components/assistant-ui/elements/thread.aui"
import { threadLabels } from "@/components/assistant-ui/thread-labels"
import { AssistantInstructions } from "@/components/assistant-instructions"
import { McpAppHostProvider } from "@/components/mcp-apps/mcp-app-host"
import { AosToolPresentation, ToolUiLocaleProvider } from "@/components/tool-ui"
import { LazyVisualBoundary } from "@/components/tool-ui/lazy-boundary"
import { SubagentStrip } from "@/components/tool-ui/subagent-strip"
import { useSidePanelView } from "@/components/side-panel-view"
import { Button } from "@/components/ui/button"
import { ErrorToast } from "@/components/ui/error-toast"
import {
  WorkspaceAgentTile,
  WorkspaceShell,
  WorkspaceStatusNotice,
} from "@/components/workspace"
import type { WorkspaceShellProps } from "@/components/workspace/workspace-shell"
import {
  ArtifactDataUI,
  ArtifactOutputs,
  ArtifactWorkspaceProvider,
  createArtifactMessageStabilizer,
  useHasSessionOutputs,
} from "@/components/artifacts"
import {
  ManageAgents,
  ManageAgentsList,
} from "@/components/workspace/manage-agents"
import { createSurfaceRequests } from "@/components/assistant-ui/surface-requests"
import { useWorkspaceCommands } from "@/components/workspace/use-workspace-commands"
import { toLocalCommands } from "@/components/workspace/workspace-commands"
import { useWorkspaceNavigation } from "@/components/workspace/use-workspace-navigation"
import { useActivityCoordinator } from "@/components/workspace/use-activity-coordinator"
import type { BrowserSettingsView } from "@/components/workspace/activity"
import { currentHost, onAgentChatAnnounced, type AgentChat } from "@/host"
import { createAppNotificationPort } from "@/lib/notifications/app-port"
import { createAppActivityPlatform } from "@/lib/notifications/browser-platform"
import type { BrowserNotificationPort } from "@/lib/notifications/browser-port"
import { getLocaleDirection, type Locale } from "@/lib/i18n/config"
import type { Dictionary } from "@/lib/i18n/dictionary"
import type {
  AgentSummary,
  HarnessRuntime,
  RuntimeInteractionAdapter,
  TodoItem,
} from "@/runtime-adapters/contracts"
import type { ArtifactMessage } from "@/artifacts/artifacts"
import {
  AcpConnectionClosedError,
  isAuthenticationRequired,
} from "@/runtime-adapters/contracts"
import { getWorkspaceCapabilities } from "@/runtime-adapters/workspace-state"
import { cn } from "@/lib/utils"
import { VoiceMediaProvider } from "@/components/assistant-ui/voice/voice-context"
import { PendingInteractionComposer } from "@/components/runtime-interactions/pending-composer"
import { PendingInteractionProvider } from "@/components/runtime-interactions/pending-interaction-context"
import {
  SideQuestionContext,
  SideQuestionStore,
} from "@/components/runtime-interactions/side-question-store"
import { SideQuestionTray } from "@/components/runtime-interactions/side-question-tray"
import { useStableHandlers } from "@/hooks/use-stable-handlers"
import type { DeploymentOrigins } from "@shared/listener-origins"

type AosUiWorkspaceProps = {
  runtime: HarnessRuntime
  locale: Locale
  dictionary: Dictionary
  now: Date
  readNow?: () => Date
  browserSettings?: BrowserSettingsView
  browserNotificationPort?: BrowserNotificationPort
  /** The deployment's origins, which App views show on. */
  mcpAppOrigins?: DeploymentOrigins
}

/**
 * Built outside the component that memoizes it: React Compiler cannot compile
 * a component that declares a hook-calling function in its body.
 */
function createPendingComposer(
  interactions: RuntimeInteractionAdapter,
  locale: Locale
): NonNullable<ThreadComponents["Composer"]> {
  return function PendingComposer({ fallback }) {
    const sessionId = useAuiState(
      (state) => state.threadListItem.remoteId ?? state.threadListItem.id
    )
    return (
      <PendingInteractionComposer
        locale={locale}
        sessionId={sessionId}
        interactions={interactions}
        fallback={fallback}
      />
    )
  }
}

export function AosUiWorkspace({ runtime, ...props }: AosUiWorkspaceProps) {
  const interactions = runtime.interactions
  const locale = props.locale
  const composer = useMemo<ThreadComponents["Composer"]>(
    () =>
      interactions ? createPendingComposer(interactions, locale) : undefined,
    [interactions, locale]
  )
  const workspace = (
    <PendingInteractionProvider interactions={interactions}>
      <WorkspaceContent {...props} harness={runtime} composer={composer} />
    </PendingInteractionProvider>
  )
  return runtime.media ? (
    <VoiceMediaProvider media={runtime.media} locale={props.locale}>
      {workspace}
    </VoiceMediaProvider>
  ) : (
    workspace
  )
}

const workspaceCopy = {
  en: {
    retry: "Try again",
    loading: "Loading workspace…",
    unavailable: "The workspace could not be loaded.",
    connectionLost:
      "The connection was interrupted. Check your connection, then try again.",
    actionFailed: "That action could not be completed.",
    sessionUnavailable:
      "This Session could not be shown. Open another Session from the list.",
    tasks: "Todos",
    tasksUnavailable: "Execution tasks are not available from this provider.",
    tasksFailed: "Todos could not be loaded.",
    taskSummary: (done: number, total: number) => `${done} of ${total} done`,
    active: "In progress",
    pending: "Pending",
    completed: "Completed",
    failed: "Failed",
  },
  he: {
    retry: "ניסיון חוזר",
    loading: "סביבת העבודה נטענת…",
    unavailable: "לא ניתן לטעון את סביבת העבודה.",
    connectionLost: "החיבור נקטע. בדקו את החיבור ונסו שוב.",
    actionFailed: "לא ניתן היה להשלים את הפעולה.",
    sessionUnavailable: "לא ניתן להציג את השיחה הזו. פתחו שיחה אחרת מהרשימה.",
    tasks: "משימות השיחה",
    tasksUnavailable: "ספק זה אינו מציע משימות ביצוע.",
    tasksFailed: "לא ניתן לטעון את המשימות.",
    taskSummary: (done: number, total: number) =>
      `${done} מתוך ${total} משימות בשיחה הושלמו`,
    active: "בתהליך",
    pending: "ממתינה",
    completed: "הושלמה",
    failed: "נכשלה",
  },
} satisfies Record<Locale, Record<string, unknown>>

function readSystemClock() {
  return new Date()
}

/**
 * The Session an artifact read is authorized against: the thread the replayed
 * messages belong to, read from the same snapshot those messages came from.
 * The workspace's own selection is tracked separately and settles on its own
 * schedule, so pairing it with this message list would let a Session switch ask
 * one Session for another's artifact, which the provider rightly refuses.
 */
function selectArtifactThreadId(state: AssistantState) {
  const { mainThreadId, threadItems } = state.threads
  const item = threadItems.find(({ id }) => id === mainThreadId)
  return item?.remoteId ?? item?.externalId ?? mainThreadId
}

function ArtifactWorkspaceBridge({
  bundle,
  locale,
  agentId,
  artifactMessageProjector,
  mcpAppOrigins,
  children,
  ...shell
}: {
  bundle: HarnessRuntime
  locale: Locale
  agentId: string
  artifactMessageProjector?: (
    messages: readonly ArtifactMessage[]
  ) => readonly ArtifactMessage[]
  mcpAppOrigins?: DeploymentOrigins
} & WorkspaceShellProps) {
  const selectArtifactMessages = useMemo(() => {
    const stabilize = createArtifactMessageStabilizer(artifactMessageProjector)
    return (state: AssistantState) =>
      stabilize(state.thread.messages as readonly ArtifactMessage[])
  }, [artifactMessageProjector])
  const artifactMessages = useAuiState(selectArtifactMessages)
  // Both selectors read one store, so a render cannot hold a thread id from
  // after a switch beside the messages from before it.
  const artifactThreadId = useAuiState(selectArtifactThreadId)

  return (
    <ArtifactWorkspaceProvider
      locale={locale}
      adapter={bundle.artifacts?.resolver}
      agentId={agentId}
      sessionId={artifactThreadId}
      messages={artifactMessages}
    >
      <McpAppHostProvider
        adapter={bundle.mcpApps}
        agentId={agentId}
        sessionId={artifactThreadId}
        origins={mcpAppOrigins}
        connectionStatus={bundle.connectionStatus}
        messages={artifactMessages}
      >
        <ArtifactWorkspaceContent {...shell} locale={locale}>
          {children}
        </ArtifactWorkspaceContent>
      </McpAppHostProvider>
    </ArtifactWorkspaceProvider>
  )
}

const ArtifactWorkspaceContent = memo(function ArtifactWorkspaceContent({
  children,
  ...shell
}: WorkspaceShellProps) {
  // The side panel holds the pip view, or a subagent's transcript, when one
  // is active.
  const panel = useSidePanelView(shell.locale)
  // The shell frames the list in its own bordered block, which goes with it.
  const hasOutputs = useHasSessionOutputs()

  return (
    <WorkspaceShell
      {...shell}
      artifactOutputs={hasOutputs ? <ArtifactOutputs /> : undefined}
      sidePanel={panel?.content ?? null}
      sidePanelOpen={panel !== undefined}
      sidePanelLabel={panel?.title}
      onCloseSidePanel={panel?.leave}
    >
      <ArtifactDataUI />
      {children}
    </WorkspaceShell>
  )
})
function toError(error: unknown) {
  return error instanceof Error ? error : new Error(String(error))
}

function TodoDock({
  locale,
  todos,
  supported,
  error,
  onRetry,
}: {
  locale: Locale
  todos: readonly TodoItem[]
  supported: boolean
  error: Error | null
  onRetry: () => void
}) {
  const copy = workspaceCopy[locale]
  const completed = todos.filter((todo) => todo.status === "completed").length
  const iconByStatus = {
    active: LoaderCircle,
    completed: Check,
    failed: AlertCircle,
    pending: Circle,
  } as const

  return (
    <details
      className="group border-y border-border/60 bg-background @md:rounded-[24px] @md:border @min-[64rem]/workspace:mx-auto @min-[64rem]/workspace:w-full @min-[64rem]/workspace:max-w-(--thread-content-max-width) dark:bg-popover"
      data-slot="todo-dock"
      role="region"
      aria-label={copy.tasks}
      open={error ? true : undefined}
    >
      <summary className="flex min-h-9 cursor-pointer list-none items-center gap-2 px-2 py-1.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring @md:gap-3 @md:px-4 @md:py-2 [&::-webkit-details-marker]:hidden [@media(pointer:coarse)]:min-h-11">
        <ChevronDown className="size-4 text-muted-foreground transition-transform group-open:rotate-180 motion-reduce:transition-none" />
        <span className="font-medium">{copy.tasks}</span>
        {supported && todos.length > 0 ? (
          <span className="ms-auto text-xs text-muted-foreground">
            {copy.taskSummary(completed, todos.length)}
          </span>
        ) : null}
      </summary>
      <div className="max-h-[min(12rem,30dvh)] overflow-y-auto border-t border-border/70 px-3 py-2 @md:max-h-none @md:overflow-visible @md:px-4 @md:py-3">
        {error ? (
          <div className="flex items-center justify-between gap-3" role="alert">
            <p className="text-sm text-muted-foreground">{copy.tasksFailed}</p>
            <Button type="button" size="sm" variant="outline" onClick={onRetry}>
              <RotateCw data-icon="inline-start" />
              {copy.retry}
            </Button>
          </div>
        ) : !supported ? (
          <p className="text-sm text-muted-foreground">
            {copy.tasksUnavailable}
          </p>
        ) : (
          <ol className="flex flex-col gap-2.5">
            {todos.map((todo) => {
              const Icon = iconByStatus[todo.status]
              const statusLabel = copy[todo.status]

              return (
                <li className="flex items-start gap-2.5 text-sm" key={todo.id}>
                  <Icon
                    className={cn(
                      "mt-0.5 size-4 shrink-0 text-muted-foreground",
                      todo.status === "active" &&
                        "text-primary motion-safe:animate-spin",
                      todo.status === "completed" && "text-primary",
                      todo.status === "failed" && "text-destructive"
                    )}
                    aria-hidden="true"
                  />
                  <span className="min-w-0 flex-1" dir="auto">
                    {todo.label}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {statusLabel}
                  </span>
                </li>
              )
            })}
          </ol>
        )}
      </div>
    </details>
  )
}

/**
 * A gone connection says so in words, as does a provider that refused AOS's
 * sign-in; neither the socket's reason nor ACP's refusal is a message.
 */
function failureText(error: Error, locale: Locale, dictionary: Dictionary) {
  if (error instanceof AcpConnectionClosedError)
    return workspaceCopy[locale].connectionLost
  return isAuthenticationRequired(error)
    ? dictionary.workspace.signInRefused
    : error.message
}

function WorkspaceError({
  locale,
  dictionary,
  error,
  onRetry,
  onDismiss,
}: {
  locale: Locale
  dictionary: Dictionary
  error: Error
  onRetry: () => void
  onDismiss: () => void
}) {
  const copy = workspaceCopy[locale]
  return (
    <ErrorToast
      locale={locale}
      title={copy.unavailable}
      message={failureText(error, locale, dictionary)}
      onDismiss={onDismiss}
      actions={
        <Button type="button" size="sm" variant="outline" onClick={onRetry}>
          <RotateCw data-icon="inline-start" />
          {copy.retry}
        </Button>
      }
    />
  )
}

function AgentIdentity({ agent }: { agent: AgentSummary | null }) {
  if (!agent) return null

  return (
    <div
      // A phone's bar already says who is speaking, right above.
      className="mb-3 flex items-center gap-2 px-2 text-sm @max-[40rem]/workspace:sr-only"
      data-speaker={agent.name}
    >
      <WorkspaceAgentTile agent={agent} size={28} />
      <bdi className="font-medium">{agent.name}</bdi>
    </div>
  )
}

type WorkspaceThreadChrome = {
  locale: Locale
  todos: readonly TodoItem[]
  todosSupported: boolean
  todoError: Error | null
  onRetryTodos: () => void
  selectedAgent: AgentSummary | null
}

const WorkspaceThreadChromeContext =
  createContext<WorkspaceThreadChrome | null>(null)

function SessionTodoDock() {
  const chrome = useContext(WorkspaceThreadChromeContext)
  if (
    !chrome ||
    (chrome.todosSupported && !chrome.todoError && chrome.todos.length === 0)
  ) {
    return null
  }

  return (
    <TodoDock
      locale={chrome.locale}
      todos={chrome.todos}
      supported={chrome.todosSupported}
      error={chrome.todoError}
      onRetry={chrome.onRetryTodos}
    />
  )
}

/**
 * What sits above the composer: the Session's todos, its running subagents,
 * then its side questions, nearest the composer that asked them.
 */
function SessionComposerDocks() {
  return (
    <>
      <SessionTodoDock />
      <SubagentStrip />
      <SideQuestionTray />
    </>
  )
}

function SelectedAgentIdentity() {
  const chrome = useContext(WorkspaceThreadChromeContext)
  return <AgentIdentity agent={chrome?.selectedAgent ?? null} />
}

/** On a phone, an empty conversation opens on who it is with. */
function SelectedAgentWelcome() {
  const agent = useContext(WorkspaceThreadChromeContext)?.selectedAgent
  if (!agent) return null
  return (
    <div className="mb-5 flex animate-in flex-col items-center gap-3 duration-500 ease-[cubic-bezier(0.16,1,0.3,1)] zoom-in-90 fade-in motion-reduce:animate-none @min-[64rem]/workspace:hidden">
      <WorkspaceAgentTile
        agent={agent}
        size={64}
        greets
        className="shrink-0 overflow-hidden rounded-full text-muted-foreground"
      />
      <p className="max-w-xs text-sm text-pretty text-muted-foreground">
        <bdi className="font-medium text-foreground">{agent.name}</bdi>
        {agent.description ? (
          <bdi className="block">{agent.description}</bdi>
        ) : null}
      </p>
    </div>
  )
}

const threadComponents = {
  WelcomeIdentity: SelectedAgentWelcome,
  AssistantIdentity: SelectedAgentIdentity,
  BeforeComposer: SessionComposerDocks,
  ToolFallback: AosToolPresentation,
}

function NoAgentEmpty({
  dictionary,
  onActionError,
  onNewAgent,
  builderAvailable,
}: {
  dictionary: Dictionary
  onActionError: (error: unknown) => void
  onNewAgent: () => Promise<void>
  builderAvailable: boolean
}) {
  return (
    <div className="h-full overflow-y-auto px-6 text-center">
      <div className="mx-auto flex max-w-sm flex-col items-center pt-16 pb-12 lg:pt-24">
        <div className="flex flex-col items-center gap-2">
          <h1 className="text-xl font-semibold tracking-tight text-balance">
            {dictionary.empty.addAgentTitle}
          </h1>
          <p className="text-sm leading-6 text-pretty text-muted-foreground">
            {dictionary.empty.addAgentDescription}
          </p>
        </div>
        {builderAvailable ? (
          <Button
            className="mt-6 h-11 min-w-32 px-4"
            onClick={() => void onNewAgent().catch(onActionError)}
          >
            {dictionary.actions.newAgent}
          </Button>
        ) : null}
      </div>
    </div>
  )
}

function WorkspaceContent({
  harness: bundle,
  locale,
  dictionary,
  now,
  readNow = readSystemClock,
  composer,
  browserSettings,
  browserNotificationPort,
  mcpAppOrigins,
}: Omit<AosUiWorkspaceProps, "runtime"> & {
  harness: HarnessRuntime
  composer?: ThreadComponents["Composer"]
}) {
  const { assistantRuntime: runtime, workspace } = bundle
  const {
    environmentLabel,
    activityCoverage,
    connectionStatus,
    sessionStatus,
    composer: composerFeatures,
  } = bundle
  const assistantInstructions = bundle.assistantConfig?.instructions
  const assistantToolkit = bundle.assistantConfig?.toolkit
  const artifactMessageProjector = bundle.artifacts?.projectMessages
  const assistantConfig = useMemo(
    () =>
      assistantToolkit
        ? AuiConfig({ tools: Tools({ toolkit: assistantToolkit }) })
        : undefined,
    [assistantToolkit]
  )
  const activeThreadComponents = useMemo<ThreadComponents>(
    () => ({ ...threadComponents, Composer: composer }),
    [composer]
  )
  const [managementOpen, setManagementOpen] = useState(false)
  const [conversationObscured, setConversationObscured] = useState(false)
  const [conversationRevealRequest, setConversationRevealRequest] = useState(0)
  const {
    agentCreator,
    creatorNotice,
    selectedAgentIsDraft,
    displayAgents,
    shellOpenSessions,
    sessionView,
    navigationCatalog,
    selectedAgentId,
    pagedAgentId,
    browseAgent,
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
  } = useWorkspaceNavigation({ bundle, locale, dictionary, now, readNow })
  const capabilities = useMemo(
    () =>
      getWorkspaceCapabilities(
        workspace,
        displayAgents,
        sessionActions ?? undefined
      ),
    [displayAgents, sessionActions, workspace]
  )
  // A Session action's failure costs that action alone: it never says the
  // workspace failed to load, and there is nothing for Retry to reload.
  const workspaceError = agentError ?? sessionError ?? threadListError
  // Dismissing the workspace error holds until it changes or clears, and an
  // action's failure shows in its place meanwhile.
  const workspaceErrorMessage = workspaceError?.message
  const [workspaceErrorDismissed, setWorkspaceErrorDismissed] = useState(false)
  const [dismissalFor, setDismissalFor] = useState(workspaceErrorMessage)
  if (dismissalFor !== workspaceErrorMessage) {
    setDismissalFor(workspaceErrorMessage)
    setWorkspaceErrorDismissed(false)
  }
  const shownWorkspaceError = workspaceErrorDismissed ? null : workspaceError
  // Slash commands that act on the workspace or the conversation run here
  // through the workspace's own actions, and the palette offers the same ones.
  // A command asks a surface it does not own, such as the model selector or
  // the tab strip, through one request channel the surfaces answer.
  const surface = useMemo(() => createSurfaceRequests(), [])
  const reportActionError = useCallback(
    (reason: unknown) => setActionError(toError(reason)),
    [setActionError]
  )
  // In the app: a chat the settings window asks for, so an Agent sets itself up.
  const settingsChat = useStableHandlers({
    start: ({ agentId, text }: AgentChat) =>
      void startSession(agentId, text).catch(reportActionError),
  })
  useEffect(
    () =>
      currentHost().kind === "app"
        ? onAgentChatAnnounced(settingsChat.start)
        : undefined,
    [settingsChat]
  )
  // The tab's side questions, which `/btw` asks into and the tray shows.
  const [sideQuestionStore] = useState(() => new SideQuestionStore())
  const quietSessionIds = useSyncExternalStore(
    sideQuestionStore.subscribe,
    sideQuestionStore.quietSessionIds,
    sideQuestionStore.quietSessionIds
  )
  const sideQuestionActions = useStableHandlers({
    openSession: (sessionId: string, agentId: string) =>
      openSession(sessionId, agentId),
    reportError: reportActionError,
  })
  const sideQuestions = useMemo(
    () => ({ store: sideQuestionStore, dictionary, ...sideQuestionActions }),
    [dictionary, sideQuestionActions, sideQuestionStore]
  )
  const commands = useWorkspaceCommands({
    bundle,
    dictionary,
    surface,
    reportActionError,
    sideQuestions: sideQuestionStore,
    navigation: {
      selectedAgentId,
      selectedAgentIsDraft,
      visibleThreadId,
      loadedSessions: [...shellOpenSessions, ...sessionView.allSessions],
      sessionActions,
      openSession,
      renameSession,
      createSession,
      forkSession,
    },
  })
  const threadComposerFeatures = useMemo(
    () => ({
      ...composerFeatures,
      localCommands: commands && toLocalCommands(commands),
      surface,
    }),
    [commands, composerFeatures, surface]
  )

  const threadChrome = useMemo<WorkspaceThreadChrome>(
    () => ({
      locale,
      todos,
      todosSupported: capabilities.todos,
      todoError,
      onRetryTodos: retryTodos,
      selectedAgent,
    }),
    [capabilities.todos, locale, retryTodos, selectedAgent, todoError, todos]
  )

  // The Mac app manages Agents in its Settings window, as a Mac app keeps
  // its preferences; the browser and iOS open the dialog.
  const manageAgents = () => {
    const host = currentHost()
    const settingsWindow = host.kind === "app" ? host.settingsWindow : undefined
    if (settingsWindow)
      void settingsWindow
        .open("agents")
        .catch((reason: unknown) => setActionError(toError(reason)))
    else setManagementOpen(true)
  }
  // The iOS app shows the list as a page of its navigator, beside Settings.
  const pageHost = currentHost()
  const agentSettings =
    pageHost.kind === "app" && pageHost.os === "ios" ? (
      <ManageAgentsList
        className="bg-background pt-2 pb-[calc(1.5rem+env(safe-area-inset-bottom,0px))]"
        phone
        workspace={workspace}
        dictionary={dictionary}
        onVisibilityChanged={refreshAfterVisibilityChange}
      />
    ) : undefined

  // In the app the switch asks the OS, whose alerts arrive through APNs, and
  // the settings window's changes arrive through the shell.
  const [appNotifications] = useState(() => {
    const host = currentHost()
    return host.kind === "app"
      ? {
          port: createAppNotificationPort(host.notifications),
          platform: createAppActivityPlatform("workspace"),
        }
      : undefined
  })
  const activity = useActivityCoordinator({
    workspace,
    browser: {
      port: browserNotificationPort ?? appNotifications?.port,
      ...(appNotifications ? { platform: appNotifications.platform } : {}),
      push: bundle.push,
    },
    locale,
    agents: displayAgents,
    sessions,
    titles,
    selection:
      selectedAgentId && visibleThreadId
        ? { agentId: selectedAgentId, sessionId: visibleThreadId }
        : null,
    conversationExposed: !managementOpen && !conversationObscured,
    quietSessionIds,
    readNow,
    onOpenTarget: async (agentId, sessionId) => {
      // A notification opens its Session in view, never behind a drawer.
      setConversationRevealRequest((request) => request + 1)
      setPreferredAgentId(agentId)
      await openSession(sessionId, agentId)
    },
    // A created Agent opens the way its rail row does, with no Session yet.
    onOpenAgent: selectAgent,
    onActionError: (reason) => setActionError(toError(reason)),
  })

  return (
    <AssistantRuntimeProvider runtime={runtime} config={assistantConfig}>
      <ArtifactWorkspaceBridge
        bundle={bundle}
        locale={locale}
        agentId={selectedAgentId ?? ""}
        artifactMessageProjector={artifactMessageProjector}
        mcpAppOrigins={mcpAppOrigins}
        activity={activity}
        browserSettings={
          browserSettings ?? {
            ...activity.browserSettings,
            coverage: capabilities.activityEvents
              ? activityCoverage
              : "unavailable",
          }
        }
        dictionary={dictionary}
        agents={displayAgents}
        agentCreatorId={agentCreator?.id}
        openSessions={shellOpenSessions}
        olderSessions={sessionView.allSessions}
        navigationCatalog={navigationCatalog}
        threadListRuntime={runtime.threads}
        selectedAgentId={selectedAgentId}
        pagedAgentId={pagedAgentId}
        onBrowseAgent={browseAgent}
        catalogLoading={agentsLoading || sessionsLoading}
        conversationRevealRequest={conversationRevealRequest}
        activeThreadId={visibleThreadId}
        environmentLabel={environmentLabel}
        agentBuilderAvailable={Boolean(agentCreator)}
        creatorNotice={creatorNotice}
        tailnet={bundle.tailnet}
        selectedAgentIsDraft={selectedAgentIsDraft}
        onSelectAgent={selectAgent}
        onPrepareAgent={bundle.prepareNewSession}
        onHideAgent={capabilities.agentUpdates ? hideAgent : undefined}
        onSetAgentMuted={capabilities.agentUpdates ? setAgentMuted : undefined}
        onDiscardDraft={discardDraft}
        onOpenSession={openSession}
        onCloseSession={closeSession}
        tabUndo={
          tabUndo.pending
            ? {
                kind: tabUndo.pending.kind,
                title: tabUndo.pending.title,
                onUndo: undoLastAction,
              }
            : null
        }
        onCreateSession={createSession}
        onRenameSession={renameSession}
        onSetSessionPinned={setSessionPinned}
        onSetSessionUnread={setSessionUnread}
        onArchiveSession={archiveSession}
        onUnarchiveSession={unarchiveSession}
        onForkSession={bundle.forkSession ? forkSession : undefined}
        onDeleteSession={deleteSession}
        sessionActions={sessionActions}
        onSearchSessions={workspace.searchSessions}
        commands={commands}
        surface={surface}
        onOpenAgentBuilder={openAgentBuilder}
        onManageAgents={manageAgents}
        agentSettings={agentSettings}
        onConversationObscuredChange={setConversationObscured}
        onActionError={(reason) => setActionError(toError(reason))}
      >
        <WorkspaceStatusNotice
          locale={locale}
          connectionStatus={connectionStatus}
          sessionStatus={sessionStatus}
        >
          {shownWorkspaceError ? (
            <WorkspaceError
              locale={locale}
              dictionary={dictionary}
              error={shownWorkspaceError}
              onRetry={retryWorkspace}
              onDismiss={() => setWorkspaceErrorDismissed(true)}
            />
          ) : actionError ? (
            <ErrorToast
              locale={locale}
              title={workspaceCopy[locale].actionFailed}
              message={failureText(actionError, locale, dictionary)}
              onDismiss={() => setActionError(null)}
            />
          ) : null}
          {assistantInstructions ? (
            <AssistantInstructions instructions={assistantInstructions} />
          ) : null}
          <ToolUiLocaleProvider locale={locale}>
            {agentsLoading ||
            (!conversationThreadId &&
              (sessionsLoading || Boolean(selectedAgent))) ? (
              <ConversationLoading label={workspaceCopy[locale].loading} />
            ) : selectedAgent && conversationThreadId ? (
              <WorkspaceThreadChromeContext.Provider value={threadChrome}>
                <SideQuestionContext.Provider value={sideQuestions}>
                  {/* A reset key, not a React key: a key would remount the
                    Thread on every switch and lose its composer state. */}
                  <LazyVisualBoundary
                    resetKey={conversationThreadId}
                    fallback={
                      <p
                        className="grid h-full place-items-center p-4 text-center text-sm text-muted-foreground"
                        role="alert"
                      >
                        {workspaceCopy[locale].sessionUnavailable}
                      </p>
                    }
                  >
                    <Thread
                      autoFocus={false}
                      direction={getLocaleDirection(locale)}
                      labels={threadLabels[locale]}
                      composerFeatures={threadComposerFeatures}
                      messageRewind={bundle.messageRewind}
                      components={activeThreadComponents}
                    />
                  </LazyVisualBoundary>
                </SideQuestionContext.Provider>
              </WorkspaceThreadChromeContext.Provider>
            ) : (
              <NoAgentEmpty
                dictionary={dictionary}
                onNewAgent={openAgentBuilder}
                builderAvailable={Boolean(agentCreator)}
                onActionError={(reason) => setActionError(toError(reason))}
              />
            )}
          </ToolUiLocaleProvider>
        </WorkspaceStatusNotice>
        <ManageAgents
          creatorAvailable={Boolean(agentCreator)}
          open={managementOpen}
          onOpenChange={setManagementOpen}
          workspace={workspace}
          locale={locale}
          dictionary={dictionary}
          onVisibilityChanged={refreshAfterVisibilityChange}
          onNewAgent={openAgentBuilder}
          onActionError={(reason) => setActionError(toError(reason))}
        />
      </ArtifactWorkspaceBridge>
    </AssistantRuntimeProvider>
  )
}
