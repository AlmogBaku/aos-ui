import {
  RequestError,
  type BackgroundWork,
  type RequestPermissionResponse,
  type SessionUpdate,
} from "@agentclientprotocol/sdk/experimental/v2/unstable"
import { AssistantRuntimeProvider } from "@assistant-ui/react"
import {
  act,
  cleanup,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it, vi } from "vitest"

import { ExportedMessageRepository } from "@assistant-ui/core"
import type { CompleteAttachment, ThreadMessageLike } from "@assistant-ui/core"

import {
  HGW_ATTACHMENT_URI_SCHEME,
  HGW_VERSION,
  HGW_JSONRPC_ERRORS,
  HGW_METHODS,
  HGW_PLAN_ID,
  type HgwHistoryCursor,
  type Built,
  type HgwInitializeMeta,
  type HgwWaitingPrompt,
} from "@harness-gw/sdk/protocol"
import {
  createAcpApprovals,
  createAcpInteractions,
  type AcpConnection,
  type AcpPendingRequest,
  type AcpHistoryPage,
  type AcpSessionListener,
  type AcpSessionReplayListener,
  type AcpSessionUpdateListener,
  type AcpSessionState,
} from "@harness-gw/sdk"

import { Thread } from "@/components/assistant-ui/elements/thread.aui"
import { draft } from "@/components/assistant-ui/elements/thread.aui.test-helpers"
import { queueControlsExtras } from "@/runtime-adapters/queue-controls"
import { childSessionExtras } from "@/runtime-adapters/child-sessions"
import { threadHistoryExtras } from "@/runtime-adapters/thread-history"
import { readAosToolArtifact } from "@/lib/tool-artifact"
import { useFakeClock } from "../../../../test/support/fake-clock"

import {
  acpExtras,
  toRepository,
  useAcpRuntime,
  type UseAcpRuntimeOptions,
} from "./use-acp-runtime"

const SESSION_ID = "session-1"
const TURN_META = { sequence: 0, turnId: "run-1" }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null

/** The handshake of a gateway that does, or does not, serve older pages. */
const initializeMeta = (historyPages: boolean): HgwInitializeMeta => ({
  version: HGW_VERSION,
  role: "operator",
  extensions: {
    steer: true,
    rewind: true,
    composerPrefill: true,
    agents: true,
    invalidation: true,
    activity: true,
    readState: true,
    focus: true,
    guestProjection: false,
    historyPages,
    waitingPrompts: true,
  },
})

function createFakeConnection(
  options: {
    /** What each from-start replay reports as `_meta.hgw.history`. */
    history?: HgwHistoryCursor
    historyPages?: boolean
  } = {}
) {
  const updates = new Map<string, Set<AcpSessionUpdateListener>>()
  const children = new Map<
    string,
    Set<NonNullable<AcpSessionListener["child"]>>
  >()
  const replays = new Map<string, Set<AcpSessionReplayListener>>()
  const notifications = new Map<string, Set<(params: unknown) => void>>()
  const pendingListeners = new Set<(pending: AcpPendingRequest) => void>()
  function listen<Listener>(
    keyed: Map<string, Set<Listener>>,
    sessionId: string,
    listener: Listener
  ) {
    const listeners = keyed.get(sessionId) ?? new Set()
    listeners.add(listener)
    keyed.set(sessionId, listeners)
    return () => listeners.delete(listener)
  }
  const unused = (): never => {
    throw new Error("The ACP runtime does not use this connection method")
  }
  let settle = () => {}
  const resumed = new Promise<void>((resolve) => {
    settle = resolve
  })
  /** What a from-start replay resends, while the resume is still in flight. */
  let replayedTurns: readonly SessionUpdate[] = []
  /** Each child's own transcript, which the replay resends after the parent's. */
  let replayedChildren: readonly (readonly [string, SessionUpdate])[] = []
  const fake = { history: options.history }
  const histories = new Map<string, HgwHistoryCursor>()
  /** A from-start replay: announced, recorded, then settled, as the connection does. */
  const replayFromStart = async (sessionId: string, reply: Promise<void>) => {
    const settles = [...(replays.get(sessionId) ?? [])].map((listener) =>
      listener()
    )
    // Like the connection, each update's own `_meta.hgw` is its meta.
    const metaOf = (update: SessionUpdate): Record<string, unknown> => {
      const hgw: unknown = isRecord(update._meta) ? update._meta.hgw : undefined
      return isRecord(hgw) ? hgw : TURN_META
    }
    const sent = fake.history
      ? [
          ...replayedTurns,
          { sessionUpdate: "replay_complete" } as SessionUpdate,
        ]
      : replayedTurns
    for (const update of sent)
      for (const listener of updates.get(sessionId) ?? [])
        listener(update, metaOf(update))
    for (const [childId, update] of replayedChildren)
      for (const listener of children.get(sessionId) ?? [])
        listener(childId, update, metaOf(update))
    let replayed = false
    try {
      await reply
      if (fake.history) histories.set(sessionId, { ...fake.history })
      replayed = true
    } finally {
      for (const settle of settles) settle?.(replayed)
    }
  }
  // As the connection does: a from-start replay announces itself, so whoever
  // projects the Session drops what the replay is about to resend.
  const replay = vi.fn((sessionId: string) =>
    replayFromStart(sessionId, resumed)
  )
  const pages: PromiseWithResolvers<AcpHistoryPage>[] = []
  const resumePage = vi.fn<AcpConnection["resumePage"]>(() => {
    const page = Promise.withResolvers<AcpHistoryPage>()
    pages.push(page)
    return page.promise
  })
  const prompt = vi.fn(async () => ({ messageId: "u1" }))
  const cancel = vi.fn()
  const withdrawWaiting = vi.fn<AcpConnection["withdrawWaiting"]>(async () => ({
    status: "withdrawn",
  }))
  const steerWaiting = vi.fn<AcpConnection["steerWaiting"]>(async () => {})

  const states = new Map<string, Set<(state: AcpSessionState) => void>>()
  let rejoined: PromiseWithResolvers<void> | undefined
  const stateOf = (): AcpSessionState => (rejoined ? "joining" : "joined")
  const tellState = () => {
    for (const listener of states.get(SESSION_ID) ?? []) listener(stateOf())
  }

  const connection: AcpConnection = {
    status: "ready",
    // Already connected: nothing here owns a transport to open.
    start: () => {},
    initialized: Promise.resolve(initializeMeta(options.historyPages ?? true)),
    capabilities: undefined,
    subscribeStatus: () => () => {},
    get outage() {
      return rejoined ? ("reconnecting" as const) : undefined
    },
    subscribeOutage: () => () => {},
    versionMismatch: undefined,
    login: unused,
    newSession: unused,
    forkSession: unused,
    listSessions: unused,
    subscribe: (sessionId, listener) => {
      const offs = [
        listener.update && listen(updates, sessionId, listener.update),
        listener.child && listen(children, sessionId, listener.child),
        listener.replay && listen(replays, sessionId, listener.replay),
        listener.state && listen(states, sessionId, listener.state),
      ]
      return () => {
        for (const off of offs) off?.()
      }
    },
    joined: () => rejoined?.promise ?? Promise.resolve(),
    replay,
    sessionState: stateOf,
    resumePage,
    history: (sessionId) => histories.get(sessionId),
    prompt,
    cancel,
    setConfigOption: unused,
    deleteSession: unused,
    closeSession: unused,
    updateSession: unused,
    steer: unused,
    withdrawWaiting,
    steerWaiting,
    focus: unused,
    listAgents: unused,
    updateAgent: unused,
    subscribeNotification: (method, listener) => {
      const listeners = notifications.get(method) ?? new Set()
      listeners.add(listener)
      notifications.set(method, listeners)
      return () => listeners.delete(listener)
    },
    subscribePendingRequests: (listener) => {
      pendingListeners.add(listener)
      return () => pendingListeners.delete(listener)
    },
    close: () => {},
    searchSessions: async () => ({ sessions: [] }),
  }

  return {
    connection,
    replay,
    resumePage,
    prompt,
    cancel,
    withdrawWaiting,
    steerWaiting,
    /** Stores the turns a later from-start replay resends, and its children's. */
    replayOnResume: (
      turns: readonly SessionUpdate[],
      childTurns: readonly (readonly [string, SessionUpdate])[] = []
    ) => {
      replayedTurns = turns
      replayedChildren = childTurns
    },
    /** The history the next from-start replay reports. */
    set history(history: HgwHistoryCursor | undefined) {
      fake.history = history
    },
    /** Answers the `index`th page read. */
    answerPage: (index: number, page: AcpHistoryPage) => {
      pages[index]?.resolve(page)
    },
    failPage: (index: number) => {
      pages[index]?.reject(new Error("page read failed"))
    },
    /** A resync the connection runs on its own: a from-start replay. */
    resync: (reply = Promise.resolve()) => replayFromStart(SESSION_ID, reply),
    /** The connection drops, and every Session with it. */
    disconnect: () => {
      rejoined = Promise.withResolvers()
      tellState()
    },
    reconnect: () => {
      const back = rejoined
      rejoined = undefined
      back?.resolve()
      tellState()
    },
    settleResume: () => {
      settle()
      return resumed
    },
    emit: (
      update: SessionUpdate,
      meta: Record<string, unknown> = TURN_META
    ) => {
      for (const listener of updates.get(SESSION_ID) ?? [])
        listener(update, meta)
    },
    /** An update a child Session of the opened one sent under its own id. */
    emitChild: (
      childSessionId: string,
      update: SessionUpdate,
      meta: Record<string, unknown> = TURN_META
    ) => {
      for (const listener of children.get(SESSION_ID) ?? [])
        listener(childSessionId, update, meta)
    },
    notify: (method: string, params: unknown) => {
      for (const listener of notifications.get(method) ?? []) listener(params)
    },
    /**
     * The gateway asks to run the call `toolCallId` names, in the opened
     * Session or in a child Session `sessionId` names.
     */
    requestPermission: (
      toolCallId: string,
      sessionId = SESSION_ID,
      expiresAt?: string
    ) => {
      const respond = vi.fn<(response: RequestPermissionResponse) => void>()
      const pending: AcpPendingRequest = {
        kind: "permission",
        sessionId,
        ...(sessionId === SESSION_ID ? {} : { parentSessionId: SESSION_ID }),
        request: {
          sessionId,
          title: "Run bash",
          subject: { type: "tool_call", toolCall: { toolCallId } },
          options: [
            { optionId: "once", name: "Allow once", kind: "allow_once" },
            { optionId: "deny", name: "Deny", kind: "reject_once" },
          ],
          _meta: { hgw: { requestId: "interrupt-1", expiresAt } },
        },
        respond,
        signal: new AbortController().signal,
      }
      for (const listener of pendingListeners) listener(pending)
      return respond
    },
    /** The gateway asks the opened Session a question, and may withdraw it. */
    askQuestion: () => {
      const withdrawal = new AbortController()
      const pending: AcpPendingRequest = {
        kind: "elicitation",
        sessionId: SESSION_ID,
        request: {
          mode: "form",
          sessionId: SESSION_ID,
          message: "The runtime needs an answer",
          requestedSchema: {
            type: "object",
            properties: { q0: { type: "string", enum: ["Yes", "No"] } },
          },
          _meta: {
            hgw: {
              requestId: "question-1",
              questions: [
                {
                  prompt: "Continue the migration?",
                  options: [{ label: "Yes" }, { label: "No" }],
                },
              ],
            },
          },
        },
        respond: vi.fn(),
        signal: withdrawal.signal,
      }
      for (const listener of pendingListeners) listener(pending)
      return { withdraw: () => withdrawal.abort() }
    },
  }
}

type Fake = ReturnType<typeof createFakeConnection>

const textUpdate = (
  sessionUpdate: "user_message" | "agent_message",
  messageId: string,
  text: string
): Built<SessionUpdate> => ({
  sessionUpdate,
  messageId,
  content: [{ type: "text", text }],
})

/** A streamed part, which a transcript the replay did not drop would double. */
const chunkUpdate = (
  messageId: string,
  text: string
): Built<SessionUpdate> => ({
  sessionUpdate: "agent_message_chunk",
  messageId,
  content: { type: "text", text },
})

const messageText = (part: { type: string }) =>
  part.type === "text" && "text" in part ? String(part.text) : ""

async function mount(
  fake: Fake,
  options?: Pick<
    UseAcpRuntimeOptions,
    | "approvals"
    | "interactions"
    | "subscribeSession"
    | "enableMessageQueue"
    | "onComposerPrefill"
    | "stageAttachments"
  >
) {
  const hook = renderHook(() =>
    useAcpRuntime({
      connection: fake.connection,
      sessionId: SESSION_ID,
      agentId: "agent-1",
      messageRewind: (sourceUserId) => ({
        rewindSourceId: `provider-${sourceUserId}`,
      }),
      ...options,
    })
  )
  await act(async () => {
    await fake.settleResume()
  })
  return hook
}

const visible = (runtime: ReturnType<typeof useAcpRuntime>) =>
  runtime.thread.getState().messages.map((message) => ({
    id: message.id,
    role: message.role,
    text: message.content.map(messageText).join(""),
  }))

/** An image the composer has finished attaching. */
const CHART: CompleteAttachment = {
  id: "att-1",
  type: "image",
  name: "chart.png",
  contentType: "image/png",
  status: { type: "complete" },
  content: [{ type: "image", image: "data:image/png;base64,AAA" }],
}

/** The Session reports a run under way. */
const running = (fake: Fake, meta = TURN_META) => {
  act(() => {
    fake.emit({ sessionUpdate: "state_update", state: "running" }, meta)
  })
}

/**
 * The Session reports its run ended normally, and the queue gets a tick. With
 * a `background` list it can be the gateway saying that idle again as the
 * Session's background work starts or ends.
 */
const ends = async (
  fake: Fake,
  meta = TURN_META,
  background?: BackgroundWork[]
) => {
  await act(async () => {
    fake.emit(
      {
        sessionUpdate: "state_update",
        state: "idle",
        stopReason: "end_turn",
        ...(background && { background }),
      },
      meta
    )
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

/** Sends each text as its own user turn. */
const queue = async (
  runtime: ReturnType<typeof useAcpRuntime>,
  ...texts: string[]
) => {
  await act(async () => {
    for (const text of texts)
      runtime.thread.append({
        role: "user",
        content: [{ type: "text", text }],
      })
  })
}

type Runtime = ReturnType<typeof useAcpRuntime>

/** What waits behind the running turn, as the thread shows it. */
const waitingOf = (runtime: Runtime) =>
  runtime.thread.composer.getState().queue.map(({ prompt, parts }) => ({
    text: prompt,
    files: parts.filter(({ type }) => type === "file").length,
  }))

const controlsOf = (runtime: Runtime) =>
  queueControlsExtras.tryGet(runtime.thread.getState().extras)!.queueControls!

const removeWaiting = (runtime: Runtime) =>
  runtime.thread.composer.removeQueueItem(
    runtime.thread.composer.getState().queue[0]!.id
  )

/** The gateway relays the runtime's whole list of waiting messages. */
const lists = (fake: Fake, ...waiting: HgwWaitingPrompt[]) => {
  act(() => {
    fake.notify(HGW_METHODS.notify.waiting, { sessionId: SESSION_ID, waiting })
  })
}

/** Holds each prompt open, as a runtime does until it inserts the message. */
const heldPrompts = (fake: Fake) => {
  const sends: (PromiseWithResolvers<{ messageId: string }> & {
    clientId: string
  })[] = []
  const hold: AcpConnection["prompt"] = (_session, _blocks, meta) => {
    const held = Promise.withResolvers<{ messageId: string }>()
    sends.push({ ...held, clientId: meta.clientId! })
    return held.promise
  }
  fake.prompt.mockImplementation(
    hold as typeof fake.connection.prompt &
      (() => Promise<{ messageId: string }>)
  )
  return sends
}

const stagesChart = async () => ({
  stageId: "stage-1",
  attachments: [{ id: "att-1", name: "chart.png", contentType: "image/png" }],
})

describe("toRepository", () => {
  // The projector gives a user turn no reasoning, so the turn is hand-built:
  // this is the backstop for one that still reaches Assistant UI.
  it("keeps a turn Assistant UI cannot convert as the parts its role accepts, warning once", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
    const transcript = (thought: string): ThreadMessageLike[] => [
      { id: "u1", role: "user", content: [{ type: "text", text: "Ship it" }] },
      {
        id: "u2",
        role: "user",
        content: [
          { type: "text", text: "And the docs" },
          { type: "image", image: "data:image/png;base64,AAA" },
          { type: "reasoning", text: thought },
        ],
      },
      {
        id: "a2",
        role: "assistant",
        content: [{ type: "text", text: "On it" }],
      },
    ]

    const { messages } = toRepository(transcript("Planning"))
    // In order, so the reply still answers the turn it followed.
    expect(
      messages.map(({ parentId, message }) => [parentId, message.id])
    ).toEqual([
      [null, "u1"],
      ["u1", "u2"],
      ["u2", "a2"],
    ])
    expect(messages[1]!.message.content.map(({ type }) => type)).toEqual([
      "text",
      "image",
    ])

    toRepository(transcript("Planning further"))
    expect(warn).toHaveBeenCalledOnce()
  })
})

describe("useAcpRuntime", () => {
  it("replays the Session on mount and projects its turns", async () => {
    const fake = createFakeConnection()
    const { result } = await mount(fake)
    expect(fake.replay).toHaveBeenCalledWith(SESSION_ID)
    act(() => {
      fake.emit(textUpdate("user_message", "u1", "Ship it"))
      fake.emit(textUpdate("agent_message", "a1", "On it"))
    })
    expect(visible(result.current)).toEqual([
      { id: "u1", role: "user", text: "Ship it" },
      { id: "a1", role: "assistant", text: "On it" },
    ])
  })

  it("tells its listeners once for a replay, however many updates it carries", async () => {
    const clock = useFakeClock()
    const fake = createFakeConnection()
    const onStateChange = vi.fn()
    const { result } = renderHook(() =>
      useAcpRuntime({
        connection: fake.connection,
        sessionId: SESSION_ID,
        agentId: "agent-1",
        onStateChange,
      })
    )
    // The replay's updates answer the resume, so they land while it is in
    // flight. A stored Session sends one per part, and the reader only ever sees
    // the transcript whole.
    await act(async () => {})
    act(() => {
      fake.emit(textUpdate("user_message", "u1", "Ship it"))
      fake.emit(chunkUpdate("a1", "Working"))
      fake.emit(chunkUpdate("a1", " on it"))
    })
    expect(onStateChange).not.toHaveBeenCalled()
    await act(async () => {
      await fake.settleResume()
    })
    expect(onStateChange).toHaveBeenCalledTimes(1)
    expect(visible(result.current)).toEqual([
      { id: "u1", role: "user", text: "Ship it" },
      { id: "a1", role: "assistant", text: "Working on it" },
    ])
    // Once the replay is over, a live update is told as it lands.
    await clock.advance(50)
    act(() => {
      fake.emit(chunkUpdate("a1", " now"))
    })
    expect(onStateChange).toHaveBeenCalledTimes(2)
    // Text right behind it is told together, a moment later.
    act(() => {
      fake.emit(chunkUpdate("a1", " and"))
      fake.emit(chunkUpdate("a1", " then"))
    })
    expect(onStateChange).toHaveBeenCalledTimes(2)
    await act(() => clock.advance(50))
    expect(onStateChange).toHaveBeenCalledTimes(3)
    expect(visible(result.current).at(-1)?.text).toBe(
      "Working on it now and then"
    )
    // Anything else is told at once, with the text that came before it.
    act(() => {
      fake.emit(chunkUpdate("a1", " done"))
      fake.emit(textUpdate("user_message", "u2", "Thanks"))
    })
    expect(visible(result.current).map(({ text }) => text)).toEqual([
      "Ship it",
      "Working on it now and then done",
      "Thanks",
    ])
  })

  it("keeps the transcript in view until a resync's replay settles, and after a refused or dropped one, gone if reported so", async () => {
    const clock = useFakeClock()
    const fake = createFakeConnection()
    const { result, rerender } = renderHook(
      ({ isDisabled }: { isDisabled: boolean }) =>
        useAcpRuntime({
          connection: fake.connection,
          sessionId: SESSION_ID,
          agentId: "agent-1",
          isDisabled,
        }),
      { initialProps: { isDisabled: false } }
    )
    await act(async () => {
      await fake.settleResume()
    })
    act(() => {
      fake.emit(textUpdate("user_message", "u1", "Ship it"))
      fake.emit(chunkUpdate("a1", "On it"))
    })
    await act(() => clock.advance(50))
    const prior = visible(result.current)

    await act(() =>
      fake.resync(Promise.reject(new Error("refused"))).catch(() => {})
    )
    expect(visible(result.current)).toEqual(prior)
    // The socket drops after the replay resent only its first turn.
    fake.replayOnResume([textUpdate("user_message", "u1", "Ship it")])
    await act(() =>
      fake.resync(Promise.reject(new Error("dropped"))).catch(() => {})
    )
    expect(visible(result.current)).toEqual(prior)

    fake.replayOnResume([
      textUpdate("user_message", "u1", "Ship it"),
      chunkUpdate("a1", "Shipped"),
    ])
    const reply = Promise.withResolvers<void>()
    let replayed = Promise.resolve()
    act(() => {
      replayed = fake.resync(reply.promise)
    })
    // A re-render mid-replay reads the transcript the reader was last told.
    rerender({ isDisabled: true })
    expect(visible(result.current)).toEqual(prior)

    await act(async () => {
      reply.resolve()
      await replayed
    })
    expect(visible(result.current)).toEqual([
      { id: "u1", role: "user", text: "Ship it" },
      { id: "a1", role: "assistant", text: "Shipped" },
    ])

    // The gateway reports the Session gone before a replay's drop: the restored
    // transcript still reads as gone.
    const shipped = visible(result.current)
    fake.replayOnResume([textUpdate("user_message", "u1", "Ship it")])
    const dropped = Promise.withResolvers<void>()
    let partway = Promise.resolve()
    act(() => {
      partway = fake.resync(dropped.promise).catch(() => {})
    })
    await act(async () => {
      fake.notify(HGW_METHODS.notify.error, {
        sessionId: SESSION_ID,
        code: "not_found",
        message: "not_found",
      })
      dropped.reject(new Error("dropped"))
      await partway
    })
    expect(visible(result.current)).toEqual(shipped)
    expect(result.current.thread.getState().messages.at(-1)?.status).toEqual({
      type: "incomplete",
      reason: "error",
      error: { code: "not_found" },
    })
  })

  it("converts only the streaming turn per chunk, however long the transcript", async () => {
    const clock = useFakeClock()
    const fake = createFakeConnection()
    const { result } = await mount(fake)
    act(() => {
      for (let turn = 0; turn < 200; turn++) {
        fake.emit(textUpdate("user_message", `u${turn}`, `Question ${turn}`))
        fake.emit(chunkUpdate(`a${turn}`, `Answer ${turn}`))
      }
    })
    await act(() => clock.advance(50))
    const before = result.current.thread.getState().messages
    const convert = vi.spyOn(ExportedMessageRepository, "fromArray")
    act(() => {
      fake.emit(chunkUpdate("a199", " and more"))
    })
    await act(() => clock.advance(50))
    const after = result.current.thread.getState().messages
    expect(convert.mock.calls.flatMap(([messages]) => messages)).toHaveLength(1)
    expect(
      after.slice(0, -1).every((message, at) => message === before[at])
    ).toBe(true)
    expect(after.at(-1)).not.toBe(before.at(-1))
    convert.mockRestore()
  })

  it("resumes the opened Session once, whatever its caller's callbacks do", async () => {
    const fake = createFakeConnection()
    // The workspace closes these over the `AssistantClient`, which a
    // thread-list switch replaces, so it hands over new ones mid-thread.
    const { rerender } = renderHook(
      ({ nonce }: { nonce: number }) =>
        useAcpRuntime({
          connection: fake.connection,
          sessionId: SESSION_ID,
          agentId: "agent-1",
          resolveSessionId: async () => `${SESSION_ID}-${nonce}`,
          stageAttachments: async () => ({
            stageId: `stage-${nonce}`,
            attachments: [],
          }),
        }),
      { initialProps: { nonce: 0 } }
    )
    await act(async () => {
      await fake.settleResume()
    })
    expect(fake.replay).toHaveBeenCalledTimes(1)

    await act(async () => {
      rerender({ nonce: 1 })
    })
    expect(fake.replay).toHaveBeenCalledTimes(1)
  })

  it("resumes again once the thread remounts, so a reopened Session replays", async () => {
    const fake = createFakeConnection()
    const first = await mount(fake)
    expect(fake.replay).toHaveBeenCalledTimes(1)

    first.unmount()
    await mount(fake)
    expect(fake.replay).toHaveBeenCalledTimes(2)
  })

  it("holds the caller's projection of the Session for as long as the thread binds it", async () => {
    const fake = createFakeConnection()
    const release = vi.fn()
    const subscribeSession = vi.fn(() => release)
    const { unmount } = await mount(fake, { subscribeSession })
    expect(subscribeSession).toHaveBeenCalledWith(SESSION_ID)
    expect(release).not.toHaveBeenCalled()

    unmount()
    expect(release).toHaveBeenCalledOnce()
  })

  it("stops waiting for a Session its provider has gone from", async () => {
    const fake = createFakeConnection()
    fake.replay.mockRejectedValue(RequestError.resourceNotFound())
    const { result } = renderHook(() =>
      useAcpRuntime({
        connection: fake.connection,
        sessionId: SESSION_ID,
        agentId: "agent-1",
      })
    )
    await act(async () => {})
    expect(result.current.thread.getState().isLoading).toBe(false)
    // The thread does not retry a refused resume: the connection's per-Session
    // owner retries unavailable; gone is terminal.
    expect(fake.replay).toHaveBeenCalledTimes(1)
  })

  it("ends the run of a Session the gateway reports gone", async () => {
    const fake = createFakeConnection()
    const { result } = await mount(fake)
    act(() => {
      fake.emit({ sessionUpdate: "state_update", state: "running" })
      fake.emit(chunkUpdate("a1", "Live"))
    })
    const gone = (sessionId: string) =>
      act(async () => {
        fake.notify(HGW_METHODS.notify.error, {
          sessionId,
          code: "not_found",
          message: "not_found",
        })
      })

    await gone("other-session")
    expect(result.current.thread.getState().isRunning).toBe(true)
    await gone(SESSION_ID)
    expect(result.current.thread.getState().isRunning).toBe(false)
    expect(result.current.thread.getState().messages[0]?.status).toEqual({
      type: "incomplete",
      reason: "error",
      error: { code: "not_found" },
    })
  })

  it("tracks the run state the Session reports", async () => {
    const fake = createFakeConnection()
    const { result } = await mount(fake)
    running(fake)
    expect(result.current.thread.getState().isRunning).toBe(true)
    await ends(fake)
    expect(result.current.thread.getState().isRunning).toBe(false)
  })

  it("prompts with the user's blocks and re-keys the optimistic turn", async () => {
    const fake = createFakeConnection()
    const { result } = await mount(fake)
    await queue(result.current, "Ship it")
    await waitFor(() => {
      expect(fake.prompt).toHaveBeenCalledWith(
        SESSION_ID,
        [{ type: "text", text: "Ship it" }],
        expect.objectContaining({})
      )
    })
    expect(visible(result.current)).toEqual([
      { id: "u1", role: "user", text: "Ship it" },
    ])
    act(() => {
      fake.emit(textUpdate("user_message", "u1", "Ship it"))
    })
    expect(visible(result.current)).toEqual([
      { id: "u1", role: "user", text: "Ship it" },
    ])
  })

  it("rewinds the source turn before a retry re-sends it", async () => {
    const fake = createFakeConnection()
    const { result } = await mount(fake)
    act(() => {
      fake.emit(textUpdate("user_message", "u1", "Ship it"))
      fake.emit(textUpdate("agent_message", "a1", "Wrong answer"))
    })
    await act(async () => {
      result.current.thread.startRun({ parentId: "u1" })
    })
    await waitFor(() => {
      expect(fake.prompt).toHaveBeenCalledWith(
        SESSION_ID,
        [{ type: "text", text: "Ship it" }],
        expect.objectContaining({ rewindSourceId: "provider-u1" })
      )
    })
    expect(visible(result.current)).toEqual([
      { id: "u1", role: "user", text: "Ship it" },
    ])
  })

  it("retries a turn of images alone with its links, never an empty prompt", async () => {
    const fake = createFakeConnection()
    const { result } = await mount(fake)
    const photo = {
      type: "resource_link" as const,
      uri: "hgw-attachment:stage-1/att-1",
      name: "photo.png",
      mimeType: "image/png",
    }
    act(() => {
      fake.emit({
        sessionUpdate: "user_message",
        messageId: "u1",
        content: [photo],
      })
      fake.emit(textUpdate("agent_message", "a1", "Stopped"))
    })
    await act(async () => {
      result.current.thread.startRun({ parentId: "u1" })
    })
    await waitFor(() => {
      expect(fake.prompt).toHaveBeenCalledWith(
        SESSION_ID,
        [photo],
        expect.objectContaining({ rewindSourceId: "provider-u1" })
      )
    })
    expect(fake.prompt).not.toHaveBeenCalledWith(
      SESSION_ID,
      [],
      expect.anything()
    )
  })

  it("refuses a retry of a turn replayed with nothing to resend, prompting nothing", async () => {
    const fake = createFakeConnection()
    const { result } = await mount(fake)
    act(() => {
      fake.emit({
        sessionUpdate: "user_message",
        messageId: "u1",
        content: [{ type: "image", data: "AAA", mimeType: "image/png" }],
      })
      fake.emit(textUpdate("agent_message", "a1", "Stopped"))
    })
    await act(async () => {
      result.current.thread.startRun({ parentId: "u1" })
    })
    await waitFor(() => {
      expect(
        result.current.thread.getState().messages[1]?.status
      ).toMatchObject({
        type: "incomplete",
        reason: "error",
        error: { message: expect.stringContaining("send again") },
      })
    })
    expect(fake.prompt).not.toHaveBeenCalled()
  })

  it("resends an edited turn as its text alone, so the provider keeps the turn's images", async () => {
    const fake = createFakeConnection()
    const stageAttachments = vi.fn(async () => ({
      stageId: "stage-1",
      attachments: [],
    }))
    const { result } = await mount(fake, { stageAttachments })
    act(() => {
      fake.emit(textUpdate("user_message", "u1", "Ship it"))
      fake.emit(textUpdate("agent_message", "a1", "Wrong answer"))
    })
    fake.prompt.mockResolvedValueOnce({ messageId: "u2" })
    await act(async () => {
      result.current.thread.append({
        role: "user",
        content: [{ type: "text", text: "Ship it now" }],
        attachments: [CHART],
        parentId: null,
        sourceId: "u1",
      })
    })
    await waitFor(() => {
      expect(fake.prompt).toHaveBeenCalledWith(
        SESSION_ID,
        [{ type: "text", text: "Ship it now" }],
        expect.objectContaining({ rewindSourceId: "provider-u1" })
      )
    })
    expect(stageAttachments).not.toHaveBeenCalled()
  })

  it.each([
    {
      meanwhile: "nothing else, onto the message it edits",
      opened: undefined,
      editing: ["u1"],
      composer: "Meanwhile",
    },
    {
      meanwhile: "another edit, to the composer ahead of the draft",
      opened: "u2",
      editing: ["u2"],
      composer: "Ship it now\n\nMeanwhile",
    },
  ])(
    "hands an edit the gateway refused back while the operator opened $meanwhile",
    async ({ opened, editing, composer }) => {
      const fake = createFakeConnection()
      const { result } = await mount(fake)
      const { thread } = result.current
      act(() => {
        fake.emit(textUpdate("user_message", "u1", "Ship it"))
        fake.emit(textUpdate("agent_message", "a1", "Wrong answer"))
        fake.emit(textUpdate("user_message", "u2", "And test it"))
        fake.emit(textUpdate("agent_message", "a2", "Tested"))
        thread.composer.setText("Meanwhile")
      })
      if (opened) act(() => thread.getMessageById(opened).composer.beginEdit())
      fake.prompt.mockRejectedValueOnce(
        Object.assign(new Error("unavailable"), {
          code: HGW_JSONRPC_ERRORS.temporarilyUnavailable,
        })
      )
      await act(async () => {
        thread.append({
          role: "user",
          content: [{ type: "text", text: "Ship it now" }],
          parentId: null,
          sourceId: "u1",
        })
      })
      await waitFor(() => {
        expect(thread.composer.getState().text).toBe(composer)
      })
      const open = ["u1", "u2"].filter(
        (id) => thread.getMessageById(id).composer.getState().isEditing
      )
      expect(open).toEqual(editing)
      if (!opened)
        expect(thread.getMessageById("u1").composer.getState().text).toBe(
          "Ship it now"
        )
      expect(visible(result.current).map(({ id }) => id)).toEqual([
        "u1",
        "a1",
        "u2",
        "a2",
      ])
    }
  )

  it.each([
    { stop: "here before any reply", here: true, reply: [], editing: true },
    {
      stop: "here once a reply streamed",
      here: true,
      reply: [textUpdate("agent_message", "a1", "On it")],
      editing: false,
    },
    {
      stop: "elsewhere before any reply",
      here: false,
      reply: [],
      editing: false,
    },
  ])(
    "keeps a prompt stopped $stop, the provider having saved it, editing it only when stopped here first",
    async ({ here, reply, editing }) => {
      const fake = createFakeConnection()
      const { result } = await mount(fake)
      const { thread } = result.current
      await queue(result.current, "Ship it")
      await waitFor(() => {
        expect(fake.prompt).toHaveBeenCalled()
      })
      act(() => {
        fake.emit(textUpdate("user_message", "u1", "Ship it"))
        fake.emit({ sessionUpdate: "state_update", state: "running" })
        for (const update of reply) fake.emit(update)
      })
      fake.replayOnResume([
        textUpdate("user_message", "u1", "Ship it"),
        ...reply,
      ])
      if (here)
        await act(async () => {
          thread.cancelRun()
        })
      await act(async () => {
        fake.emit({
          sessionUpdate: "state_update",
          state: "idle",
          stopReason: "cancelled",
        })
      })
      expect(visible(result.current).map(({ id }) => id)).toEqual([
        "u1",
        ...reply.map(() => "a1"),
      ])
      expect(thread.composer.getState().text).toBe("")
      const edit = thread.getMessageById("u1").composer.getState()
      expect(edit.isEditing).toBe(editing)
      if (editing) expect(edit.text).toBe("Ship it")
    }
  )

  it("returns a prompt stopped before the provider saved it as a new message, not as an edit", async () => {
    const fake = createFakeConnection()
    const { result } = await mount(fake)
    const { thread } = result.current
    await queue(result.current, "Ship it")
    await act(async () => {
      fake.emit(textUpdate("user_message", "u1", "Ship it"))
      fake.emit({ sessionUpdate: "state_update", state: "running" })
    })
    await act(async () => thread.cancelRun())
    await act(async () => {
      fake.emit({
        sessionUpdate: "state_update",
        state: "idle",
        stopReason: "cancelled",
      })
    })
    await waitFor(() => expect(thread.composer.getState().text).toBe("Ship it"))
    expect(visible(result.current)).toEqual([])
  })

  it("returns an edit of a message the provider does not hold as a new message", async () => {
    const fake = createFakeConnection()
    const { result } = await mount(fake)
    const { thread } = result.current
    act(() => {
      fake.emit(textUpdate("user_message", "u1", "Ship it"))
      fake.emit(textUpdate("agent_message", "a1", "Done"))
    })
    fake.prompt.mockRejectedValueOnce(
      Object.assign(new Error("conflict"), {
        data: { code: "HGW_REWIND_CONFLICT" },
      })
    )
    await act(async () => {
      thread.append({
        role: "user",
        content: [{ type: "text", text: "Ship it now" }],
        parentId: null,
        sourceId: "u1",
      })
    })
    await waitFor(() =>
      expect(thread.composer.getState().text).toBe("Ship it now")
    )
    expect(thread.getMessageById("u1").composer.getState().isEditing).toBe(
      false
    )
  })

  describe("a run that fails before the provider stores its reply", () => {
    const HISTORY = [
      textUpdate("user_message", "u1", "Ship it"),
      textUpdate("agent_message", "a1", "On it"),
    ]
    const FAILURE = { code: "HGW_PROVIDER_RUN_FAILED", message: "Broke" }
    /** A thread holding the history the provider saved, and replays again. */
    async function mountWithHistory() {
      const fake = createFakeConnection()
      const hook = await mount(fake)
      act(() => {
        for (const update of HISTORY) fake.emit(update)
      })
      fake.replayOnResume(HISTORY)
      fake.prompt.mockResolvedValueOnce({ messageId: "u2" })
      return { fake, result: hook.result }
    }

    const fail = async (fake: Fake) => {
      await act(async () => {
        fake.emit({ sessionUpdate: "state_update", state: "running" })
        fake.emit(
          {
            sessionUpdate: "state_update",
            state: "idle",
            stopReason: "error",
          },
          { ...TURN_META, ...FAILURE }
        )
      })
    }

    const statusOf = (
      runtime: ReturnType<typeof useAcpRuntime>,
      index: number
    ) => runtime.thread.getState().messages[index]?.status

    const AGAIN = { id: "u2", role: "user", text: "Again" }

    it.each([
      {
        provider: "never kept it, into an empty composer",
        replayed: HISTORY,
        written: "",
        composer: "Again",
        error: { ...FAILURE, returned: true },
        thread: [],
      },
      {
        provider: "never kept it, ahead of what was written since",
        replayed: HISTORY,
        written: "Meanwhile",
        composer: "Again\n\nMeanwhile",
        error: { ...FAILURE, returned: true },
        thread: [],
      },
      {
        provider: "kept it, leaving the composer alone",
        replayed: [...HISTORY, textUpdate("user_message", "u2", "Again")],
        written: "",
        composer: "",
        error: FAILURE,
        thread: [AGAIN],
      },
    ])(
      "reloads the Session, keeps the failure in view, and hands the message back when the provider $provider",
      async ({ replayed, written, composer, error, thread }) => {
        const { fake, result } = await mountWithHistory()
        await queue(result.current, "Again")
        await waitFor(() => {
          expect(fake.prompt).toHaveBeenCalled()
        })
        fake.replayOnResume(replayed)
        act(() => {
          result.current.thread.composer.setText(written)
        })
        await fail(fake)
        await waitFor(() => {
          expect(fake.replay).toHaveBeenCalledTimes(2)
        })
        await waitFor(() => {
          expect(statusOf(result.current, 1)).toEqual({
            type: "incomplete",
            reason: "error",
            error,
          })
        })
        // The reloaded thread holds only what the provider kept.
        expect(visible(result.current)).toEqual([
          { id: "u1", role: "user", text: "Ship it" },
          { id: "a1", role: "assistant", text: "On it" },
          ...thread,
        ])
        expect(result.current.thread.composer.getState().text).toBe(composer)
      }
    )

    it.each([
      {
        provider: "kept the edited turn, onto that turn",
        replayed: HISTORY,
        thread: ["u1", "a1"],
        edit: { isEditing: true, text: "Ship it now" },
        composer: "",
      },
      {
        provider: "dropped the edited turn too, into the composer",
        replayed: [textUpdate("agent_message", "a0", "Hello")],
        thread: ["a0"],
        edit: undefined,
        composer: "Ship it now",
      },
    ])(
      "reloads what the provider kept after a failed edit, and hands the edit back when it $provider",
      async ({ replayed, thread, edit, composer }) => {
        const { fake, result } = await mountWithHistory()
        await act(async () => {
          result.current.thread.append({
            role: "user",
            content: [{ type: "text", text: "Ship it now" }],
            parentId: null,
            sourceId: "u1",
          })
        })
        await waitFor(() => {
          expect(fake.prompt).toHaveBeenCalledWith(
            SESSION_ID,
            [{ type: "text", text: "Ship it now" }],
            expect.objectContaining({ rewindSourceId: "provider-u1" })
          )
        })
        fake.replayOnResume(replayed)
        await fail(fake)
        // The failure names the message as returned once it is handed back.
        await waitFor(() => {
          expect(statusOf(result.current, thread.length - 1)).toEqual({
            type: "incomplete",
            reason: "error",
            error: { ...FAILURE, returned: true },
          })
        })
        expect(visible(result.current).map(({ id }) => id)).toEqual(thread)
        expect(result.current.thread.composer.getState().text).toBe(composer)
        if (edit)
          expect(
            result.current.thread.getMessageById("u1").composer.getState()
          ).toMatchObject(edit)
      }
    )

    it("does not reload for a failure the replay itself restates", async () => {
      const fake = createFakeConnection()
      fake.replayOnResume([
        HISTORY[0],
        { sessionUpdate: "state_update", state: "running" },
        {
          sessionUpdate: "state_update",
          state: "idle",
          stopReason: "error",
          _meta: { hgw: { ...TURN_META, ...FAILURE } },
        },
      ])
      await mount(fake)
      await act(async () => {})
      expect(fake.replay).toHaveBeenCalledTimes(1)
    })

    it("does not reload an unknown state restated after the replay", async () => {
      const { fake } = await mountWithHistory()
      await act(async () => {
        fake.emit(
          { sessionUpdate: "state_update", state: "unknown" },
          TURN_META
        )
      })
      await act(async () => {})
      expect(fake.replay).toHaveBeenCalledTimes(1)
    })

    /** The runtime died mid-reply and the gateway reset the turn. */
    const RESET = { code: "HGW_RESET_REQUIRED" }
    /** A long outage: the turn is reported interrupted before any reset. */
    const INTERRUPTED = { code: "HGW_CONNECTION_INTERRUPTED" }

    it.each([
      { reported: "a reset", reports: [RESET] },
      {
        reported: "an interruption, then a reset",
        reports: [INTERRUPTED, RESET],
      },
    ])(
      "reloads a Session its runtime reset mid-reply, once, dropping the reply it never stored, after $reported",
      async ({ reports }) => {
        const { fake, result } = await mountWithHistory()
        // The provider kept the prompt and none of the reply; its replay ends
        // the turn with the same reset, which reloads nothing again.
        fake.replayOnResume([
          ...HISTORY,
          textUpdate("user_message", "u2", "Again"),
          { sessionUpdate: "state_update", state: "running" },
          {
            sessionUpdate: "state_update",
            state: "unknown",
            _meta: { hgw: { ...TURN_META, ...RESET } },
          },
        ])
        await act(async () => {
          fake.emit(textUpdate("user_message", "u2", "Again"))
          fake.emit({ sessionUpdate: "state_update", state: "running" })
          fake.emit(chunkUpdate("a2", "Half"))
          for (const report of reports)
            fake.emit(
              { sessionUpdate: "state_update", state: "unknown" },
              { ...TURN_META, ...report }
            )
        })
        await waitFor(() => {
          expect(statusOf(result.current, 1)).toEqual({
            type: "incomplete",
            reason: "error",
            error: RESET,
          })
        })
        expect(visible(result.current)).toEqual([
          { id: "u1", role: "user", text: "Ship it" },
          { id: "a1", role: "assistant", text: "On it" },
          AGAIN,
        ])
        expect(fake.replay).toHaveBeenCalledTimes(2)
        // The gateway restating the reset reloads nothing more.
        await act(async () => {
          fake.emit(
            { sessionUpdate: "state_update", state: "unknown" },
            { ...TURN_META, sequence: 1, ...RESET }
          )
        })
        expect(fake.replay).toHaveBeenCalledTimes(2)
      }
    )

    it.each([
      {
        failure: "a failed run",
        state: {
          sessionUpdate: "state_update",
          state: "idle",
          stopReason: "error",
        },
        code: FAILURE,
      },
      {
        failure: "an unobserved run that is not a reset",
        state: { sessionUpdate: "state_update", state: "unknown" },
        code: { code: "HGW_CONNECTION_INTERRUPTED" },
      },
    ] as const)(
      "does not reload $failure whose reply already shows",
      async ({ state, code }) => {
        const { fake, result } = await mountWithHistory()
        await act(async () => {
          fake.emit(textUpdate("user_message", "u2", "Again"))
          fake.emit({ sessionUpdate: "state_update", state: "running" })
          fake.emit(chunkUpdate("a2", "Half"))
          fake.emit(state, { ...TURN_META, ...code })
        })
        expect(fake.replay).toHaveBeenCalledTimes(1)
        expect(visible(result.current).at(-1)).toEqual({
          id: "a2",
          role: "assistant",
          text: "Half",
        })
        expect(statusOf(result.current, 3)).toEqual({
          type: "incomplete",
          reason: "error",
          error: code,
        })
      }
    )
  })

  it("creates the Session a draft's first turn needs, then prompts it", async () => {
    const fake = createFakeConnection()
    const subscribeSession = vi.fn(() => () => undefined)
    const resolveSessionId = vi.fn(async () => SESSION_ID)
    const { result } = renderHook(() =>
      useAcpRuntime({
        connection: fake.connection,
        sessionId: undefined,
        agentId: "agent-1",
        subscribeSession,
        resolveSessionId,
      })
    )
    expect(subscribeSession).not.toHaveBeenCalled()
    await queue(result.current, "Ship it")
    await waitFor(() => {
      expect(fake.prompt).toHaveBeenCalledWith(
        SESSION_ID,
        [{ type: "text", text: "Ship it" }],
        expect.objectContaining({})
      )
    })
    expect(resolveSessionId).toHaveBeenCalledTimes(1)
    // Binding the resolved Session is what holds, subscribes to, and replays it.
    expect(subscribeSession).toHaveBeenCalledWith(SESSION_ID)
    await act(async () => {
      await fake.settleResume()
    })
    act(() => {
      fake.emit(textUpdate("agent_message", "a1", "Shipping it"))
    })
    expect(visible(result.current)).toEqual([
      { id: "u1", role: "user", text: "Ship it" },
      { id: "a1", role: "assistant", text: "Shipping it" },
    ])
  })

  it.each([
    { outcome: "made", kept: true },
    { outcome: "refused", kept: false },
  ])(
    "shows a draft's first message while its Session is $outcome",
    async ({ kept }) => {
      const fake = createFakeConnection()
      const session = Promise.withResolvers<string>()
      const { result } = renderHook(() =>
        useAcpRuntime({
          connection: fake.connection,
          sessionId: undefined,
          agentId: "agent-1",
          resolveSessionId: () => session.promise,
        })
      )
      const running = () => result.current.thread.getState().isRunning
      const shown = () =>
        visible(result.current).filter(({ role }) => role === "user")

      await queue(result.current, "Ship it")
      expect(shown()).toMatchObject([{ text: "Ship it" }])
      expect(running()).toBe(true)

      await act(async () => {
        if (kept) session.resolve(SESSION_ID)
        else session.reject(new Error("no Session"))
      })
      if (kept)
        await act(async () => {
          await fake.settleResume()
        })
      await waitFor(() => expect(shown()).toHaveLength(kept ? 1 : 0))
      if (!kept) expect(running()).toBe(false)
    }
  )

  it.each([
    {
      case: "sends it to the draft's replacement",
      replaced: true,
      prompted: ["lost", "fresh"],
      settled: true,
    },
    {
      case: "refuses it when the draft offers none to send it to",
      replaced: false,
      prompted: ["lost"],
      settled: false,
    },
  ])(
    "a draft's first turn whose Session is gone: $case",
    async ({ replaced, prompted, settled }) => {
      const fake = createFakeConnection()
      fake.prompt.mockRejectedValueOnce(RequestError.resourceNotFound())
      let session = "lost"
      const settleDraftTurn = vi.fn()
      const { result } = renderHook(() =>
        useAcpRuntime({
          connection: fake.connection,
          sessionId: undefined,
          agentId: "agent-1",
          resolveSessionId: async () => session,
          settleDraftTurn,
          replaceDraftSession: () => {
            session = "fresh"
            return replaced
          },
        })
      )
      await queue(result.current, "Ship it")
      await waitFor(() => expect(settleDraftTurn).toHaveBeenCalled())
      await act(async () => {
        await fake.settleResume()
      })

      const calls: unknown[][] = fake.prompt.mock.calls
      expect(calls.map(([sessionId]) => sessionId)).toEqual(prompted)
      expect(settleDraftTurn.mock.calls).toEqual([[settled]])
      if (replaced)
        expect(visible(result.current)).toEqual([
          { id: "u1", role: "user", text: "Ship it" },
        ])
    }
  )

  it("stages a turn's attachments and links the batch it staged", async () => {
    const fake = createFakeConnection()
    const stageAttachments = vi.fn(async () => ({
      stageId: "stage-1",
      attachments: [
        { id: "att-1", name: "chart.png", contentType: "image/png" },
      ],
    }))
    const { result } = await mount(fake, { stageAttachments })
    await act(async () => {
      result.current.thread.append({
        role: "user",
        content: [{ type: "text", text: "Read this" }],
        attachments: [CHART],
      })
    })
    await waitFor(() => {
      expect(fake.prompt).toHaveBeenCalledWith(
        SESSION_ID,
        [
          { type: "text", text: "Read this" },
          {
            type: "resource_link",
            uri: `${HGW_ATTACHMENT_URI_SCHEME}stage-1/att-1`,
            name: "chart.png",
            mimeType: "image/png",
          },
        ],
        expect.objectContaining({ attachmentStageId: "stage-1" })
      )
    })
    expect(stageAttachments).toHaveBeenCalledWith(SESSION_ID, [CHART])
  })

  it("reports a composer prefill for the bound Session only", async () => {
    const fake = createFakeConnection()
    const onComposerPrefill = vi.fn()
    await mount(fake, { onComposerPrefill })
    act(() => {
      fake.notify(HGW_METHODS.notify.composerPrefill, {
        sessionId: "other-session",
        turnId: "run-1",
        text: "Elsewhere",
      })
    })
    expect(onComposerPrefill).not.toHaveBeenCalled()
    act(() => {
      fake.notify(HGW_METHODS.notify.composerPrefill, {
        sessionId: SESSION_ID,
        turnId: "run-1",
        text: "Next question?",
      })
    })
    expect(onComposerPrefill).toHaveBeenCalledWith("Next question?")
  })

  describe("a message sent during a turn", () => {
    it("goes out at once with its attachments, and joins the conversation only once inserted", async () => {
      const fake = createFakeConnection()
      const sends = heldPrompts(fake)
      const { result } = await mount(fake, {
        enableMessageQueue: true,
        stageAttachments: stagesChart,
      })
      running(fake)
      await act(async () => {
        result.current.thread.append({
          role: "user",
          content: [{ type: "text", text: "And the metrics" }],
          attachments: [CHART],
        })
      })
      expect(fake.prompt).toHaveBeenCalledExactlyOnceWith(
        SESSION_ID,
        [
          { type: "text", text: "And the metrics" },
          {
            type: "resource_link",
            uri: `${HGW_ATTACHMENT_URI_SCHEME}stage-1/att-1`,
            name: "chart.png",
            mimeType: "image/png",
          },
        ],
        expect.objectContaining({ attachmentStageId: "stage-1" })
      )
      const waits = [{ text: "And the metrics", files: 1 }]
      expect(waitingOf(result.current)).toEqual(waits)
      // The runtime lists it, under an id of its own: still the one row.
      lists(fake, {
        id: "native-1",
        text: "And…",
        clientId: sends[0]!.clientId,
      })
      expect(waitingOf(result.current)).toEqual(waits)
      const users = () =>
        visible(result.current).filter(({ role }) => role === "user")
      expect(users()).toEqual([])

      await act(async () => {
        lists(fake)
        fake.emit(textUpdate("user_message", "u9", "And the metrics"))
        sends[0]!.resolve({ messageId: "u9" })
      })
      expect(waitingOf(result.current)).toEqual([])
      expect(users()).toEqual([
        { id: "u9", role: "user", text: "And the metrics" },
      ])
      expect(result.current.thread.composer.getState().text).toBe("")
    })

    it("shows what every device sent, with what the runtime allows for each", async () => {
      const fake = createFakeConnection()
      const { result } = await mount(fake, { enableMessageQueue: true })
      running(fake)
      lists(
        fake,
        { id: "p1", text: "From the phone", withdrawable: true },
        { id: "p2", text: "From Telegram", steerable: true }
      )
      expect(waitingOf(result.current)).toEqual([
        { text: "From the phone", files: 0 },
        { text: "From Telegram", files: 0 },
      ])
      const { removable, steerable } = controlsOf(result.current)
      expect([[...removable], [...steerable]]).toEqual([["p1"], ["p2"]])

      act(() => {
        fake.notify(HGW_METHODS.notify.waiting, {
          sessionId: "other-session",
          waiting: [],
        })
      })
      expect(waitingOf(result.current)).toHaveLength(2)
    })

    it("moves one shown as sent to the waiting once the runtime lists it", async () => {
      const fake = createFakeConnection()
      const sends = heldPrompts(fake)
      const { result } = await mount(fake, { enableMessageQueue: true })
      await queue(result.current, "Started elsewhere")
      expect(visible(result.current)).toHaveLength(1)
      expect(waitingOf(result.current)).toEqual([])
      lists(fake, { id: "p1", text: "Started…", clientId: sends[0]!.clientId })
      expect(visible(result.current)).toEqual([])
      expect(waitingOf(result.current)).toEqual([
        { text: "Started elsewhere", files: 0 },
      ])
    })

    it("returns the messages a Stop took back to the composer, in the list's order, and none the runtime ran or keeps", async () => {
      const fake = createFakeConnection()
      const sends = heldPrompts(fake)
      fake.withdrawWaiting.mockImplementation(async (_, promptId) => ({
        status: promptId === "p3" ? "inserted" : "withdrawn",
      }))
      const { result } = await mount(fake, {
        enableMessageQueue: true,
        stageAttachments: stagesChart,
      })
      running(fake)
      await act(async () => {
        result.current.thread.append({
          role: "user",
          content: [{ type: "text", text: "Mine" }],
          attachments: [CHART],
        })
      })
      await queue(result.current, "Runs with the next one")
      const kept = {
        id: "p4",
        text: "Runs…",
        clientId: sends[1]!.clientId,
      }
      const own = { withdrawable: true } as const
      lists(
        fake,
        { id: "p1", text: "From the phone", ...own },
        { id: "p2", text: "Mine", clientId: sends[0]!.clientId, ...own },
        { id: "p3", text: "Inserted as I stopped", ...own },
        kept
      )
      await act(async () => result.current.thread.cancelRun())
      expect(fake.cancel).toHaveBeenCalledWith(SESSION_ID)
      await act(async () => {
        sends[0]!.reject(RequestError.requestCancelled())
        lists(fake, kept)
      })
      expect(result.current.thread.composer.getState()).toMatchObject({
        text: "From the phone\n\nMine",
        attachments: [CHART],
      })
      expect(waitingOf(result.current)).toEqual([
        { text: "Runs with the next one", files: 0 },
      ])
    })

    it("returns one a Stop dropped before the runtime listed it, though it showed as sent", async () => {
      const fake = createFakeConnection()
      const sends = heldPrompts(fake)
      const { result } = await mount(fake, { enableMessageQueue: true })
      await queue(result.current, "Just sent")
      running(fake)
      await act(async () => result.current.thread.cancelRun())
      await act(async () => {
        sends[0]!.reject(RequestError.requestCancelled())
      })
      expect(result.current.thread.composer.getState().text).toBe("Just sent")
    })

    it.each([
      ["removed", "", (runtime: Runtime) => removeWaiting(runtime)],
      [
        "stopped",
        "Read this",
        (runtime: Runtime) => runtime.thread.cancelRun(),
      ],
    ])(
      "never sends one %s while its attachments upload, whether or not they arrive",
      async (_, returned, takeBack) => {
        for (const arrives of [true, false]) {
          const fake = createFakeConnection()
          const upload = Promise.withResolvers<{
            stageId: string
            attachments: []
          }>()
          const { result } = await mount(fake, {
            enableMessageQueue: true,
            stageAttachments: () => upload.promise,
          })
          running(fake)
          await act(async () => {
            result.current.thread.append({
              role: "user",
              content: [{ type: "text", text: "Read this" }],
              attachments: [CHART],
            })
          })
          await act(async () => takeBack(result.current))
          expect(waitingOf(result.current)).toEqual([])
          await act(async () => {
            if (arrives) upload.resolve({ stageId: "stage-1", attachments: [] })
            else upload.reject(new Error("upload failed"))
          })
          expect(fake.prompt).not.toHaveBeenCalled()
          expect(result.current.thread.composer.getState().text).toBe(returned)
          expect(controlsOf(result.current).refusal).toBeUndefined()
        }
      }
    )

    it("refuses a Stop while offline, saying so until the connection is back, and never sends it later", async () => {
      const fake = createFakeConnection()
      const { result } = await mount(fake, { enableMessageQueue: true })
      running(fake)
      act(() => fake.disconnect())
      await act(async () => result.current.thread.cancelRun())
      expect(controlsOf(result.current).refusal?.text).toContain(
        "nothing was stopped"
      )
      await act(async () => fake.reconnect())
      expect(controlsOf(result.current).refusal).toBeUndefined()
      expect(fake.cancel).not.toHaveBeenCalled()
      await act(async () => result.current.thread.cancelRun())
      expect(fake.cancel).toHaveBeenCalledExactlyOnceWith(SESSION_ID)
    })

    it("marks one sent while offline, and sends it once the connection is back", async () => {
      const fake = createFakeConnection()
      const { result } = await mount(fake, { enableMessageQueue: true })
      running(fake)
      act(() => fake.disconnect())
      await queue(result.current, "Is anyone there?")
      const { offline, removable } = controlsOf(result.current)
      expect([offline?.size, removable.size]).toEqual([1, 1])
      expect(fake.prompt).not.toHaveBeenCalled()
      heldPrompts(fake)
      await act(async () => fake.reconnect())
      expect(controlsOf(result.current).offline?.size).toBe(0)
      expect(fake.prompt).toHaveBeenCalledOnce()
    })

    it("never sends one removed while offline", async () => {
      const fake = createFakeConnection()
      const { result } = await mount(fake, { enableMessageQueue: true })
      running(fake)
      act(() => fake.disconnect())
      await queue(result.current, "Never mind")
      await act(async () => removeWaiting(result.current))
      expect(waitingOf(result.current)).toEqual([])
      await act(async () => fake.reconnect())
      expect(fake.prompt).not.toHaveBeenCalled()
      expect(result.current.thread.composer.getState().text).toBe("")
    })

    it("sends each after the one before it, whose attachments still upload", async () => {
      const fake = createFakeConnection()
      const upload = Promise.withResolvers<{
        stageId: string
        attachments: []
      }>()
      const { result } = await mount(fake, {
        enableMessageQueue: true,
        stageAttachments: () => upload.promise,
      })
      running(fake)
      await act(async () => {
        result.current.thread.append({
          role: "user",
          content: [{ type: "text", text: "The chart" }],
          attachments: [CHART],
        })
      })
      await queue(result.current, "What does it show?")
      expect(fake.prompt).not.toHaveBeenCalled()
      await act(async () => {
        upload.resolve({ stageId: "stage-1", attachments: [] })
      })
      const calls: unknown[][] = fake.prompt.mock.calls
      expect(calls.map(([, blocks]) => blocks)).toEqual([
        [{ type: "text", text: "The chart" }],
        [{ type: "text", text: "What does it show?" }],
      ])
    })

    it("returns every message of a turn that failed with none of them stored", async () => {
      const fake = createFakeConnection()
      const { result } = await mount(fake, { enableMessageQueue: true })
      running(fake)
      const sends = heldPrompts(fake)
      await queue(result.current, "First", "Second")
      act(() => fake.emit(textUpdate("agent_message", "a1", "Done")))
      await ends(fake)
      await act(async () => {
        fake.emit(textUpdate("user_message", "u1", "First"))
        fake.emit(textUpdate("user_message", "u2", "Second"))
        sends[0]!.resolve({ messageId: "u1" })
        sends[1]!.resolve({ messageId: "u2" })
      })
      const joined = { sequence: 0, turnId: "run-2" }
      running(fake, joined)
      await act(async () => {
        fake.emit(
          { sessionUpdate: "state_update", state: "idle", stopReason: "error" },
          joined
        )
      })
      await waitFor(() =>
        expect(result.current.thread.composer.getState().text).toBe(
          "First\n\nSecond"
        )
      )
    })

    it("keeps following a new Session when a message behind its first is taken back", async () => {
      const fake = createFakeConnection()
      const sends = heldPrompts(fake)
      const settleDraftTurn = vi.fn()
      const { result } = renderHook(() =>
        useAcpRuntime({
          connection: fake.connection,
          sessionId: undefined,
          agentId: "agent-1",
          resolveSessionId: async () => SESSION_ID,
          settleDraftTurn,
        })
      )
      await queue(result.current, "First", "Second")
      await act(async () => {
        await fake.settleResume()
        sends[1]!.reject(RequestError.requestCancelled())
      })
      await act(async () => {
        sends[0]!.resolve({ messageId: "u1" })
        fake.emit(textUpdate("agent_message", "a1", "On it"))
      })
      expect(visible(result.current)).toContainEqual({
        id: "a1",
        role: "assistant",
        text: "On it",
      })
      expect(settleDraftTurn.mock.calls).toEqual([[true]])
    })

    it("takes a removed one back from the runtime, and returns none of its words", async () => {
      const fake = createFakeConnection()
      const sends = heldPrompts(fake)
      const { result } = await mount(fake, { enableMessageQueue: true })
      running(fake)
      await queue(result.current, "Never mind")
      lists(fake, {
        id: "p1",
        text: "Never mind",
        clientId: sends[0]!.clientId,
        withdrawable: true,
      })
      await act(async () => {
        removeWaiting(result.current)
        lists(fake)
        sends[0]!.reject(RequestError.requestCancelled())
      })
      expect(fake.withdrawWaiting).toHaveBeenCalledWith(SESSION_ID, "p1")
      expect(waitingOf(result.current)).toEqual([])
      expect(result.current.thread.composer.getState().text).toBe("")
      expect(controlsOf(result.current).refusal).toBeUndefined()
    })

    it("hands one the runtime refuses back, saying why, and leaves the running turn as it is", async () => {
      const fake = createFakeConnection()
      const { result } = await mount(fake, { enableMessageQueue: true })
      running(fake)
      act(() => fake.emit(textUpdate("agent_message", "a1", "Working")))
      fake.prompt.mockRejectedValueOnce(
        Object.assign(new Error("Busy"), {
          code: HGW_JSONRPC_ERRORS.turnInProgress,
        })
      )
      await queue(result.current, "/compact")
      expect(result.current.thread.composer.getState().text).toBe("/compact")
      expect(controlsOf(result.current).refusal).toEqual({ text: "Busy" })
      expect(waitingOf(result.current)).toEqual([])
      expect(
        result.current.thread.getState().messages[0]?.status
      ).toMatchObject({ type: "running" })

      await queue(result.current, "Then this")
      expect(controlsOf(result.current).refusal).toBeUndefined()
    })

    it("keeps one the runtime still lists when its request fails", async () => {
      const fake = createFakeConnection()
      const sends = heldPrompts(fake)
      const { result } = await mount(fake, { enableMessageQueue: true })
      running(fake)
      await queue(result.current, "Hold this")
      lists(fake, { id: "p1", text: "Hold this", clientId: sends[0]!.clientId })
      await act(async () => sends[0]!.reject(new Error("connection closed")))
      expect(waitingOf(result.current)).toEqual([
        { text: "Hold this", files: 0 },
      ])
      expect(result.current.thread.composer.getState().text).toBe("")
    })

    it("puts what was taken back in its own composer when another is shown", async () => {
      const fake = createFakeConnection()
      const { result } = await mount(fake, { enableMessageQueue: true })
      running(fake)
      lists(
        fake,
        { id: "p1", text: "First", withdrawable: true },
        { id: "p2", text: "Already in", withdrawable: true }
      )
      fake.withdrawWaiting.mockImplementation(async (_, promptId) => ({
        status: promptId === "p1" ? "withdrawn" : "inserted",
      }))
      await act(async () => {
        await controlsOf(result.current).takeAll?.(() => false)
      })
      expect(result.current.thread.composer.getState().text).toBe("First")
    })
  })
})

describe("useAcpRuntime approvals", () => {
  /** A run blocked on its `bash` call, as the gateway streams it. */
  const blockOnCall = (fake: Fake) => {
    fake.emit({ sessionUpdate: "state_update", state: "running" })
    fake.emit(chunkUpdate("a1", "Deploying"))
    fake.emit(
      {
        sessionUpdate: "tool_call_update",
        toolCallId: "t1",
        title: "bash",
        status: "in_progress",
      },
      { ...TURN_META, messageId: "a1" }
    )
    fake.emit({ sessionUpdate: "state_update", state: "requires_action" })
  }

  const callPart = (runtime: ReturnType<typeof useAcpRuntime>) =>
    runtime.thread.getMessageByIndex(0).getMessagePartByToolCallId("t1")

  it("answers a permission on the call it guards while sends queue", async () => {
    const fake = createFakeConnection()
    const approvals = createAcpApprovals({ connection: fake.connection })
    const { result } = await mount(fake, {
      approvals,
      enableMessageQueue: true,
    })
    let respond!: ReturnType<Fake["requestPermission"]>
    act(() => {
      blockOnCall(fake)
      respond = fake.requestPermission("t1")
    })
    expect(callPart(result.current).getState()).toMatchObject({
      approval: {
        id: "interrupt-1",
        options: [
          { id: "once", kind: "allow-once" },
          { id: "deny", kind: "reject-once" },
        ],
      },
    })

    await queue(result.current, "Also check the logs")
    expect(result.current.thread.getState().isRunning).toBe(false)

    await act(async () => {
      await callPart(result.current).respondToToolApproval({
        optionId: "once",
      })
    })
    expect(respond).toHaveBeenCalledWith({
      outcome: { outcome: "selected", optionId: "once" },
    })
    expect(callPart(result.current).getState()).toMatchObject({
      approval: { optionId: "once", approved: true },
    })
    // The run goes on from the answer, before the gateway restates it.
    expect(result.current.thread.getState().isRunning).toBe(true)
  })

  it("runs on from an answered question before the gateway restates it", async () => {
    const fake = createFakeConnection()
    const interactions = createAcpInteractions({ connection: fake.connection })
    const { result } = await mount(fake, { interactions })
    act(() => {
      blockOnCall(fake)
      fake.askQuestion()
    })
    const question = interactions.getPending(SESSION_ID)
    expect(question).toBeDefined()
    expect(result.current.thread.getState().isRunning).toBe(false)

    await act(async () => {
      await interactions.respond(question!, {
        kind: "question",
        answers: [["Yes"]],
      })
    })
    expect(result.current.thread.getState().isRunning).toBe(true)
  })

  it("leaves a wait whose permission expired to the gateway", async () => {
    const fake = createFakeConnection()
    const approvals = createAcpApprovals({ connection: fake.connection })
    const { result } = await mount(fake, { approvals })
    act(() => {
      blockOnCall(fake)
      fake.requestPermission("t1", SESSION_ID, "2026-01-01T00:00:00.000Z")
    })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })

    expect(approvals.list(SESSION_ID)).toMatchObject([
      { resolution: "expired" },
    ])
    expect(result.current.thread.getState().isRunning).toBe(false)
  })

  it("records the verdict Assistant UI settles on", async () => {
    const fake = createFakeConnection()
    const approvals = createAcpApprovals({ connection: fake.connection })
    const { result } = await mount(fake, { approvals })
    act(() => {
      blockOnCall(fake)
      fake.requestPermission("t1")
    })

    // An explicit verdict wins over whatever the option's kind suggests.
    await act(async () => {
      await callPart(result.current).respondToToolApproval({
        optionId: "once",
        approved: false,
      })
    })
    expect(callPart(result.current).getState()).toMatchObject({
      approval: { optionId: "once", approved: false },
    })
  })

  it("shows a permission raised before the thread mounted", async () => {
    const fake = createFakeConnection()
    const approvals = createAcpApprovals({ connection: fake.connection })
    fake.requestPermission("t1")
    const { result } = await mount(fake, { approvals })
    act(() => blockOnCall(fake))

    expect(callPart(result.current).getState()).toMatchObject({
      approval: { id: "interrupt-1" },
    })
  })
})

describe("useAcpRuntime child Sessions", () => {
  const CHILD_ID = "child-1"
  const spawn: Built<SessionUpdate> = {
    sessionUpdate: "tool_call_update",
    toolCallId: "t1",
    name: "delegate_task",
    status: "in_progress",
  }
  const SPAWN_META = { ...TURN_META, messageId: "a1" }
  const report = (
    patch: Record<string, unknown> = {}
  ): Built<SessionUpdate> => ({
    sessionUpdate: "subagent_update",
    sessionId: CHILD_ID,
    title: "Check the logs",
    capabilities: { cancel: {} },
    state: { state: "running" },
    ...patch,
  })
  const REPORT_META = { ...TURN_META, toolCallId: "t1" }
  const spawned = (fake: Fake) =>
    act(() => {
      fake.emit(spawn, SPAWN_META)
      fake.emit(report(), REPORT_META)
    })
  /** The entry a child reads on, after the call that spawned it. */
  const entryId = (childId = CHILD_ID) => `aos-subagent-${childId}`
  const entryPart = (runtime: ReturnType<typeof useAcpRuntime>) =>
    runtime.thread
      .getMessageByIndex(0)
      .getMessagePartByToolCallId(entryId())
      .getState()
  const childText = (runtime: ReturnType<typeof useAcpRuntime>) => {
    const part = entryPart(runtime)
    return part.type === "tool-call"
      ? (part.messages ?? []).map((message) =>
          message.content.map(messageText).join("")
        )
      : []
  }
  const controlsOf = (runtime: ReturnType<typeof useAcpRuntime>) =>
    childSessionExtras.tryGet(runtime.thread.getState().extras)?.childSessions

  it("projects what a child Session sends under its own id onto its card", async () => {
    const fake = createFakeConnection()
    const { result } = await mount(fake)
    spawned(fake)
    act(() => fake.emitChild(CHILD_ID, chunkUpdate("c1", "Reading the logs")))

    const part = entryPart(result.current)
    expect(
      part.type === "tool-call" && readAosToolArtifact(part.artifact)?.subagent
    ).toMatchObject({ goal: "Check the logs", status: "running" })
    expect(childText(result.current)).toEqual(["Reading the logs"])
  })

  // Request ids are the gateway's, and two children may each ask under the
  // same one, so an answer names the child whose card it was given on.
  it("answers a child's permission request on that child alone, from its parent's thread", async () => {
    const fake = createFakeConnection()
    const approvals = createAcpApprovals({ connection: fake.connection })
    const { result } = await mount(fake, { approvals })
    spawned(fake)
    const asks = (childId: string) => {
      fake.emitChild(
        childId,
        {
          sessionUpdate: "tool_call_update",
          toolCallId: `${childId}-bash`,
          name: "bash",
          status: "pending",
        },
        { ...TURN_META, messageId: `${childId}-turn` }
      )
      return fake.requestPermission(`${childId}-bash`, childId)
    }
    let first!: ReturnType<Fake["requestPermission"]>
    let second!: ReturnType<Fake["requestPermission"]>
    act(() => {
      fake.emit({ ...spawn, toolCallId: "t3" }, SPAWN_META)
      fake.emit(report({ sessionId: "child-2" }), {
        ...TURN_META,
        toolCallId: "t3",
      })
      first = asks(CHILD_ID)
      second = asks("child-2")
    })
    const approvalOf = (toolCallId: string) => {
      const part = result.current.thread
        .getMessageByIndex(0)
        .getMessagePartByToolCallId(toolCallId)
        .getState()
      const nested = part.type === "tool-call" ? part.messages?.[0] : undefined
      const call = nested?.content.find((item) => item.type === "tool-call")
      return call?.type === "tool-call" ? call.approval : undefined
    }
    expect(approvalOf(entryId())).toMatchObject({ id: "interrupt-1" })
    expect(approvalOf(entryId("child-2"))).toMatchObject({ id: "interrupt-1" })

    await act(() =>
      controlsOf(result.current)!.respondToApproval(
        "child-2",
        "interrupt-1",
        "once",
        true
      )
    )
    expect(second).toHaveBeenCalledWith({
      outcome: { outcome: "selected", optionId: "once" },
    })
    expect(first).not.toHaveBeenCalled()
    expect(approvalOf(entryId("child-2"))).toMatchObject({
      optionId: "once",
      approved: true,
    })
    expect(approvalOf(entryId())).not.toHaveProperty("optionId")
  })

  it("keeps a child's permission request on its card before the child writes anything", async () => {
    const fake = createFakeConnection()
    const approvals = createAcpApprovals({ connection: fake.connection })
    const { result } = await mount(fake, { approvals })
    spawned(fake)
    let respond!: ReturnType<Fake["requestPermission"]>
    act(() => {
      respond = fake.requestPermission("child-bash", CHILD_ID)
    })
    const part = entryPart(result.current)
    expect(
      part.type === "tool-call" &&
        readAosToolArtifact(part.artifact)?.subagent?.approvals
    ).toMatchObject([{ id: "interrupt-1", prompt: "Run bash" }])

    await act(() =>
      controlsOf(result.current)!.respondToApproval(
        CHILD_ID,
        "interrupt-1",
        "once",
        true
      )
    )
    expect(respond).toHaveBeenCalledWith({
      outcome: { outcome: "selected", optionId: "once" },
    })
  })

  it("stops a child alone only where the child offers that", async () => {
    const fake = createFakeConnection()
    const { result } = await mount(fake)
    spawned(fake)

    act(() => controlsOf(result.current)!.cancel(CHILD_ID))
    expect(fake.cancel.mock.calls).toEqual([[CHILD_ID]])

    act(() => fake.emit(report({ capabilities: {} }), REPORT_META))
    act(() => controlsOf(result.current)!.cancel(CHILD_ID))
    expect(fake.cancel.mock.calls).toEqual([[CHILD_ID]])

    // `/stop` stops every child still at work or asking, that stops alone.
    act(() => {
      for (const [sessionId, toolCallId, state] of [
        ["child-asking", "t2", { state: "requires_action" }],
        ["child-working", "t3", { state: "running" }],
        ["child-done", "t4", { state: "idle", stopReason: "end_turn" }],
      ] as const) {
        fake.emit({ ...spawn, toolCallId }, SPAWN_META)
        fake.emit(report({ sessionId, state }), { ...TURN_META, toolCallId })
      }
    })
    fake.cancel.mockClear()
    expect(controlsOf(result.current)!.runningCount()).toBe(2)
    expect(controlsOf(result.current)!.cancelRunning()).toBe(2)
    expect(fake.cancel.mock.calls).toEqual([
      ["child-asking"],
      ["child-working"],
    ])
  })

  it("restores a child's card and its transcript from a replay, once", async () => {
    const fake = createFakeConnection()
    const { result } = await mount(fake)
    spawned(fake)
    act(() => fake.emitChild(CHILD_ID, chunkUpdate("c1", "Reading the logs")))

    // A replay carries no turn position, so the call lands on its turn.
    fake.replayOnResume(
      [
        textUpdate("agent_message", "a1", "Delegating"),
        spawn,
        report({
          state: { state: "idle", stopReason: "end_turn" },
          _meta: { hgw: REPORT_META },
        }),
      ],
      [[CHILD_ID, chunkUpdate("c1", "Reading the logs")]]
    )
    await act(() => fake.resync())

    const part = entryPart(result.current)
    expect(
      part.type === "tool-call" && readAosToolArtifact(part.artifact)?.subagent
    ).toMatchObject({ status: "completed" })
    expect(childText(result.current)).toEqual(["Reading the logs"])
  })
})

/** An older page as `resumePage` hands it over, tagged updates and all. */
const pageOf = (
  updates: readonly SessionUpdate[],
  history: HgwHistoryCursor
): AcpHistoryPage => ({
  updates: updates.map((update) => {
    // Like the connection, each update's own `_meta.hgw` rides in its meta.
    const hgw: unknown = isRecord(update._meta) ? update._meta.hgw : undefined
    return {
      update,
      meta: {
        ...TURN_META,
        ...(isRecord(hgw) ? hgw : {}),
        historyPage: { cursor: "tag" },
      },
    }
  }),
  history,
})

const historyOf = (runtime: ReturnType<typeof useAcpRuntime>) =>
  threadHistoryExtras.tryGet(runtime.thread.getState().extras)?.history

const ids = (runtime: ReturnType<typeof useAcpRuntime>) =>
  runtime.thread.getState().messages.map((message) => message.id)

describe("useAcpRuntime older history", () => {
  const newestPage = (fake: Fake) =>
    act(() => {
      fake.emit(textUpdate("user_message", "u2", "Newer question"))
      fake.emit(textUpdate("agent_message", "a2", "Newer answer"))
    })

  const loadOlder = (runtime: ReturnType<typeof useAcpRuntime>) =>
    act(async () => {
      void historyOf(runtime)?.loadOlder()
    })

  it("offers the cursor the opening replay reported, without flipping isLoading", async () => {
    const fake = createFakeConnection({ history: { nextCursor: "cursor-1" } })
    const { result } = await mount(fake)
    newestPage(fake)

    expect(historyOf(result.current)).toMatchObject({
      hasOlder: true,
      truncated: false,
      loading: false,
      failed: false,
    })
    await loadOlder(result.current)
    expect(fake.resumePage).toHaveBeenCalledWith(SESSION_ID, "cursor-1")
    expect(historyOf(result.current)?.loading).toBe(true)
    expect(result.current.thread.getState().isLoading).toBe(false)

    await act(async () => {
      fake.answerPage(
        0,
        pageOf(
          [
            textUpdate("user_message", "u1", "First question"),
            textUpdate("agent_message", "a1", "First answer"),
          ],
          {}
        )
      )
    })
    expect(ids(result.current)).toEqual(["u1", "a1", "u2", "a2"])
    expect(historyOf(result.current)).toMatchObject({
      hasOlder: false,
      truncated: false,
      loading: false,
    })
  })

  it("reports a bound it cannot read past as truncated", async () => {
    const fake = createFakeConnection({ history: { truncated: true } })
    const { result } = await mount(fake)

    expect(historyOf(result.current)).toMatchObject({
      hasOlder: false,
      truncated: true,
    })
  })

  it.each([
    [
      "when the gateway does not serve older pages",
      { history: { nextCursor: "cursor-1" }, historyPages: false },
    ],
    ["until a replay reports where history stands", {}],
  ])("offers nothing %s", async (_, options) => {
    const fake = createFakeConnection(options)
    const { result } = await mount(fake)

    expect(historyOf(result.current)).toBeUndefined()
  })

  it("keeps a live update at the end while a page lands ahead of it", async () => {
    const fake = createFakeConnection({ history: { nextCursor: "cursor-1" } })
    const { result } = await mount(fake)
    newestPage(fake)

    await loadOlder(result.current)
    act(() => {
      fake.emit(textUpdate("user_message", "u3", "Live question"))
    })
    await act(async () => {
      fake.answerPage(
        0,
        pageOf([textUpdate("user_message", "u1", "First question")], {})
      )
    })

    expect(ids(result.current)).toEqual(["u1", "u2", "a2", "u3"])
  })

  it("leaves the running turn running when a page's finished turns land", async () => {
    const fake = createFakeConnection({ history: { nextCursor: "cursor-1" } })
    const { result } = await mount(fake)
    act(() => {
      fake.emit(textUpdate("user_message", "u2", "Newer question"))
      fake.emit({ sessionUpdate: "state_update", state: "running" })
    })

    await loadOlder(result.current)
    await act(async () => {
      fake.answerPage(
        0,
        pageOf(
          [
            textUpdate("agent_message", "a1", "First answer"),
            {
              sessionUpdate: "agent_message",
              messageId: "a1",
              _meta: {
                hgw: {
                  sequence: 0,
                  turnId: "history",
                  failure: { message: "Broke" },
                },
              },
            },
            { sessionUpdate: "replay_complete" },
          ],
          {}
        )
      )
      // The read ends with the Session's current state, which is not the
      // page's: it reaches the live view as any current state does.
      fake.emit({ sessionUpdate: "state_update", state: "running" })
    })

    // The running turn's own reply stays last, after the page and its question.
    expect(ids(result.current).slice(0, 2)).toEqual(["a1", "u2"])
    expect(ids(result.current)).toHaveLength(3)
    expect(result.current.thread.getState().messages[0]?.status).toMatchObject({
      type: "incomplete",
      reason: "error",
    })
    expect(result.current.thread.getState().isRunning).toBe(true)
  })

  it("keeps a failed page failed until asked again, with no retry of its own", async () => {
    const fake = createFakeConnection({ history: { nextCursor: "cursor-1" } })
    const { result } = await mount(fake)
    newestPage(fake)

    await loadOlder(result.current)
    await act(async () => {
      fake.failPage(0)
    })
    expect(historyOf(result.current)).toMatchObject({
      hasOlder: true,
      loading: false,
      failed: true,
    })
    expect(fake.resumePage).toHaveBeenCalledTimes(1)

    await loadOlder(result.current)
    expect(fake.resumePage).toHaveBeenCalledTimes(2)
    expect(historyOf(result.current)?.failed).toBe(false)
  })

  it("asks for one page at a time", async () => {
    const fake = createFakeConnection({ history: { nextCursor: "cursor-1" } })
    const { result } = await mount(fake)

    await loadOlder(result.current)
    await loadOlder(result.current)
    expect(fake.resumePage).toHaveBeenCalledTimes(1)
  })

  it("drops a page that lands after a resync replaced the transcript", async () => {
    const fake = createFakeConnection({ history: { nextCursor: "cursor-1" } })
    const { result } = await mount(fake)
    newestPage(fake)

    await loadOlder(result.current)
    fake.history = { nextCursor: "cursor-fresh" }
    await act(async () => {
      await fake.resync()
      fake.emit(textUpdate("user_message", "u2", "Newer question"))
    })
    await act(async () => {
      fake.answerPage(
        0,
        pageOf([textUpdate("user_message", "u1", "First question")], {})
      )
    })

    expect(ids(result.current)).toEqual(["u2"])
    expect(historyOf(result.current)).toMatchObject({
      hasOlder: true,
      loading: false,
      failed: false,
    })
  })

  it("drops a page that lands after the thread binds another Session", async () => {
    const fake = createFakeConnection({ history: { nextCursor: "cursor-1" } })
    const { result, rerender } = renderHook(
      (props: { session: string }) =>
        useAcpRuntime({
          connection: fake.connection,
          sessionId: props.session,
          agentId: "agent-1",
        }),
      { initialProps: { session: SESSION_ID } }
    )
    await act(async () => {
      await fake.settleResume()
    })

    await loadOlder(result.current)
    await act(async () => {
      rerender({ session: "session-2" })
    })
    await act(async () => {
      fake.answerPage(
        0,
        pageOf([textUpdate("user_message", "u1", "First question")], {})
      )
    })

    expect(ids(result.current)).toEqual([])
  })

  it("takes the cursor a resync reports", async () => {
    const fake = createFakeConnection({ history: { nextCursor: "cursor-1" } })
    const { result } = await mount(fake)
    newestPage(fake)
    expect(historyOf(result.current)?.hasOlder).toBe(true)

    fake.history = { nextCursor: "cursor-fresh" }
    await act(async () => {
      await fake.resync()
    })
    await loadOlder(result.current)
    expect(fake.resumePage).toHaveBeenLastCalledWith(SESSION_ID, "cursor-fresh")
  })

  describe("after an accepted rewind", () => {
    /** Retries the newest turn; the provider answers it with a new user turn. */
    const retry = (fake: Fake, runtime: ReturnType<typeof useAcpRuntime>) => {
      fake.prompt.mockResolvedValueOnce({ messageId: "u3" })
      return act(async () => {
        runtime.thread.startRun({ parentId: "u2" })
      })
    }

    it("rebuilds from the newest page before the next page, so nothing is skipped", async () => {
      const fake = createFakeConnection({ history: { nextCursor: "cursor-1" } })
      const { result } = await mount(fake)
      newestPage(fake)
      await loadOlder(result.current)
      await act(async () => {
        fake.answerPage(
          0,
          pageOf([textUpdate("user_message", "u1", "First question")], {
            nextCursor: "cursor-0",
          })
        )
      })

      await retry(fake, result.current)
      await waitFor(() => expect(ids(result.current)).toEqual(["u1", "u3"]))
      // The rewind itself sends no resume: the new turn streams as it does.
      expect(fake.replay).toHaveBeenCalledTimes(1)

      fake.history = { nextCursor: "cursor-rebuilt" }
      await loadOlder(result.current)
      expect(fake.replay).toHaveBeenCalledTimes(2)
      expect(fake.replay).toHaveBeenLastCalledWith(SESSION_ID)
      expect(fake.resumePage).toHaveBeenLastCalledWith(
        SESSION_ID,
        "cursor-rebuilt"
      )
      // What the rebuild replayed: the newest page as the provider now holds it.
      act(() => {
        fake.emit(textUpdate("user_message", "u3", "Newer question"))
        fake.emit(textUpdate("agent_message", "a3", "Retried answer"))
      })
      await act(async () => {
        fake.answerPage(
          1,
          pageOf(
            [
              textUpdate("user_message", "u1", "First question"),
              textUpdate("agent_message", "a1", "First answer"),
            ],
            {}
          )
        )
      })

      expect(ids(result.current)).toEqual(["u1", "a1", "u3", "a3"])
    })

    it("drops a page still in flight when the rewind is accepted", async () => {
      const fake = createFakeConnection({ history: { nextCursor: "cursor-1" } })
      const { result } = await mount(fake)
      newestPage(fake)
      await loadOlder(result.current)

      await retry(fake, result.current)
      await waitFor(() => expect(ids(result.current)).toEqual(["u3"]))
      await act(async () => {
        fake.answerPage(
          0,
          pageOf([textUpdate("user_message", "u1", "First question")], {})
        )
      })

      expect(ids(result.current)).not.toContain("u1")
      expect(fake.replay).toHaveBeenCalledTimes(1)
      expect(historyOf(result.current)).toMatchObject({
        hasOlder: true,
        loading: false,
      })

      // Asked again, it rebuilds first, then pages from the fresh cursor.
      fake.history = { nextCursor: "cursor-rebuilt" }
      await loadOlder(result.current)
      expect(fake.replay).toHaveBeenCalledTimes(2)
      expect(fake.replay).toHaveBeenLastCalledWith(SESSION_ID)
      expect(fake.resumePage).toHaveBeenLastCalledWith(
        SESSION_ID,
        "cursor-rebuilt"
      )
      expect(fake.replay.mock.invocationCallOrder.at(-1)).toBeLessThan(
        fake.resumePage.mock.invocationCallOrder.at(-1) ?? 0
      )
      act(() => {
        fake.emit(textUpdate("user_message", "u3", "Newer question"))
        fake.emit(textUpdate("agent_message", "a3", "Retried answer"))
      })
      await act(async () => {
        fake.answerPage(
          1,
          pageOf(
            [
              textUpdate("user_message", "u1", "First question"),
              textUpdate("agent_message", "a1", "First answer"),
            ],
            {}
          )
        )
      })

      expect(ids(result.current)).toEqual(["u1", "a1", "u3", "a3"])
    })

    it("keeps the cursor stale when the rewind lands during a replay", async () => {
      const fake = createFakeConnection({ history: { nextCursor: "cursor-1" } })
      const { result } = await mount(fake)
      newestPage(fake)

      const reply = Promise.withResolvers<void>()
      let replayed: Promise<unknown> = Promise.resolve()
      act(() => {
        replayed = fake.resync(reply.promise)
      })
      newestPage(fake)
      await retry(fake, result.current)
      // The replay read the provider's positions before the rewind moved them.
      fake.history = { nextCursor: "cursor-before-rewind" }
      await act(async () => {
        reply.resolve()
        await replayed
      })
      expect(ids(result.current)).toEqual(["u3"])

      fake.history = { nextCursor: "cursor-rebuilt" }
      await loadOlder(result.current)
      expect(fake.replay).toHaveBeenCalledTimes(2)
      expect(fake.resumePage).toHaveBeenCalledTimes(1)
      expect(fake.resumePage).toHaveBeenLastCalledWith(
        SESSION_ID,
        "cursor-rebuilt"
      )
    })

    it("fails the load, and leaves the reader its button, when the rebuild is refused", async () => {
      const fake = createFakeConnection({ history: { nextCursor: "cursor-1" } })
      const { result } = await mount(fake)
      newestPage(fake)
      await retry(fake, result.current)
      await waitFor(() => expect(ids(result.current)).toEqual(["u3"]))

      fake.replay.mockRejectedValueOnce(RequestError.resourceNotFound())
      let load: Promise<void> | undefined
      await act(async () => {
        load = historyOf(result.current)?.loadOlder()
        await load
      })
      await expect(load).resolves.toBeUndefined()
      expect(fake.replay).toHaveBeenCalledTimes(2)
      expect(fake.resumePage).not.toHaveBeenCalled()
      expect(historyOf(result.current)).toMatchObject({
        hasOlder: true,
        loading: false,
        failed: true,
      })
      expect(ids(result.current)).toEqual(["u3"])
    })
  })
})

function Probe() {
  const execution = acpExtras.use((extras) => extras.execution)
  const todos = acpExtras.use((extras) => extras.todos)
  return (
    <div>
      <p>{`Run: ${execution.status}`}</p>
      <ul>
        {todos.map((todo) => (
          <li key={todo.id}>{todo.label}</li>
        ))}
      </ul>
    </div>
  )
}

function Harness({ connection }: { connection: AcpConnection }) {
  const runtime = useAcpRuntime({
    connection,
    sessionId: SESSION_ID,
    agentId: "agent-1",
  })
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <Probe />
    </AssistantRuntimeProvider>
  )
}

describe("useAcpRuntime extras", () => {
  it("exposes the Session's execution and Todos to the tree", async () => {
    const fake = createFakeConnection()
    render(<Harness connection={fake.connection} />)
    await act(async () => {
      await fake.settleResume()
    })
    expect(screen.getByText("Run: idle")).toBeInTheDocument()
    act(() => {
      fake.emit({ sessionUpdate: "state_update", state: "running" })
      fake.emit(
        {
          sessionUpdate: "plan_update",
          plan: {
            type: "items",
            planId: HGW_PLAN_ID,
            entries: [
              { content: "Ship it", priority: "medium", status: "in_progress" },
            ],
          },
        },
        {
          ...TURN_META,
          todos: [{ id: "todo-1", label: "Ship it", status: "active" }],
        }
      )
    })
    expect(screen.getByText("Run: running")).toBeInTheDocument()
    expect(screen.getByRole("listitem")).toHaveTextContent("Ship it")
  })
})

function QueueThread({ connection }: { connection: AcpConnection }) {
  const runtime = useAcpRuntime({
    connection,
    sessionId: SESSION_ID,
    agentId: "agent-1",
    enableMessageQueue: true,
  })
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <Thread autoFocus={false} />
    </AssistantRuntimeProvider>
  )
}

describe("editing the waiting messages", () => {
  afterEach(cleanup)

  /** A Thread whose turn is running, with `texts` waiting behind it. */
  async function waiting(...texts: string[]) {
    const user = userEvent.setup()
    const fake = createFakeConnection()
    render(<QueueThread connection={fake.connection} />)
    await act(async () => {
      await fake.settleResume()
    })
    running(fake)
    let rows = texts.map((text, at) => ({
      id: `p${at}`,
      text,
      withdrawable: true as const,
    }))
    fake.withdrawWaiting.mockImplementation(async (_, promptId) => {
      await Promise.resolve()
      rows = rows.filter(({ id }) => id !== promptId)
      lists(fake, ...rows)
      return { status: "withdrawn" }
    })
    lists(fake, ...rows)
    const input = screen.getByRole("textbox", { name: "Message input" })
    const region = await screen.findByRole("region", {
      name: "Queued messages",
    })
    return { user, fake, input, region }
  }

  it("takes them all into the composer from a row, and gives the draft back once the edit is sent", async () => {
    const { user, fake, input, region } = await waiting("Chekc", "the logs")
    draft(input, "Draft")
    await user.dblClick(within(region).getByText("Chekc"))
    await waitFor(() => expect(input).toHaveValue("Chekc\n\nthe logs"))
    expect(input).toHaveFocus()
    expect(region).not.toBeInTheDocument()

    draft(input, "Check the logs")
    await user.keyboard("{Enter}")
    await waitFor(() => expect(input).toHaveValue("Draft"))
    expect(fake.prompt).toHaveBeenCalledExactlyOnceWith(
      SESSION_ID,
      [{ type: "text", text: "Check the logs" }],
      expect.objectContaining({})
    )
  })

  it("takes them back with Esc while the turn runs on, and gives the draft back when the edit is cleared", async () => {
    const { user, fake, input, region } = await waiting("First")
    draft(input, "Draft")
    await user.keyboard("{Escape}")
    await waitFor(() => expect(input).toHaveValue("First"))
    expect(region).not.toBeInTheDocument()
    expect(fake.cancel).not.toHaveBeenCalled()

    await user.keyboard("{Escape}")
    await waitFor(() => expect(fake.cancel).toHaveBeenCalled())
    expect(input).toHaveValue("First")
    await user.keyboard("{Escape}")
    await waitFor(() => expect(input).toHaveValue("Draft"))
    expect(fake.prompt).not.toHaveBeenCalled()
  })

  it("offers on each row only what the runtime can do with it, and keeps one it could not steer", async () => {
    const { user, fake, region } = await waiting("Mine to change")
    lists(
      fake,
      { id: "p0", text: "Mine to change", withdrawable: true, steerable: true },
      { id: "p1", text: "" }
    )
    const [changeable, fixed] = within(region).getAllByRole("listitem")
    expect(within(fixed!).getByText("Attachment only")).toBeVisible()
    expect(within(fixed!).queryByRole("button")).not.toBeInTheDocument()
    expect(
      within(changeable!).getByRole("button", { name: "Remove queued message" })
    ).toBeEnabled()

    fake.steerWaiting.mockRejectedValueOnce(new Error("no turn"))
    const steer = within(changeable!).getByRole("button", {
      name: "Steer queued message",
    })
    await user.click(steer)
    expect(fake.steerWaiting).toHaveBeenCalledWith(SESSION_ID, "p0")
    expect(await within(changeable!).findByRole("status")).toHaveTextContent(
      "Could not steer"
    )
    expect(steer).toBeEnabled()
  })

  it("says beside the composer why the runtime refused a message", async () => {
    const { user, fake, input } = await waiting("First")
    fake.prompt.mockRejectedValueOnce(new Error("Not while it works"))
    draft(input, "/compact")
    await user.keyboard("{Enter}")
    expect(await screen.findByText("Not while it works")).toBeVisible()
    expect(input).toHaveValue("/compact")
  })
})

describe("useAcpRuntime clientId", () => {
  it("includes a clientId in the prompt meta and uses different ids per send", async () => {
    const fake = createFakeConnection()
    const { result } = await mount(fake)
    const capturedIds: Array<string | undefined> = []
    // oxlint-disable-next-line typescript/no-explicit-any
    ;(fake.prompt as any).mockImplementation(
      async (_sid: string, _blocks: unknown, meta: Record<string, unknown>) => {
        capturedIds.push(meta.clientId as string | undefined)
        return { messageId: `u${capturedIds.length}` }
      }
    )

    await queue(result.current, "Send one")
    await queue(result.current, "Send two")

    await waitFor(() => expect(capturedIds).toHaveLength(2))
    expect(capturedIds[0]).toMatch(/^[0-9a-f-]{36}$/)
    expect(capturedIds[1]).toMatch(/^[0-9a-f-]{36}$/)
    expect(capturedIds[0]).not.toBe(capturedIds[1])
  })
})
