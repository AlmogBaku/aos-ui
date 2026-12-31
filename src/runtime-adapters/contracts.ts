import type { AssistantRuntime, Toolkit } from "@assistant-ui/react"
import type { ComposerFeatureViewModel } from "@/components/assistant-ui/composer-features"
import type { VoiceMediaController } from "@/components/assistant-ui/voice/voice-media"
import type { ArtifactMessage } from "@/artifacts/artifacts"
import type {
  CallToolResult,
  ReadResourceResult,
} from "@modelcontextprotocol/client"
import type {
  McpAppFileReadFailure,
  McpAppFiles,
  McpAppModelContextRequest,
  McpAppView,
  SessionPlatform,
} from "@harness-gw/sdk/protocol"
import type { PushSubscriptionManager } from "@/lib/notifications/push-subscription"
export type { RuntimeMode } from "@shared/runtime-modes"

export type AgentStatus =
  | "idle"
  | "active"
  | "running"
  | "attention"
  | "unknown"

/** One flat shape, so `client-contract.ts` can hold it against the client's. */
export type ReadyAgentSummary = {
  kind: "ready"
  id: string
  name: string
  description?: string
  status?: AgentStatus
  /** Native roster activity, distinct from exact Session execution. */
  activity?: "active" | "idle" | "unknown"
  /** Generated robot avatar token, `shape/palette`; absent when unset. */
  avatar?: string
  visibility?: AgentVisibility
  /** The aos adapter reads it from the harness's own Agent metadata. */
  role?: "creator"
  /**
   * The creator Session that made this Agent, which the creator stamps in the
   * harness's own Agent metadata; absent on an Agent made any other way.
   */
  creatorSessionId?: string
  /** The operator silenced this Agent's notifications; absent when not. */
  muted?: true
  /**
   * Where the operator placed this Agent, a non-negative integer, lower
   * first; absent when unplaced, which lists it after every placed Agent.
   */
  position?: number
}

export type AgentSummary = ReadyAgentSummary

export type AgentVisibility = "visible" | "hidden"

/**
 * Every native Agent with its management facts, as one read. The creator is
 * listed like any Agent; management surfaces leave it out.
 */
export type AgentCatalogEntry = {
  summary: ReadyAgentSummary
  visibility: AgentVisibility
  selectable: boolean
  editable: boolean
  /** Whether the runtime can store this Agent's avatar. */
  avatarEditable: boolean
  /** Whether the runtime can store a mute for this Agent. */
  muteEditable: boolean
  /** Whether the runtime can store where the operator places this Agent. */
  positionEditable: boolean
  /** Whether the runtime can store a display name the operator gives this Agent. */
  displayNameEditable: boolean
  /** Whether the runtime can store a description the operator writes. */
  descriptionEditable: boolean
  /**
   * The operator archived this Agent: it stays listed here, flagged, and
   * leaves the workspace whatever its visibility. Its Sessions are untouched.
   */
  archived?: true
  /** Whether the runtime can archive this Agent and unarchive it. */
  archiveEditable: boolean
  /** The summary's `position`, where the operator placed this Agent. */
  position?: number
}

/** Fields an operator changes on an Agent; `avatar: null` clears it. */
export type AgentUpdate = {
  visibility?: AgentVisibility
  avatar?: string | null
  /** Mutes the Agent's notifications, or with `false` unmutes them. */
  muted?: boolean
  /** Places the Agent; a reorder writes each Agent whose place changed. */
  position?: number
  /** The Agent's display name, never blank. */
  displayName?: string
  /** The Agent's description; an empty one clears it. */
  description?: string
  /** Archives the Agent, or with `false` unarchives it; sent alone. */
  archived?: boolean
}

// Actionable Agent update refusals; all other failures remain ordinary Errors.
// The client defines the one class every Agent update failure is an instance
// of, so the avatar save's `instanceof` holds across the package boundary.
export { AgentUpdateError } from "@harness-gw/sdk"

// The connection is gone for a request, whatever the socket closed with; the
// transport's own reason is only its `cause`, so the UI words it itself.
export { AcpConnectionClosedError } from "@harness-gw/sdk"

// ACP's authentication refusal. The operator listener asks for no ACP sign-in,
// so there it means the runtime refused the gateway's credential, and the UI
// words it itself.
export { isAuthenticationRequired } from "@harness-gw/sdk"

export type SessionStatus =
  | "idle"
  | "running"
  | "waiting-for-input"
  | "failed"
  | "unknown"

export type ActivityBase = {
  id: string
  agentId: string
  sessionId: string
  occurredAt: string
  /** Re-sent on connect from what the gateway already held. */
  replayed?: true
}

export type WorkspaceActivityEvent =
  | (ActivityBase & { type: "turn-started"; turnId: string })
  | (ActivityBase & {
      type: "turn-finished" | "turn-failed"
      turnId: string
    })
  | (ActivityBase & {
      type: "attention-requested"
      attentionKind: "question" | "permission"
      requestId: string
      /** One masked line of what is asked; absent when nothing can be shown. */
      requestText?: string
      /** How many further questions the request asks. */
      requestMore?: number
    })
  | (ActivityBase & { type: "attention-resolved"; requestId: string })
  // The aos adapter reports these itself, from the creator Session's turns.
  | (ActivityBase & { type: "agent-ready" | "agent-activation-failed" })

export type SessionMetadata = {
  sessionId: string
  agentId: string
  updatedAt: string
  status: SessionStatus
  /** Provider archival state; absent until a provider read reports it. */
  archived?: boolean
  /** Provider read state; absent when the runtime does not track it. */
  unread?: boolean
  /** Provider pin; absent when the runtime does not track it. */
  pinned?: boolean
  /** Provider creation time; absent when the runtime does not report it. */
  createdAt?: string
  /** External platform the Session came from; absent for AOS-native Sessions. */
  platform?: SessionPlatform
}

export type { SessionPlatform }

/** Which Session actions the selected runtime declares it performs. */
export type SessionActionCapabilities = {
  rename: boolean
  archive: boolean
  delete: boolean
  pin: boolean
  unread: boolean
}

export type TodoStatus = "pending" | "active" | "completed" | "failed"

export type TodoItem = {
  id: string
  label: string
  status: TodoStatus
}

export type SessionCreationOptions = {
  title: string
}

/** One Session a provider search matched, enough to name and open its row. */
export type SessionSearchResult = Pick<
  SessionMetadata,
  "sessionId" | "agentId" | "updatedAt"
> & { title: string }

export type WorkspaceAdapter = {
  /** All supported native identities, including hidden Agents and creators. */
  listAgents(): Promise<AgentSummary[]>
  refreshAgents(): Promise<AgentSummary[]>
  listAgentCatalog?: () => Promise<AgentCatalogEntry[]>
  getSessionMetadata(sessionIds: string[]): Promise<SessionMetadata[]>
  createSession(
    agentId: string,
    options?: SessionCreationOptions
  ): Promise<{ sessionId: string }>
  updateAgent?: (agentId: string, patch: AgentUpdate) => Promise<void>
  subscribeTodos?: (
    sessionId: string,
    listener: (todos: TodoItem[]) => void,
    onError?: (error: Error) => void
  ) => () => void
  subscribeAgentCatalog?: (
    listener: () => void,
    onError?: (error: Error) => void
  ) => () => void
  /**
   * Hears the Session ids on page one of every Agent's catalog each time the
   * runtime re-reads it.
   */
  subscribeSessionCatalog?: (
    listener: (sessionIds: readonly string[]) => void
  ) => () => void
  subscribeSessionMetadata?: (
    sessionIds: readonly string[],
    listener: (metadata: SessionMetadata[]) => void,
    onError?: (error: Error) => void
  ) => () => void
  subscribeActivity?: (
    listener: (event: WorkspaceActivityEvent) => void,
    onError?: (error: Error) => void
  ) => () => void
  /** Idempotent ack that the operator has seen this Session. */
  markSessionRead?: (sessionId: string) => Promise<void>
  /** Marks the Session unread again; optimistic, rolls back on refusal. */
  markSessionUnread?: (sessionId: string) => Promise<void>
  /** Provider-owned pin; rename, archival, and deletion travel with threads. */
  setSessionPinned?: (sessionId: string, pinned: boolean) => Promise<void>
  /**
   * Names the Agent whose History the thread list pages. A runtime whose
   * catalog spans every Agent reads further pages for this Agent alone; the
   * caller reloads the thread list, so its cursor belongs to this Agent.
   */
  scopeSessionCatalog?: (agentId: string) => void
  /**
   * Searches the provider's Sessions, optionally for one Agent. The provider
   * decides what matches: titles at least, message content where it can.
   */
  searchSessions?: (
    query: string,
    agentId?: string
  ) => Promise<readonly SessionSearchResult[]>
  /** What the runtime declares about the Session actions the UI may offer. */
  sessionActionCapabilities?: () => Promise<SessionActionCapabilities>
  /**
   * The Session that is visible, focused, and unobscured, or none, with this
   * connection's presence: a foreground connection nobody is using is idle, and
   * the provider decides from that whether a device still needs a push.
   */
  reportFocus?: (
    sessionId: string | null,
    presence: { foreground: boolean; idle: boolean }
  ) => void
}

export type RuntimeQuestionOption = {
  label: string
  /** Opaque provider value; absent options submit their rendered label. */
  value?: string
  description?: string
}

export type RuntimeQuestion = {
  /** Provider-stable item identity for batched interaction responses. */
  id?: string
  /** The provider's short label, when it has one; the browser numbers it when not. */
  header?: string
  prompt: string
  options: readonly RuntimeQuestionOption[]
  multiple?: boolean
  custom?: boolean
}

export type RuntimeQuestionRequest = {
  kind: "question"
  requestId: string
  sessionId: string
  questions: readonly RuntimeQuestion[]
  /** Non-actionable native requests remain inspectable after expiry/recovery. */
  status?: "expired" | "recovered"
}

export type RuntimeQuestionResponse = {
  kind: "question"
  answers: string[][]
}

/** Snapshots are immutable and stable until subscribe signals a change. */
export type RuntimeInteractionAdapter = {
  respond(
    request: RuntimeQuestionRequest,
    response: RuntimeQuestionResponse
  ): Promise<void>
  reject(request: RuntimeQuestionRequest): Promise<void>
  dismiss?(request: RuntimeQuestionRequest): void
  getPending(sessionId: string): RuntimeQuestionRequest | undefined
  subscribe(
    sessionId: string,
    listener: () => void,
    onError?: (error: Error) => void
  ): () => void
}

export type ArtifactSource =
  | { type: "inline"; data: string; encoding: "utf8" | "base64" }
  | { type: "url"; url: string }
  | { type: "provider"; reference: string }

export type ArtifactDescriptor = {
  id: string
  filename: string
  mimeType?: string
  sizeBytes?: number
  source: ArtifactSource
}

export type ArtifactResolveOptions = {
  artifact: ArtifactDescriptor
  agentId: string
  sessionId: string
  signal: AbortSignal
}

export type ArtifactAdapter = {
  resolve(input: ArtifactResolveOptions): Promise<Blob>
}

/**
 * What an MCP App view shows: a tool call's own view, or a published Artifact
 * (an attachment) shown in the deployment's configured file viewer App.
 */
export type McpAppTarget = {
  agentId: string
  sessionId: string
} & ({ toolCallId: string } | { artifactId: string })

/**
 * A view did not open for now, such as while the runtime is busy or out of
 * reach, so asking again may open it; every other `open` failure is final.
 */
export class McpAppOpenInterruptedError extends Error {
  constructor() {
    super("The view did not open for now")
    this.name = "McpAppOpenInterruptedError"
  }
}

/**
 * The runtime refused to renew a view's file addresses, and asking again would
 * be refused again; every other renewal failure remains an ordinary Error.
 */
export class McpAppFilesRefusedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "McpAppFilesRefusedError"
  }
}

/**
 * A view's read of a file address failed for a reason the runtime names,
 * which the host hands the view as the read's JSON-RPC `data.reason`; every
 * other read failure remains an ordinary Error.
 */
export class McpAppResourceReadError extends Error {
  constructor(readonly reason: McpAppFileReadFailure) {
    super(`The resource could not be read: ${reason}`)
    this.name = "McpAppResourceReadError"
  }
}

export type McpAppAdapter = {
  /**
   * The call's view. The arguments its `files` name are withheld from its
   * `toolInput`, and each is offered at an absolute address instead.
   * Rejects with `McpAppOpenInterruptedError` when asking again may help.
   */
  open(input: McpAppTarget, signal?: AbortSignal): Promise<McpAppView>
  callTool(
    input: McpAppTarget & { name: string; arguments: Record<string, unknown> }
  ): Promise<CallToolResult>
  /** Rejects with `McpAppResourceReadError` for a failure it names. */
  readResource(
    input: McpAppTarget & { uri: string }
  ): Promise<ReadResourceResult>
  /** Fresh absolute addresses for the files `open` withheld, under new tokens. */
  renewFiles(input: McpAppTarget): Promise<McpAppFiles>
  /**
   * What the view tells the model, which replaces what it told it before, for
   * the Session's next turn. Rejects where the runtime takes none.
   */
  updateModelContext(
    input: McpAppTarget & McpAppModelContextRequest
  ): Promise<void>
}

/**
 * What the last settled turn used, in raw tokens, as the provider reported it.
 * Every count is optional: a provider reports only what it measures.
 */
export type ComposerTurnUsage = {
  readonly inputTokens?: number | undefined
  readonly outputTokens?: number | undefined
  readonly thoughtTokens?: number | undefined
  readonly cachedReadTokens?: number | undefined
  readonly cachedWriteTokens?: number | undefined
  readonly totalTokens?: number | undefined
}

/** The model and reasoning effort the provider says the Session is on. */
export type ComposerModelCurrent = {
  readonly selectedId: string
  readonly effortId?: string | undefined
}

/**
 * A provider-side model change the composer follows as it happens, for
 * example after a slash command or another client switched the Session.
 * `current` returns the same reference until the next change replaces it,
 * which is what `useSyncExternalStore` requires.
 */
export type ComposerModelFeed = {
  readonly current: () => ComposerModelCurrent | undefined
  readonly subscribe: (listener: () => void) => () => void
}

/** Where a side question stands, as its tray row shows it. */
export type SideQuestionSnapshot = {
  /** `needs-input` waits on a request only its fork can answer. */
  readonly state: "asking" | "answered" | "needs-input" | "failed"
  /** The reply so far, streaming while the state is `asking`. */
  readonly answer?: string
  readonly error?: string
  /** The fork answering it, once the runtime has made one. */
  readonly sessionId?: string
}

/**
 * One question asked in a fork of a Session, answered without touching that
 * Session. Snapshots are immutable and stable until `subscribe` signals.
 */
export type SideQuestion = {
  subscribe(listener: () => void): () => void
  snapshot(): SideQuestionSnapshot
  /** Stops the fork's turn if it still runs, then deletes the fork. */
  dismiss(): Promise<void>
  /** Keeps the fork as an ordinary Session; a later `dismiss` deletes nothing. */
  keep(): Promise<{ sessionId: string }>
}

/**
 * The gateway's own Tailscale node: off, starting, waiting for a person to
 * approve it at `loginUrl`, on the tailnet at `url`, or failed with a short
 * `error`. It describes the gateway, never this device's connection to it.
 */
export type TailnetState =
  | { state: "off" }
  | { state: "starting" }
  | { state: "needs_login"; loginUrl?: string }
  | { state: "running"; url?: string }
  | { state: "failed"; error?: string }

/** The complete provider-neutral browser interface consumed by the workspace. */
export type HarnessRuntime = {
  assistantRuntime: AssistantRuntime
  workspace: WorkspaceAdapter
  /**
   * Creates a provider-owned local draft without performing a remote write. A
   * runtime with no draft of its own only hears which Agent the chat is with.
   */
  createSessionDraft?: (agentId: string) => Promise<string | undefined>
  /**
   * A hint that the operator may pick the Agent soon, so its New session can
   * open ready. A runtime may ignore it, and it never changes what is shown.
   */
  prepareNewSession?: (agentId: string) => void
  /**
   * Present only where the runtime forks Sessions for this operator: a new
   * Session of the same Agent holding the conversation so far, which the
   * source Session keeps as it is.
   */
  forkSession?: (sessionId: string) => Promise<{ sessionId: string }>
  /**
   * Present only where the runtime forks Sessions for this operator: asks
   * `question` in a hidden fork of the Session and follows its answer.
   */
  sideQuestion?: (sessionId: string, question: string) => SideQuestion
  /**
   * Sends a turn into a Session whether or not a thread shows it, leaving every
   * thread and composer as they are. Resolves once the runtime admits the
   * prompt, never waiting for the turn to end; rejects with its refusal.
   */
  startTurn?: (sessionId: string, text: string) => Promise<void>
  interactions?: RuntimeInteractionAdapter
  artifacts?: {
    resolver: ArtifactAdapter
    projectMessages?: (
      messages: readonly ArtifactMessage[]
    ) => readonly ArtifactMessage[]
  }
  /** Present only where the runtime hosts MCP App views. */
  mcpApps?: McpAppAdapter
  composer?: ComposerFeatureViewModel
  /** Omit for ordinary local branches; false hides durable Edit and Retry. */
  messageRewind?:
    | false
    | {
        runConfig(sourceUserId: string): {
          custom: Record<string, unknown>
        }
      }
  media?: VoiceMediaController
  assistantConfig?: { instructions?: string; toolkit?: Toolkit }
  activityCoverage: "workspace" | "active-session"
  /** Present only where the provider can subscribe this device to Web Push. */
  push?: PushSubscriptionManager
  environmentLabel?: string
  /**
   * Present while the connection is recovering, past its grace, and for a
   * moment once it has recovered; the runtime keeps retrying on its own.
   */
  connectionStatus?: "reconnecting" | "capacity" | "reconnected"
  /**
   * Present while the selected Session is gone at its provider, or while it
   * rejoins past the connection notice's grace; the runtime keeps retrying.
   */
  sessionStatus?: "unavailable" | "reconnecting"
  /**
   * The gateway's Tailscale node, present only on an operator surface whose
   * gateway has reported it; a guest's runtime never carries it.
   */
  tailnet?: TailnetState
}

export type WorkspaceCapabilities = {
  agentCatalog: boolean
  agentUpdates: boolean
  todos: boolean
  agentCreation: boolean
  activityEvents: boolean
  sessionReadState: boolean
  sessionRename: boolean
  sessionArchival: boolean
  sessionDeletion: boolean
  sessionPin: boolean
}
