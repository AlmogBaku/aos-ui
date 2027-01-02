import { useEffect, useMemo, useState, useSyncExternalStore } from "react"
import type {
  AvailableCommand,
  ContentBlock,
  SessionConfigOption,
} from "@agentclientprotocol/sdk/experimental/v2/unstable"
import {
  ExportedMessageRepository,
  MessageNotSentError,
} from "@assistant-ui/core"
import type {
  AppendMessage,
  AssistantRuntime,
  AttachmentAdapter,
  CompleteAttachment,
  DictationAdapter,
  ExternalStoreAdapter,
  FeedbackAdapter,
  RealtimeVoiceAdapter,
  SpeechSynthesisAdapter,
  ThreadComposerRuntime,
  ThreadMessage,
  ThreadMessageLike,
  ThreadRuntime,
} from "@assistant-ui/core"
import {
  createRuntimeExtras,
  useExternalStoreRuntime,
} from "@assistant-ui/core/react"
import type { z } from "zod"

import {
  HGW_ATTACHMENT_URI_SCHEME,
  HGW_JSONRPC_ERRORS,
  HGW_METHODS,
  HgwComposerPrefillNotificationSchema,
  HgwErrorNotificationSchema,
  HgwWaitingNotificationSchema,
  type HgwHistoryCursor,
  type HgwPromptMetaSchema,
} from "@harness-gw/sdk/protocol"
import {
  type Logger,
  type AcpApprovals,
  isAuthenticationRequired,
  subscribeHgwNotification,
  type AcpConnection,
} from "@harness-gw/sdk"
import { tabAcpLogger } from "@/runtime-adapters/aos/acp/tab"

import type {
  RuntimeInteractionAdapter,
  TodoItem,
} from "@/runtime-adapters/contracts"
import {
  queueControlsExtras,
  type QueueControlsExtras,
  type QueueDraft,
} from "@/runtime-adapters/queue-controls"
import {
  threadHistoryExtras,
  type ThreadHistoryState,
} from "@/runtime-adapters/thread-history"
import {
  childSessionExtras,
  type ChildSessionControls,
  type ChildSessionExtras,
} from "@/runtime-adapters/child-sessions"

import {
  createWaitingPrompts,
  draftOf,
  isTakenBack,
  joinedText,
} from "./acp-waiting-prompts"

// Lazy logger for background error reporting.
let _runtimeLog: Logger | undefined
const runtimeLog = () => (_runtimeLog ??= tabAcpLogger())
import {
  applyApprovals,
  applyChildApprovals,
  applyChildUpdate,
  applyUpdate,
  childSessions,
  clearTranscript,
  failedUnstored,
  failLatestTurn,
  failSession,
  initialProjectorState,
  LOCAL_PROMPT_PREFIX,
  messageBlocks,
  prependMessages,
  renameMessage,
  replacedTurns,
  resumeWait,
  retainMessages,
  stoppedBeforeReply,
  toThreadMessages,
  type ProjectorExecution,
  type ProjectorState,
  type TurnFailure,
} from "./session-projector"

/**
 * The Assistant UI runtime over one ACP Session. A closure owns the projected
 * state, the connection subscriptions, and the prompt writes; the thread itself
 * stays an ordinary Assistant UI external store. The Session binding is
 * mutable, so a local draft keeps one store across the `session/new` its first
 * turn performs.
 */

type PromptMeta = z.infer<typeof HgwPromptMetaSchema>

export type AcpRuntimeExtras = {
  readonly execution: ProjectorExecution
  readonly todos: readonly TodoItem[]
  readonly configOptions?: readonly SessionConfigOption[]
  readonly commands?: readonly AvailableCommand[]
  /** The Session's older history, once a replay has said where it stands. */
  readonly history?: ThreadHistoryState
}

/** One attachment of a staged batch, as the prompt links it. */
export type AcpStagedAttachment = {
  readonly id: string
  readonly name: string
  readonly contentType?: string
}

/** The server-owned batch a prompt references by id. */
export type AcpAttachmentStage = {
  readonly stageId: string
  readonly attachments: readonly AcpStagedAttachment[]
}

export type UseAcpRuntimeOptions = {
  connection: AcpConnection
  /**
   * The connection's permission requests, shown and answered as tool
   * approvals. They outlive the thread, since the gateway sends each one once.
   */
  approvals?: AcpApprovals
  /** The connection's questions, followed so an answered wait reads as running. */
  interactions?: SessionQuestions
  sessionId: string | undefined
  agentId: string
  isDisabled?: boolean
  enableMessageQueue?: boolean
  /**
   * Whether the thread's subagent cards may answer and stop the child Sessions
   * behind them. A surface that must never act for a child, as the guest surface
   * is, passes `false`.
   */
  childSessionControls?: boolean
  adapters?: {
    attachments?: AttachmentAdapter
    speech?: SpeechSynthesisAdapter
    dictation?: DictationAdapter
    voice?: RealtimeVoiceAdapter
    feedback?: FeedbackAdapter
  }
  /**
   * Holds whatever else projects the Session for as long as the thread binds
   * it, joined before the replay so the projection sees all of it.
   */
  subscribeSession?: (sessionId: string) => () => void
  /**
   * Resolves the Session a local draft's turn belongs to, creating it when the
   * thread has none yet. The controller binds what it resolves before prompting.
   */
  resolveSessionId?: () => Promise<string | undefined>
  /**
   * Hears how a local draft's first turn ended: accepted, the thread takes the
   * Session it resolved; refused, the controller has already unbound it, so the
   * draft stays one that names no Session.
   */
  settleDraftTurn?: (accepted: boolean) => void
  /**
   * Hears that a local draft's first turn found its Session gone, and answers
   * whether `resolveSessionId` now resolves another to send the turn to.
   */
  replaceDraftSession?: () => boolean
  /** Uploads the composer's bytes; the prompt links the batch this staged. */
  stageAttachments?: (
    sessionId: string,
    attachments: readonly CompleteAttachment[]
  ) => Promise<AcpAttachmentStage>
  /** Resolves the provider turn a rewind replaces before Edit or Retry. */
  messageRewind?: (
    sourceUserId: string
  ) => { rewindSourceId: string } | undefined
  onStateChange?: (state: ProjectorState) => void
  /** The next turn the provider suggests for this Session's composer. */
  onComposerPrefill?: (text: string) => void
  /**
   * Localizes a normalized failure code, keeping the gateway's own description
   * for a code this build does not know. ACP's authentication refusal comes as
   * `AUTHENTICATION_REFUSAL`, which only the caller's listener can word.
   */
  describeRunError?: (code: string | undefined, fallback: string) => string
}

export const acpExtras = createRuntimeExtras<AcpRuntimeExtras>("useAcpRuntime")

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null

/** Text the user wrote, plus links to the batch the gateway staged for it. */
function promptBlocks(
  message: AppendMessage,
  stage: AcpAttachmentStage | undefined
) {
  const text = message.content.flatMap((part) =>
    part.type === "text" && part.text.length > 0
      ? [{ type: "text" as const, text: part.text }]
      : []
  )
  if (stage === undefined) return text
  const links = stage.attachments.map((attachment) => ({
    type: "resource_link" as const,
    uri: `${HGW_ATTACHMENT_URI_SCHEME}${stage.stageId}/${attachment.id}`,
    name: attachment.name,
    ...(attachment.contentType === undefined
      ? {}
      : { mimeType: attachment.contentType }),
  }))
  return [...text, ...links]
}

/**
 * Keeps the turns before the one the provider replaced, plus the turn just
 * echoed for it, which the rewind's own span would otherwise take with it.
 */
function rewound(
  state: ProjectorState,
  rewoundFrom: string | undefined,
  localId: string
) {
  if (rewoundFrom === undefined) return state
  const ids = state.messages.map((message) => message.id)
  const at = ids.indexOf(rewoundFrom)
  return at < 0 ? state : retainMessages(state, [...ids.slice(0, at), localId])
}

const withoutMessage = (state: ProjectorState, dropped: string) =>
  retainMessages(
    state,
    state.messages.flatMap(({ id }) => (id === dropped ? [] : [id]))
  )

/** The refusal of a Stop the gateway cannot be told of now. */
const STOP_OFFLINE =
  "Not connected, so nothing was stopped. Try again once you're back online."

/** The refusal of a Retry whose turn replayed with no text or link to resend. */
const NOTHING_TO_RESEND = "This turn has no text to send again."

/**
 * ACP's authentication refusal, by the public name the gateway gives it. What
 * it refuses depends on the listener: an operator's runtime credential, or a
 * guest's invitation.
 */
export const AUTHENTICATION_REFUSAL = "authentication_required"

/** The normalized failure behind a refusal the operator can act on. */
const REFUSAL_CODES: Readonly<Record<number, string>> = {
  [HGW_JSONRPC_ERRORS.turnInProgress]: "HGW_SESSION_BUSY",
  [HGW_JSONRPC_ERRORS.temporarilyUnavailable]: "HGW_PROVIDER_UNAVAILABLE",
  [HGW_JSONRPC_ERRORS.requestTooLarge]: "HGW_REQUEST_TOO_LARGE",
}

/** ACP's "resource not found", which refuses a Session its provider lost. */
const SESSION_GONE_CODE = -32002

/** The pace streamed text is told at, matching how often it is drawn. */
const TEXT_TOLD_EVERY_MS = 50

/** A refusal because the provider no longer has the Session, by RPC or HTTP. */
const isSessionGone = (error: unknown) =>
  isRecord(error) &&
  (error.code === SESSION_GONE_CODE || error.code === "not_found")

/** A refusal because the provider does not hold the message to rewind to. */
const isRewindConflict = (error: unknown) =>
  isRecord(error) &&
  isRecord(error.data) &&
  error.data.code === "HGW_REWIND_CONFLICT"

/** How a resume ended: replayed, refused for good, or left behind by a rebinding. */
type ResumeOutcome = "replayed" | "refused" | "abandoned"

/**
 * What the gateway refused a turn with, as copy the operator can read. The
 * normalized code carries the workspace's own wording; anything else keeps the
 * gateway's description rather than inventing one.
 */
function refusalText(
  error: unknown,
  describe: ControllerCallbacks["describeRunError"]
) {
  // A refusal the gateway names carries its code as the error's data.
  const named =
    isRecord(error) &&
    isRecord(error.data) &&
    typeof error.data.code === "string"
      ? error.data.code
      : undefined
  const code =
    named ??
    (isAuthenticationRequired(error)
      ? AUTHENTICATION_REFUSAL
      : isRecord(error) && typeof error.code === "number"
        ? REFUSAL_CODES[error.code]
        : undefined)
  const reported = error instanceof Error ? error.message : String(error)
  return describe?.(code, reported) ?? reported
}

/** What a Session's question shows: only whether one is pending. */
type SessionQuestions = Pick<
  RuntimeInteractionAdapter,
  "getPending" | "subscribe"
>

type ControllerOptions = {
  connection: AcpConnection
  approvals: AcpApprovals | undefined
  interactions: SessionQuestions | undefined
  /** The Session this thread opened with; a local draft has none yet. */
  sessionId: string | undefined
}

/**
 * The callers' latest callbacks, handed over on each render. Everything the
 * caller supplies belongs here rather than in the controller's identity: a
 * callback that changes identity mid-thread — one closing over the
 * `AssistantClient`, which a thread-list switch replaces — would otherwise
 * rebuild the controller and replay the whole Session a second time.
 */
type ControllerCallbacks = Pick<
  UseAcpRuntimeOptions,
  | "subscribeSession"
  | "resolveSessionId"
  | "settleDraftTurn"
  | "replaceDraftSession"
  | "stageAttachments"
  | "messageRewind"
  | "onStateChange"
  | "onComposerPrefill"
  | "describeRunError"
>

function createAcpController({
  sessionId: openedWith,
  connection,
  approvals,
  interactions,
}: ControllerOptions) {
  let callbacks: ControllerCallbacks = {}
  let state = initialProjectorState
  /** unbound → bound: the Session this controller subscribes to and prompts. */
  let bound: string | undefined
  let unsubscribe: (() => void) | undefined
  /** Whether the Session the thread opened with has replayed its history. */
  let loading = openedWith !== undefined
  /** Rises with every binding, so a resume a rebinding left behind shows. */
  let bindings = 0
  let version = 0
  let locals = 0
  let repository = ExportedMessageRepository.fromArray([])
  let repositoryOf: ProjectorState | undefined
  const listeners = new Set<() => void>()
  /** A draft's message was accepted, so the Session made for it stays. */
  let drafted = false

  /**
   * Older history. The cursor is what the latest replay reported, then what
   * each page after it did; `undefined` means no replay has said yet. A page
   * belongs to the transcript it was asked for: every replay start and settle,
   * binding, and accepted rewind bumps `transcripts`, and a page that lands
   * under another one is dropped. A page waits for any replay under way.
   */
  let pagesEnabled = false
  let cursor: HgwHistoryCursor | undefined
  /** An accepted rewind moved the provider's history under the cursor. */
  let cursorStale = false
  let olderLoading = false
  let olderFailed = false
  let transcripts = 0
  /** Accepted rewinds, so a replay that started before one leaves it stale. */
  let rewinds = 0
  /** The load that owns `olderLoading`, so a rebinding can release it. */
  let loads = 0

  const notify = () => {
    version += 1
    for (const listener of listeners) listener()
  }

  /**
   * A from-start replay arrives as one update per stored part, so a Session
   * with hundreds of them would rebuild the thread and repaint once per part
   * for a transcript the reader only ever sees whole. Every update still
   * applies in arrival order; only the telling waits until no replay is under
   * way, and until then the reader keeps the transcript it was last told.
   */
  let replaying = 0
  let untold = false
  let shown = state
  /**
   * The turns the latest replay replaces, until it drops them: at its first
   * update, or as it completes if it carried none. A refused replay drops
   * nothing, and one that fails partway is discarded, so the transcript stays
   * as the provider last replayed it until a later replay settles.
   */
  let replacing: ReadonlySet<string> | undefined

  /**
   * A reply streams in as dozens of pieces a second, and telling each one
   * redraws the thread. The first is told at once; those right behind it are
   * told together, at the pace the text is drawn (`STREAMING_REVEAL`).
   * Anything but text is told at once, with whatever text came before it.
   */
  let toldAt = -Infinity
  let telling: ReturnType<typeof setTimeout> | undefined

  const announce = () => {
    clearTimeout(telling)
    telling = undefined
    toldAt = performance.now()
    shown = state
    untold = false
    notify()
    callbacks.onStateChange?.(state)
  }

  const commit = (next: ProjectorState, text = false) => {
    if (next === state) return
    state = next
    if (replaying > 0) {
      untold = true
      return
    }
    const wait = text ? toldAt + TEXT_TOLD_EVERY_MS - performance.now() : 0
    if (wait <= 0) return announce()
    untold = true
    telling ??= setTimeout(() => {
      telling = undefined
      // A replay that began since tells everything as it ends.
      if (replaying === 0 && untold) announce()
    }, wait)
  }

  /** The provider's suggested next turn, for the bound Session's composer. */
  const observePrefill = (params: unknown) => {
    const parsed = HgwComposerPrefillNotificationSchema.safeParse(params)
    if (!parsed.success || parsed.data.sessionId !== bound) return
    callbacks.onComposerPrefill?.(parsed.data.text)
  }

  /** The provider turn a rewind replaces, paired with its projected id. */
  const rewindFor = (sourceId: string | null) => {
    const resolved = sourceId ? callbacks.messageRewind?.(sourceId) : undefined
    return resolved && sourceId ? { meta: resolved, sourceId } : undefined
  }

  /** Whether a resume still belongs to the binding that started it. */
  const isBound = (session: string, generation: number) =>
    bound === session && generation === bindings

  /**
   * Replays the Session from the start and says how that went. The
   * connection runs one replay at a time and waits out a refused join
   * itself, so only a Session gone at its provider is refused. The outcome
   * ends the thread's wait for its history, unless a rebinding left it
   * behind.
   */
  const replaySession = async (
    session: string,
    generation: number
  ): Promise<ResumeOutcome> => {
    let outcome: ResumeOutcome = "replayed"
    try {
      await connection.replay(session)
    } catch {
      outcome = isBound(session, generation) ? "refused" : "abandoned"
    }
    if (outcome !== "abandoned" && loading) {
      loading = false
      notify()
    }
    return outcome
  }

  /** Where a message the provider never kept goes back to: the composer. */
  let handBack: ((message: AppendMessage) => void) | undefined
  /** Where the words of waiting messages taken back go. */
  let placeDraft: ((draft: QueueDraft) => void) | undefined
  /**
   * Where a prompt this tab stopped before any reply reopens: an edit of it,
   * so the corrected prompt replaces the one the provider already kept.
   */
  let reopen: ((messageId: string) => void) | undefined
  /** This tab asked the running run to stop, and the run has not ended yet. */
  let stopAsked = false
  /** Hands the message back, saying whether anything took it. */
  const returnUnsent = (message: AppendMessage) => {
    if (!handBack) return false
    handBack(message)
    return true
  }
  /** What the runtime holds behind its running turn, as the gateway lists it. */
  const waiting = createWaitingPrompts({
    connection,
    session: () => bound,
    changed: notify,
    handBack: (draft) => placeDraft?.(draft),
  })
  /**
   * The messages sent here since the last that opened a turn of its own, under
   * the ids the gateway assigned them: a runtime may run several as one turn.
   */
  let sent: { readonly id: string; readonly message: AppendMessage }[] = []

  /**
   * A run that failed before it wrote a reply has no turn to show the failure
   * on, and an edit it carried has already dropped turns the provider may still
   * hold; a run its runtime reset leaves a reply the runtime never stored. The
   * failure reads where a refusal does, and the Session reloads so the
   * thread matches what the provider kept; the reload rebuilds the thread, so
   * the failure is shown again on the thread it rebuilt. A message sent here
   * that the provider never kept goes back to the composer, so the operator's
   * words outlive the turn that lost them.
   */
  const failUnanswered = (
    session: string,
    generation: number,
    error: TurnFailure | undefined
  ) => {
    // The messages the turn answers: the last ones with no reply between them.
    const last = state.messages.findLastIndex(({ role }) => role === "user")
    const from = state.messages.findLastIndex(
      ({ role }, at) => at < last && role !== "user"
    )
    const asked = state.messages.slice(from + 1, last + 1)
    const failed = sent.filter(({ id }) => asked.some((each) => each.id === id))
    sent = []
    commit(failLatestTurn(state, error))
    replaySession(session, generation).then(
      (outcome) => {
        if (!isBound(session, generation)) return
        const lost =
          outcome === "replayed"
            ? failed.filter(
                ({ id }) => !state.messages.some((each) => each.id === id)
              )
            : []
        // Each goes ahead of what the composer holds, so the last goes first.
        const returned = lost
          .toReversed()
          .map(({ message }) => returnUnsent(message))
          .includes(true)
        commit(failLatestTurn(state, returned ? { ...error, returned } : error))
      },
      (err: unknown) => runtimeLog().warn({ err }, "session.replay_failed")
    )
  }

  /**
   * A prompt this tab stopped before any reply. The provider usually kept it,
   * and it reopens as an edit of itself; one stopped before the provider took
   * it is in no history to edit, so the Session reloads to tell, and its words
   * go back to the composer as a new message.
   */
  const settleStopped = (
    session: string,
    generation: number,
    messageId: string
  ) => {
    const message = sent.find(({ id }) => id === messageId)?.message
    if (!message) return reopen?.(messageId)
    replaySession(session, generation).then(
      (outcome) => {
        if (!isBound(session, generation)) return
        const kept = state.messages.some(({ id }) => id === messageId)
        if (outcome === "replayed" && !kept)
          returnUnsent({ ...message, sourceId: null })
        else reopen?.(messageId)
      },
      (err: unknown) => runtimeLog().warn({ err }, "session.replay_failed")
    )
  }

  /**
   * Subscribes to one Session and replays it from the start. Resuming is what
   * binds a Session, so a draft's first turn resumes the Session it creates.
   */
  const bind = (next: string) => {
    if (next === bound) return
    unsubscribe?.()
    bound = next
    stopAsked = false
    bindings += 1
    transcripts += 1
    cursor = undefined
    cursorStale = false
    olderLoading = false
    olderFailed = false
    waiting.list([])
    const generation = bindings
    /** The provider reported the Session gone, so a restored transcript is. */
    let gone = false
    // What is already pending was sent before this thread bound the Session.
    const takeApprovals = () => {
      if (approvals) commit(applyApprovals(state, approvals.list(next)))
    }
    takeApprovals()
    // What the run waits on: a pending question, or a permission nobody has
    // answered, expired ones included since the gateway decides what those
    // end. An answer, given here or elsewhere, or a withdrawal releases it.
    const waitsOn = () =>
      interactions?.getPending(next) !== undefined ||
      (approvals
        ?.list(next)
        .some(
          ({ optionId, resolution }) =>
            optionId === undefined && resolution !== "cancelled"
        ) ??
        false)
    let asked = waitsOn()
    // The run goes on once nothing holds it, which the gateway restates only
    // after the provider takes the answer.
    const followWait = () => {
      const was = asked
      asked = waitsOn()
      if (was && !asked) commit(resumeWait(state))
    }
    // A child Session's requests are asked under its own id, so each child the
    // Session announces is followed for them as long as the thread binds it.
    const childApprovals = new Map<string, () => void>()
    const takeChildApprovals = () => {
      if (!approvals) return
      for (const { sessionId } of childSessions(state)) {
        const take = () =>
          commit(
            applyChildApprovals(state, sessionId, approvals.list(sessionId))
          )
        if (!childApprovals.has(sessionId))
          childApprovals.set(sessionId, approvals.subscribe(sessionId, take))
        take()
      }
    }
    const subscriptions = [
      callbacks.subscribeSession?.(next) ?? (() => {}),
      approvals?.subscribe(next, () => {
        takeApprovals()
        followWait()
      }) ?? (() => {}),
      interactions?.subscribe(next, followWait) ?? (() => {}),
      connection.subscribe(next, {
        state: () => waiting.connectionChanged(),
        update: (update, meta) => {
          const before = state
          const base =
            replacing === undefined ? state : clearTranscript(state, replacing)
          replacing = undefined
          commit(
            applyUpdate(base, update, meta),
            update.sessionUpdate === "agent_message_chunk" ||
              update.sessionUpdate === "agent_thought_chunk"
          )
          if (update.sessionUpdate === "subagent_update") takeChildApprovals()
          // A replayed failure is already what the provider holds.
          if (replaying === 0 && failedUnstored(before, state))
            failUnanswered(next, generation, state.execution.error)
          if (stopAsked && state.execution.status !== "running") {
            stopAsked = false
            const stopped = stoppedBeforeReply(before, state)
            if (replaying === 0 && stopped !== undefined)
              settleStopped(next, generation, stopped)
          }
        },
        // A child Session's own updates arrive under its id, after the report
        // that announced it, and its card shows them.
        child: (childSessionId, update, meta) => {
          commit(applyChildUpdate(state, childSessionId, update, meta))
          if (update.sessionUpdate === "subagent_update") takeChildApprovals()
        },
        // The replay carries the Session whole: it replaces the transcript,
        // and a fresh cursor comes with it.
        replay: () => {
          const prior = state
          const replaced = replacedTurns(state)
          replacing = replaced
          replaying += 1
          transcripts += 1
          const before = connection.history(next)
          const rewound = rewinds
          return (replayed) => {
            if (replacing === replaced) {
              replacing = undefined
              if (replayed) commit(clearTranscript(state, replaced))
            } else if (!replayed && isBound(next, generation)) {
              // Only part of the Session arrived. The approvals the replay
              // outlived, and a report that the Session is gone, lay over the
              // transcript it began from.
              commit(gone ? failSession(prior, { code: "not_found" }) : prior)
              takeApprovals()
            }
            transcripts += 1
            const after = connection.history(next)
            const moved = bound === next && after !== before
            if (moved) {
              cursor = after
              // A rewind accepted mid-replay may have moved what it already
              // read.
              if (rewinds === rewound) cursorStale = false
            }
            replaying -= 1
            if (replaying === 0 && untold) announce()
            else if (moved) notify()
          }
        },
      }),
      connection.subscribeNotification(
        HGW_METHODS.notify.composerPrefill,
        observePrefill
      ),
      subscribeHgwNotification(
        connection,
        HGW_METHODS.notify.waiting,
        HgwWaitingNotificationSchema,
        (report) => {
          if (report.sessionId === bound) waiting.list(report.waiting)
        }
      ),
      // The provider no longer holds the Session, so nothing runs in it again.
      subscribeHgwNotification(
        connection,
        HGW_METHODS.notify.error,
        HgwErrorNotificationSchema,
        ({ sessionId, code }) => {
          if (sessionId !== bound || code !== "not_found") return
          gone = true
          commit(failSession(state, { code }))
        }
      ),
    ]
    unsubscribe = () => {
      for (const off of subscriptions) off()
      for (const off of childApprovals.values()) off()
    }
    replaySession(next, generation).catch((err: unknown) =>
      runtimeLog().warn({ err }, "session.replay_failed")
    )
  }

  /** Stops following the bound Session, leaving the thread unbound. */
  const unbind = () => {
    unsubscribe?.()
    unsubscribe = undefined
    bound = undefined
  }

  /**
   * A draft's first message, from the moment it is sent until the provider
   * takes it. Its Session can take seconds to make, and the thread shows the
   * message and an Agent at work meanwhile.
   */
  let starting: { localId: string; content: ContentBlock[] } | undefined
  /** Stop was asked for before there was a turn to stop. */
  let stopAtStart = false
  const showStarting = () => {
    if (starting)
      commit(
        applyUpdate(
          state,
          {
            sessionUpdate: "user_message",
            messageId: starting.localId,
            content: starting.content,
          },
          undefined
        )
      )
  }

  /** The bound Session, creating one for a local draft's first turn. */
  const boundSession = async () => {
    if (bound !== undefined) return bound
    const resolved = await callbacks.resolveSessionId?.()
    if (resolved === undefined)
      throw new Error("The ACP Session is not initialized")
    // The replay a binding starts drops what the thread held before it, so the
    // first message steps out for it. The reader is told neither step.
    if (starting) state = withoutMessage(state, starting.localId)
    bind(resolved)
    showStarting()
    return resolved
  }

  /** Uploads the turn's bytes so the prompt can link them by stage id. */
  const stage = async (sessionId: string, message: AppendMessage) => {
    const attachments = message.attachments ?? []
    if (attachments.length === 0) return undefined
    const { stageAttachments } = callbacks
    if (!stageAttachments)
      throw new Error("AOS attachment staging is unavailable")
    return stageAttachments(sessionId, attachments)
  }

  /**
   * Reports a turn that never ran. Nothing is recoverable from the thread, so
   * the error is the signal Assistant UI hands back to the composer with the
   * operator's text and attachments; a caller Assistant UI does not restore
   * for passes the message, and it goes back to the composer here.
   */
  const refuse = (error: unknown, unsent?: AppendMessage) => {
    const reported = refusalText(error, callbacks.describeRunError)
    // An edit of a message the provider does not hold is refused every time,
    // so its words go back as a new message.
    const returned =
      unsent !== undefined &&
      returnUnsent(
        isRewindConflict(error) ? { ...unsent, sourceId: null } : unsent
      )
    // The refusal arrives already worded for the operator, so it fills the
    // description half of the one failure shape every failed turn carries.
    commit(
      failLatestTurn(state, {
        message: reported,
        ...(returned && { returned }),
      })
    )
    return new MessageNotSentError(reported)
  }

  /** The id a message shows under until the gateway assigns it one. */
  const nextLocalId = () => {
    locals += 1
    return `${LOCAL_PROMPT_PREFIX}${locals}`
  }

  /** Takes a message the provider does not hold out of the transcript. */
  const dropLocal = (localId: string) => commit(withoutMessage(state, localId))

  /** Whether a turn owns the Session, at work or awaiting an answer. */
  const isBusy = () =>
    state.execution.status === "running" ||
    state.execution.status === "waiting-for-input"

  /**
   * Whether a Stop reaches the gateway now. The connection would hold one until
   * the Session rejoins, where it stops whatever runs by then, so it is refused
   * instead, and the operator told.
   */
  const canStop = () => {
    if (waiting.online()) return true
    waiting.refuseStop(
      callbacks.describeRunError?.("AOS_STOP_OFFLINE", STOP_OFFLINE) ??
        STOP_OFFLINE
    )
    return false
  }

  const cancelTurn = () => {
    if (bound === undefined || !canStop()) return
    if (state.execution.status === "running") stopAsked = true
    waiting.stopped()
    connection.cancel(bound)
  }

  /** Shows the turn, prompts it, and answers the id the gateway assigned it. */
  const prompt = async (
    sessionId: string,
    blocks: readonly ContentBlock[],
    meta: PromptMeta,
    localId: string,
    rewoundFrom?: string
  ) => {
    const content = [...blocks]
    commit(
      applyUpdate(
        state,
        { sessionUpdate: "user_message", messageId: localId, content },
        undefined
      )
    )
    try {
      const { messageId } = await connection.prompt(sessionId, content, meta)
      // Only an accepted turn replaces anything: the provider has dropped the
      // turns this one replaces, so the projection follows it here and the
      // rewound tail stops lingering beside the resent one. A refused prompt
      // leaves the transcript exactly as the provider still holds it.
      commit(
        renameMessage(rewound(state, rewoundFrom, localId), localId, messageId)
      )
      // The provider's positions moved under the cursor: the next page first
      // rebuilds the newest one, and a page still in flight is dropped.
      if (rewoundFrom !== undefined) {
        rewinds += 1
        cursorStale = true
        transcripts += 1
      }
      return messageId
    } catch (error) {
      dropLocal(localId)
      throw error
    }
  }

  /**
   * Reads the page before the cursor into a scratch projection and places its
   * messages first. Its turns are long over, so none of their state reaches
   * the live execution. One read at a time; a failure, of the page or of the
   * rebuild a stale cursor needs first, waits to be asked again.
   */
  const loadOlder = async () => {
    const session = bound
    if (
      !pagesEnabled ||
      session === undefined ||
      olderLoading ||
      replaying > 0 ||
      cursor?.nextCursor === undefined
    )
      return
    const load = (loads += 1)
    olderLoading = true
    olderFailed = false
    notify()
    try {
      if (cursorStale) {
        const generation = bindings
        if ((await replaySession(session, generation)) !== "replayed") {
          if (isBound(session, generation)) olderFailed = true
          return
        }
      }
      const from = cursor?.nextCursor
      if (bound !== session || cursorStale || from === undefined) return
      const transcript = transcripts
      try {
        const page = await connection.resumePage(session, from)
        if (transcript !== transcripts) return
        const older = page.updates.reduce(
          (scratch, { update, meta }) => applyUpdate(scratch, update, meta),
          initialProjectorState
        )
        cursor = page.history
        commit(prependMessages(state, older))
      } catch {
        if (transcript === transcripts) olderFailed = true
      }
    } finally {
      if (load === loads) {
        olderLoading = false
        notify()
      }
    }
  }

  /** Children still at work, or asking for an answer, that stop alone. */
  const runningChildren = () =>
    childSessions(state).filter(
      ({ status, cancellable }) =>
        cancellable && (status === "running" || status === "waiting")
    )

  /** A child's own controls: its requests are answered, and it stops, alone. */
  const childControls: ChildSessionControls = {
    respondToApproval: (childSessionId, approvalId, optionId, approved) => {
      const known = childSessions(state).some(
        ({ sessionId }) => sessionId === childSessionId
      )
      if (!approvals || !known)
        throw new Error(`Permission request "${approvalId}" is not pending`)
      return approvals.respond(childSessionId, approvalId, optionId, approved)
    },
    cancel: (childSessionId) => {
      const child = childSessions(state).find(
        ({ sessionId }) => sessionId === childSessionId
      )
      if (child?.cancellable && canStop()) connection.cancel(childSessionId)
    },
    runningCount: () => runningChildren().length,
    cancelRunning: () => {
      const running = runningChildren()
      for (const { sessionId } of running) childControls.cancel(sessionId)
      return running.length
    },
  }

  connection.initialized.then(
    ({ extensions }) => {
      pagesEnabled = extensions.historyPages
      notify()
    },
    // A failed handshake surfaces through the connection's status.
    (err: unknown) =>
      runtimeLog().warn({ err }, "acp.connection.initialized_failed")
  )

  return {
    getHistory: (): ThreadHistoryState | undefined =>
      pagesEnabled && cursor !== undefined
        ? {
            hasOlder: cursor.nextCursor !== undefined,
            truncated: cursor.truncated === true,
            loading: olderLoading,
            failed: olderFailed,
            loadOlder,
          }
        : undefined,
    setCallbacks: (next: ControllerCallbacks) => {
      callbacks = next
    },
    /**
     * Sends what the provider never kept to `take`, waiting messages taken
     * back to `place`, and a prompt this tab stopped before any reply to
     * `edit`, until the returned call.
     */
    handBackTo: (
      take: (message: AppendMessage) => void,
      place: (draft: QueueDraft) => void,
      edit: (messageId: string) => void
    ) => {
      handBack = take
      placeDraft = place
      reopen = edit
      return () => {
        if (handBack !== take) return
        handBack = undefined
        placeDraft = undefined
        reopen = undefined
      }
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    getVersion: () => version,
    getState: () => shown,
    childControls,
    isLoading: () => loading,
    /** Whether a draft's first message waits for the provider to take it. */
    isStarting: () => starting !== undefined,
    getRepository: () => {
      if (repositoryOf !== shown) {
        repository = toRepository(toThreadMessages(shown))
        repositoryOf = shown
      }
      return repository
    },
    /**
     * Binds the Session the thread list reports. A draft reports none, and its
     * own first turn has already bound the Session it created, so an absent one
     * never unbinds what is already subscribed.
     */
    bindSession: (next: string | undefined) => {
      if (next !== undefined) bind(next)
    },
    /** Unsubscribes from the Session, so a remount can resume it again. */
    unbindSession: () => unbind(),
    waiting,
    /** Whether a message sent now goes behind work the runtime already has. */
    isBehind: () => isBusy() || waiting.any(),
    /**
     * `handBack` returns a refused message to the composer. A message sent
     * `behind` a turn shows among the waiting, and in the conversation only
     * once the runtime inserts it.
     */
    send: async (
      message: AppendMessage,
      { handBack = false, behind = false } = {}
    ) => {
      if (!behind) sent = []
      const unsent = handBack ? message : undefined
      // A draft's first turn binds the Session it resolves. Refused, the turn
      // stored nothing, so the binding is undone and the draft stays a draft:
      // no Session, row, or URL names a Session the catalog never lists.
      const drafting = bound === undefined
      const settle = (accepted: boolean) => {
        if (!drafting || drafted) return
        // Another message sent before the Session was made still needs it.
        if (!accepted && waiting.sending()) return
        drafted = accepted
        if (!accepted) unbind()
        callbacks.settleDraftTurn?.(accepted)
      }
      const rewound = rewindFor(message.sourceId)
      const localId = nextLocalId()
      // A turn started elsewhere may own the Session unseen, so a message shown
      // as sent moves to the waiting once the runtime lists it there.
      const own = waiting.send(message, {
        behind,
        onListed: () => dropLocal(localId),
      })
      const deliver = async () => {
        const sessionId = await boundSession()
        const staged = await stage(sessionId, message)
        await own.leaves()
        const blocks = promptBlocks(message, staged)
        const meta = {
          ...rewound?.meta,
          ...(staged === undefined
            ? {}
            : { attachmentStageId: staged.stageId }),
          // Every send carries a fresh clientId, so the gateway can recognize
          // the same turn delivered twice.
          clientId: own.clientId,
        }
        if (!behind)
          return prompt(sessionId, blocks, meta, localId, rewound?.sourceId)
        const { messageId } = await connection.prompt(sessionId, blocks, meta)
        return messageId
      }
      const before = state
      if (drafting && !behind) {
        starting = { localId, content: promptBlocks(message, undefined) }
        stopAtStart = false
        showStarting()
      }
      /** The message now stands on its own, or is gone. */
      const started = () => {
        if (starting?.localId !== localId) return
        starting = undefined
        notify()
      }
      try {
        const id = await deliver().catch((error: unknown) => {
          // The Session made as the draft opened can be gone by its first
          // message. Nothing was stored in it, so the turn goes to another.
          if (
            !drafting ||
            !isSessionGone(error) ||
            !callbacks.replaceDraftSession?.()
          )
            throw error
          unbind()
          commit(before)
          showStarting()
          return deliver()
        })
        sent.push({ id, message })
        own.settle("inserted")
        settle(true)
        const stop = stopAtStart && starting?.localId === localId
        started()
        if (stop) cancelTurn()
      } catch (error) {
        // Taken back, or still held by the runtime: no send failed.
        const takenBack = own.taken() || isTakenBack(error)
        const held = takenBack || own.waits()
        if (starting?.localId === localId) dropLocal(localId)
        started()
        own.settle(takenBack ? "taken-back" : "refused")
        // A Session the provider could not create, or bytes it could not stage,
        // sent nothing either.
        settle(false)
        if (held) return
        // The running turn did not fail, so the refusal reads by the composer.
        if (behind && isBusy()) {
          returnUnsent(message)
          waiting.refuse(refusalText(error, callbacks.describeRunError))
          return
        }
        throw refuse(error, unsent)
      }
    },
    reload: async (parentId: string | null) => {
      // The turn's own text and resource links are resent as the gateway
      // reported them, so an attachments-only turn never sends the empty
      // prompt ACP forbids. Its uploads were consumed when it was first sent;
      // the gateway ignores the resent links on a rewind and re-attaches the
      // files from the row the rewind replaces.
      const blocks = parentId
        ? messageBlocks(shown, parentId).filter(
            (block) => block.type === "text" || block.type === "resource_link"
          )
        : []
      const rewound = rewindFor(parentId)
      if (!parentId)
        throw new Error("An ACP retry needs the user turn it replaces")
      // ACP forbids an empty prompt, so a turn replayed with nothing to resend
      // is refused where the operator sees it, not thrown past a click that
      // Assistant UI never awaits.
      if (blocks.length === 0) {
        refuse(
          Object.assign(new Error(NOTHING_TO_RESEND), {
            data: { code: "AOS_NOTHING_TO_RESEND" },
          })
        )
        return
      }
      sent = []
      const sessionId = await boundSession()
      // Assistant UI's Retry is fire-and-forget, so no caller can observe a
      // rejection here. The refusal reaches the operator on the turn the prompt
      // reported it on; rethrowing would only raise an unobserved rejection.
      const clientId = crypto.randomUUID()
      await prompt(
        sessionId,
        blocks,
        { ...rewound?.meta, clientId },
        nextLocalId(),
        rewound?.sourceId
      ).catch((error: unknown) => {
        refuse(error)
      })
    },
    cancel: () => {
      if (starting) stopAtStart = true
      else cancelTurn()
    },
    respondToApproval: (
      approvalId: string,
      optionId: string,
      approved: boolean
    ) => {
      if (!approvals || bound === undefined)
        throw new Error("The ACP Session has no pending permission")
      return approvals.respond(bound, approvalId, optionId, approved)
    },
    importMessages: (messages: readonly ThreadMessage[]) => {
      commit(
        retainMessages(
          state,
          messages.map((message) => message.id)
        )
      )
    },
  }
}

/**
 * Each projected revision of a turn, converted; `null` for a turn Assistant UI
 * refused even as the parts its role accepts.
 */
const threadMessages = new WeakMap<ThreadMessageLike, ThreadMessage | null>()

/** Turns already warned of, so a refused turn that keeps streaming warns once. */
const warnedTurns = new Set<string | undefined>()

/**
 * The linear repository of a projected transcript. Each turn converts once per
 * projected revision, so a live update re-renders only the turns it changed:
 * `fromArray` would hand Assistant UI a fresh copy of every turn instead. A
 * turn left out hands its place in the chain to the next turn kept.
 */
export function toRepository(
  messages: readonly ThreadMessageLike[]
): ExportedMessageRepository {
  let parentId: string | null = null
  return {
    messages: messages.flatMap((like) => {
      let message = threadMessages.get(like)
      if (message === undefined) {
        message = convertTurn(like)
        threadMessages.set(like, message)
      }
      if (!message) return []
      const item = { parentId, message }
      parentId = message.id
      return [item]
    }),
  }
}

/**
 * One turn as Assistant UI's message. Assistant UI refuses a turn carrying
 * what its role cannot, such as a user turn carrying a thought, and throws
 * here, in the runtime hook and outside every render boundary, so one turn's
 * malformed parts would otherwise blank the whole app. A refused turn warns
 * once and stays as the parts its role accepts, under its own id and role, so
 * the chain, Retry, and Edit still name it; only a turn refused even then is
 * left out (`null`).
 */
function convertTurn(like: ThreadMessageLike): ThreadMessage | null {
  const convert = (turn: ThreadMessageLike) =>
    ExportedMessageRepository.fromArray([turn]).messages[0]!.message
  try {
    return convert(like)
  } catch {
    if (!warnedTurns.has(like.id)) {
      warnedTurns.add(like.id)
      runtimeLog().warn(
        { messageId: like.id, role: like.role },
        "acp.message.unconvertible"
      )
    }
  }
  const { id, role, createdAt } = like
  try {
    return convert({ id, role, createdAt, content: acceptedParts(like) })
  } catch {
    return null
  }
}

const USER_PARTS = new Set(["text", "image", "audio", "file", "data"])

/**
 * The turn's content its role accepts, per Assistant UI's own converter
 * (`fromThreadMessageLike` in @assistant-ui/core's
 * runtime/utils/thread-message-like): a user turn's text, image, audio, file,
 * and data parts, an assistant turn's every part but audio, and a system
 * turn's first text part alone.
 */
function acceptedParts({ role, content }: ThreadMessageLike) {
  if (typeof content === "string") return content
  if (role === "user") return content.filter(({ type }) => USER_PARTS.has(type))
  if (role === "assistant")
    return content.filter(({ type }) => type !== "audio")
  return content.filter(({ type }) => type === "text").slice(0, 1)
}

export function useAcpRuntime(options: UseAcpRuntimeOptions): AssistantRuntime {
  // Opted out of React Compiler: the store below reads the controller's
  // mutable state, keyed on the `version` token it subscribes to. The compiler
  // would drop that unread token from the keys and serve a stale store.
  "use no memo"
  const {
    connection,
    approvals,
    interactions,
    sessionId,
    enableMessageQueue,
    isDisabled,
    childSessionControls = true,
  } = options
  // One controller per mounted thread: a local draft gains its Session while
  // this thread stays mounted, so keying the store on that Session would
  // discard the very turn that created it, mid-prompt. Only the Session the
  // thread opened with has history to wait for, so the controller is built
  // around that one and the later binding moves underneath it.
  const [openedWith] = useState(sessionId)
  const controller = useMemo(
    () =>
      createAcpController({
        connection,
        approvals,
        interactions,
        sessionId: openedWith,
      }),
    [approvals, connection, interactions, openedWith]
  )
  // Ordered before the binding so the first binding already holds the
  // caller's projection, and before the subscription so a replayed update
  // already reports.
  useEffect(() => {
    controller.setCallbacks({
      subscribeSession: options.subscribeSession,
      resolveSessionId: options.resolveSessionId,
      settleDraftTurn: options.settleDraftTurn,
      replaceDraftSession: options.replaceDraftSession,
      stageAttachments: options.stageAttachments,
      messageRewind: options.messageRewind,
      onStateChange: options.onStateChange,
      onComposerPrefill: options.onComposerPrefill,
      describeRunError: options.describeRunError,
    })
  })
  useEffect(() => {
    controller.bindSession(sessionId)
  }, [controller, sessionId])
  useEffect(() => () => controller.unbindSession(), [controller])

  const version = useSyncExternalStore(
    controller.subscribe,
    controller.getVersion
  )
  const adapters = options.adapters
  const store = useMemo<ExternalStoreAdapter<ThreadMessage>>(() => {
    void version
    const state = controller.getState()
    const history = controller.getHistory()
    const { waiting } = controller
    const { items, controls } = waiting.view()
    // Every message goes to the runtime at once, which decides when it runs.
    const enqueue = (message: AppendMessage) => {
      controller
        .send(message, { handBack: true, behind: controller.isBehind() })
        // The refusal is already shown, and the message handed back.
        .catch(() => undefined)
    }
    const extras: AcpRuntimeExtras & QueueControlsExtras & ChildSessionExtras =
      {
        execution: state.execution,
        todos: state.todos,
        ...(state.configOptions === undefined
          ? {}
          : { configOptions: state.configOptions }),
        ...(state.commands === undefined ? {} : { commands: state.commands }),
        ...(history === undefined ? {} : { history }),
        ...(enableMessageQueue && { queueControls: controls }),
        ...(childSessionControls
          ? { childSessions: controller.childControls }
          : {}),
      }
    // The thread reads older history and queue controls through their
    // provider-neutral channels, stamped on the same object.
    threadHistoryExtras.provide(extras)
    queueControlsExtras.provide(extras)
    childSessionExtras.provide(extras)
    return {
      messageRepository: controller.getRepository(),
      isRunning:
        state.execution.status === "running" || controller.isStarting(),
      isLoading: controller.isLoading(),
      isDisabled: isDisabled ?? false,
      extras: acpExtras.provide(extras),
      onNew: (message) => controller.send(message),
      // An edit resends only its text: a rewind that stages nothing of its own
      // keeps the turn's images, which the provider re-attaches itself. The edit
      // composer closes as it sends, so a refused edit goes back to the composer.
      onEdit: (message) => {
        return controller.send(
          { ...message, attachments: [] },
          { handBack: true }
        )
      },
      onReload: (parentId) => controller.reload(parentId),
      onCancel: async () => controller.cancel(),
      // A permission answers with one of its own options, never a bare verdict.
      onRespondToToolApproval: ({ approvalId, optionId, approved }) => {
        if (optionId === undefined)
          throw new Error("A permission answer must choose one of its options")
        return controller.respondToApproval(approvalId, optionId, approved)
      },
      // No `setMessages`: with it, Stop before any reply unsends the prompt
      // into the composer, but the provider has already saved it. Such a
      // prompt reopens as an edit of itself instead (`reopenStopped`).
      onImport: (messages) => controller.importMessages(messages),
      ...(adapters && { adapters }),
      ...(enableMessageQueue && {
        queue: {
          items,
          steerItems: [],
          enqueue,
          steer: enqueue,
          // The runtime alone orders what it holds, and none edits it in place.
          move: () => {},
          edit: () => {},
          remove: waiting.remove,
        },
      }),
    }
  }, [
    adapters,
    childSessionControls,
    controller,
    enableMessageQueue,
    isDisabled,
    version,
  ])

  const runtime = useExternalStoreRuntime(store)
  useEffect(
    () =>
      controller.handBackTo(
        (message) => restoreUnsent(runtime.thread, message),
        (draft) => returnToComposer(runtime.thread.composer, draft),
        (messageId) => reopenStopped(runtime.thread, messageId)
      ),
    [controller, runtime]
  )
  return runtime
}

/**
 * Puts a message the provider never kept back where it was written. An edit
 * reopens on the message it edits, so sending again edits it once more instead
 * of adding it as a new turn, unless the thread no longer shows that message
 * or another edit is open, which it would end.
 */
function restoreUnsent(thread: ThreadRuntime, message: AppendMessage) {
  const { sourceId } = message
  if (sourceId === null || !editable(thread, sourceId))
    return returnToComposer(thread.composer, draftOf([message]))
  const edit = thread.getMessageById(sourceId).composer
  edit.beginEdit()
  edit.setText(joinedText([message]))
}

/**
 * Reopens a prompt stopped before any reply as an edit of itself, the way
 * Claude Code hands such a prompt back: sent, the corrected prompt replaces
 * the one the provider kept, and a cancelled edit leaves that one as sent.
 */
function reopenStopped(thread: ThreadRuntime, messageId: string) {
  if (editable(thread, messageId))
    thread.getMessageById(messageId).composer.beginEdit()
}

/**
 * Whether an edit can open on the message: the thread shows it, and neither
 * an open edit, which it would end, nor a voice session stands in the way.
 */
function editable(thread: ThreadRuntime, messageId: string) {
  const { messages, voice } = thread.getState()
  const shown = messages.map(({ id }) => id)
  return (
    voice === undefined &&
    shown.includes(messageId) &&
    !shown.some((id) => thread.getMessageById(id).composer.getState().isEditing)
  )
}

/**
 * Puts words the provider does not keep back in the composer: the text ahead
 * of whatever was written since, and the attachments with it.
 */
function returnToComposer(composer: ThreadComposerRuntime, draft: QueueDraft) {
  const { text, attachments } = composer.getState()
  composer.setText([draft.text, text].filter(Boolean).join("\n\n"))
  const held = new Set(attachments.map(({ id }) => id))
  for (const { id, type, name, contentType, content } of draft.attachments)
    if (!held.has(id))
      composer
        .addAttachment({ id, type, name, contentType, content })
        .catch((err: unknown) =>
          runtimeLog().warn({ err }, "composer.attachment_return_failed")
        )
}
