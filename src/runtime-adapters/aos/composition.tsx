"use client"

import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react"
import {
  useAui,
  useAuiState,
  useRemoteThreadListRuntime,
  type AssistantRuntime,
  type CompleteAttachment,
} from "@assistant-ui/react"
import { VoiceMediaController } from "@/components/assistant-ui/voice/voice-media"
import { projectSpeechText } from "@/components/assistant-ui/voice/speech-text"
import { en } from "@/lib/i18n/dictionaries/en"
import { he } from "@/lib/i18n/dictionaries/he"
import { runErrorMessage } from "@/lib/i18n/run-errors"

import type {
  RuntimeAdapterDefinition,
  RuntimeAdapterProps,
} from "../definition"
import {
  createAcpApprovals,
  createAcpInteractions,
  createAcpWorkspaceClient,
  createAcpConnection,
} from "@harness-gw/sdk"
import {
  currentHost,
  subscribeWireVersionMismatch,
  type AppHost,
  type OlderSide,
} from "@/host"
import {
  tabAcpLogger,
  tabConnectionOptions,
  watchTabBuild,
} from "@/runtime-adapters/aos/acp/tab"
import { createAcpThreadListAdapter } from "./acp/acp-thread-list"
import { gatewaySocket, OPERATOR_CLIENT_INFO } from "./gateway-socket"
import { withAgentCreation } from "./aos-agent-creation"

/** Shown only by the native app, so loaded only when it is. */
const UpdateAppScreen = lazy(() =>
  import("@/app/update-app-screen").then(({ UpdateAppScreen }) => ({
    default: UpdateAppScreen,
  }))
)

// Lazy logger for background error reporting in this module.
let _compositionLog: ReturnType<typeof tabAcpLogger> | undefined
const compositionLog = () => (_compositionLog ??= tabAcpLogger())
import { AUTHENTICATION_REFUSAL, useAcpRuntime } from "./acp/use-acp-runtime"
import {
  AosAttachmentAdapter,
  stageComposedAttachments,
} from "./aos-attachment-adapter"
import { AosArtifactAdapter } from "./aos-artifacts"
import { AosMcpAppAdapter } from "./aos-mcp-apps"
import {
  useAosComposerFeatures,
  useAosSessionCapabilities,
} from "./aos-composer-features"
import {
  createBrowserPushPlatform,
  createPushSubscriptionManager,
  type ApnsPushPlatform,
} from "@/lib/notifications/push-subscription"
import { AosDraftRegistry, createAosSessionDraft } from "./aos-drafts"
import {
  applyComposerPrefill,
  rewindSource,
  sessionMessageRewind,
} from "./conversation-controls"
import { createGatewayClient } from "./gateway-client"
import { createSideQuestions } from "./side-question"
import { useConnectionOutage, useSessionNotice } from "./use-connection-outage"
import { onConnectionReady, useTailnetState } from "./tailnet-watch"

/**
 * The operator surface over one ACP connection to the gateway. The connection
 * owns the wire, the workspace client owns Agent and Session ownership, and the
 * Session projector owns the thread; REST carries only bytes.
 */

const SESSION_TITLE_REFRESH_DEBOUNCE_MS = 100

const CLIENT_INFO = OPERATOR_CLIENT_INFO

/**
 * Both locales ship with the runtime, so a failure raised before the workspace
 * has loaded its dictionary — a refused turn on a deep link — is already
 * localized.
 */
const runtimeDictionaries = { en, he }

/**
 * Push in the app: its APNs device token. The app's page cannot register a
 * service worker, so the app registers through APNs, never Web Push.
 */
function appPushPlatform(host: AppHost): ApnsPushPlatform {
  return {
    transport: "apns",
    environment: host.notifications.environment,
    deviceToken: () => host.notifications.deviceToken(),
  }
}

/**
 * The Session the main thread shows and the Agent that owns it, once both are
 * known; a draft shows none.
 */
function mainSessionScope(
  state: ReturnType<AssistantRuntime["threads"]["getState"]>,
  agentFor: (sessionId: string) => string | undefined
): [string, string] | undefined {
  const item = state.threadItems[state.mainThreadId]
  const sessionId = item?.remoteId ?? item?.externalId
  const metadataAgentId = item?.custom?.agentId
  const agentId =
    typeof metadataAgentId === "string"
      ? metadataAgentId
      : sessionId
        ? agentFor(sessionId)
        : undefined
  return sessionId && agentId !== undefined ? [sessionId, agentId] : undefined
}

function ReadyAosRuntimeProvider({
  children,
  config,
  locale,
}: RuntimeAdapterProps<"aos">) {
  const rest = useMemo(() => createGatewayClient(), [])
  // Only an operator workspace with the real gateway client can subscribe this
  // device; every other surface simply has no manager.
  const push = useMemo(
    () =>
      createPushSubscriptionManager({
        client: rest,
        platform: (() => {
          const host = currentHost()
          return host.kind === "app"
            ? appPushPlatform(host)
            : createBrowserPushPlatform()
        })(),
      }),
    [rest]
  )
  useEffect(() => () => push.stop(), [push])
  const connection = useMemo(
    () =>
      createAcpConnection({
        ...gatewaySocket(),
        clientInfo: CLIENT_INFO,
        ...tabConnectionOptions(),
      }),
    []
  )
  const connectionMounted = useRef(false)
  // Connecting is an effect, never a render side effect: React discards whole
  // renders (a Suspense retry from the lazy provider, a replayed mount), and a
  // socket opened by one of those would stay open for the tab's lifetime.
  useEffect(() => {
    connectionMounted.current = true
    connection.start()
    const unwatchBuild = watchTabBuild(connection)
    return () => {
      connectionMounted.current = false
      unwatchBuild()
      // Strict Mode immediately replays effects while preserving hook state.
      // Dispose only if this instance is still unmounted after that replay.
      queueMicrotask(() => {
        if (!connectionMounted.current) connection.close()
      })
    }
  }, [connection])
  const connectionStatus = useConnectionOutage(connection)
  // The gateway's Tailscale node, read as the connection comes up and back.
  const readTailnet = useCallback(
    (signal: AbortSignal) => rest.tailscale(signal),
    [rest]
  )
  const tailnetReady = useCallback(
    (listener: () => void) => onConnectionReady(connection, listener),
    [connection]
  )
  const tailnet = useTailnetState(readTailnet, tailnetReady)
  const [wireMismatch, setWireMismatch] = useState<OlderSide>()
  useEffect(
    () =>
      currentHost().kind === "app"
        ? subscribeWireVersionMismatch(connection, setWireMismatch)
        : undefined,
    [connection]
  )
  // The wrapper finds the creator and reports the Agents it makes, so every
  // consumer below reads it, never the bare client.
  const client = useMemo(
    () =>
      withAgentCreation(
        createAcpWorkspaceClient({
          connection,
          rest,
          logger: compositionLog(),
        }),
        { logger: compositionLog() }
      ),
    [connection, rest]
  )
  const mountedClient = useRef<typeof client>(undefined)
  // As with the connection, disposal waits out Strict Mode's effect replay, and
  // a client the memo replaced is disposed once the new one has mounted.
  useEffect(() => {
    mountedClient.current = client
    return () => {
      mountedClient.current = undefined
      queueMicrotask(() => {
        if (mountedClient.current !== client) client.dispose()
      })
    }
  }, [client])
  // A draft is backed by a Session made before it opens, the spare kept for
  // the Agent on screen, for a few shown before it, or for one the operator
  // is about to pick, so the composer offers its models and commands at once.
  // Only this operator draft code ever closes a Session.
  const drafts = useMemo(
    () =>
      new AosDraftRegistry(
        {
          create: (agentId) => client.createSession(agentId),
          hold(sessionId, { gone, state }) {
            const release = client.subscribeSession(sessionId)
            const leave = connection.subscribe(sessionId, {
              state: (joined) => {
                if (joined === "gone") gone()
              },
              update: (update) => {
                if (
                  update.sessionUpdate === "state_update" &&
                  typeof update.state === "string"
                )
                  state(update.state)
              },
            })
            return () => {
              leave()
              release()
            }
          },
          close(sessionId) {
            client
              .closeSession(sessionId)
              .catch((err: unknown) =>
                compositionLog().warn({ err, sessionId }, "draft.close_failed")
              )
          },
          // The hidden creator's interview opens on its own Session.
          spares: (agentId) => agentId !== client.agentCreatorId(),
          recovered(listener) {
            let ready = connection.status === "ready"
            return connection.subscribeStatus((status) => {
              if (status === "ready" && !ready) listener()
              ready = status === "ready"
            })
          },
        },
        { logger: compositionLog() }
      ),
    [client, connection]
  )
  useEffect(() => drafts.watch(), [drafts])
  const threadList = useMemo(
    () =>
      createAcpThreadListAdapter({
        // Pages go through the workspace client, which shares each read and
        // keeps its rows, so no Session metadata read repeats a page.
        connection: {
          listSessions: client.readSessionPage,
          // The REST byte routes need a Session's owner before the catalog
          // ever lists it, and only the workspace client records it.
          newSession: ({ agentId }) => client.createSession(agentId),
          updateSession: connection.updateSession,
          deleteSession: connection.deleteSession,
        },
        drafts,
        titleFor: client.sessionTitle,
        agentIdFor: client.knownAgentIdOf,
        agentScope: client.sessionCatalogScope,
      }),
    [client, connection, drafts]
  )
  const attachments = useMemo(() => new AosAttachmentAdapter(), [])
  const artifacts = useMemo(() => new AosArtifactAdapter(rest), [rest])
  const mcpApps = useMemo(() => new AosMcpAppAdapter(rest), [rest])
  const interactions = useMemo(
    () => createAcpInteractions({ connection }),
    [connection]
  )
  const approvals = useMemo(
    () => createAcpApprovals({ connection }),
    [connection]
  )
  const media = useMemo(() => new VoiceMediaController(), [])
  // The operator listener asks for no ACP sign-in, so an authentication refusal
  // is the runtime refusing the gateway's credential.
  const describeRunError = useCallback(
    (code: string | undefined, fallback: string) =>
      code === AUTHENTICATION_REFUSAL
        ? runtimeDictionaries[locale].workspace.signInRefused
        : runErrorMessage(runtimeDictionaries[locale], code, fallback),
    [locale]
  )
  // The Session owns the batch, so staging waits for the Session a draft's
  // first turn creates; the prompt then links what the gateway accepted.
  const stageAttachments = useCallback(
    (sessionId: string, attachments: readonly CompleteAttachment[]) =>
      stageComposedAttachments(
        attachments,
        (staged) => client.stageAttachments(sessionId, staged),
        runtimeDictionaries[locale].attachmentLimits
      ),
    [client, locale]
  )
  const runtimeHook = useCallback(
    function useAosThreadRuntime() {
      const aui = useAui()
      const remoteId = useAuiState((state) => state.threadListItem.remoteId)
      const localId = useAuiState((state) => state.threadListItem.id)
      const metadataAgentId = useAuiState((state) => {
        const value = state.threadListItem.custom?.agentId
        return typeof value === "string" ? value : undefined
      })
      const draftAgentId = useSyncExternalStore(
        (listener) => drafts.subscribe(listener),
        () => (localId ? drafts.agentFor(localId) : undefined),
        () => undefined
      )
      const agentId = remoteId
        ? (threadList.agentFor(remoteId) ?? metadataAgentId)
        : (draftAgentId ?? metadataAgentId)
      const mediaAdapters = useMemo(() => {
        const scopeId = remoteId ?? localId
        return scopeId && agentId
          ? media.createAdapters(scopeId, {
              transcribe: (recording, signal) =>
                client.transcribeForAgent(agentId, recording, signal),
              synthesize: (text, signal) =>
                client.speakForAgent(agentId, text, signal),
              projectText: (text) => projectSpeechText(text, locale),
            })
          : undefined
      }, [agentId, localId, remoteId])
      // The thread list owns Session creation. A draft's first turn resolves
      // its Session there without naming the thread, which initializes on it
      // only once the turn is accepted; a refused one leaves the draft a draft.
      const resolveSessionId = useCallback(
        async () =>
          localId && drafts.agentFor(localId)
            ? threadList.draftSession(localId)
            : (await aui.threadListItem.initialize()).remoteId,
        [aui, localId]
      )
      const settleDraftTurn = useCallback(
        (accepted: boolean) => {
          if (localId) threadList.settleDraft(localId, accepted)
        },
        [localId]
      )
      const replaceDraftSession = useCallback(
        () => localId !== undefined && threadList.replaceDraftSession(localId),
        [localId]
      )
      const threadRuntime = useRef<AssistantRuntime | undefined>(undefined)
      const onComposerPrefill = useCallback((text: string) => {
        const thread = threadRuntime.current?.thread
        if (thread) applyComposerPrefill(thread, text)
      }, [])
      const runtime = useAcpRuntime({
        connection,
        approvals,
        interactions,
        sessionId: remoteId,
        agentId: agentId ?? "",
        // A locally-created draft has an Agent before it has a remote Session.
        isDisabled: !agentId,
        enableMessageQueue: Boolean(remoteId),
        adapters: { attachments, ...mediaAdapters },
        // The workspace client folds what the bound Session reports.
        subscribeSession: client.subscribeSession,
        resolveSessionId,
        settleDraftTurn,
        replaceDraftSession,
        stageAttachments,
        messageRewind: rewindSource,
        onComposerPrefill,
        describeRunError,
      })
      useEffect(() => {
        threadRuntime.current = runtime
      }, [runtime])
      return runtime
    },
    [
      approvals,
      attachments,
      client,
      connection,
      describeRunError,
      drafts,
      interactions,
      locale,
      media,
      stageAttachments,
      threadList,
    ]
  )
  const assistantRuntime = useRemoteThreadListRuntime({
    adapter: threadList,
    runtimeHook,
  })
  const createSessionDraft = useCallback(
    (agentId: string) =>
      createAosSessionDraft(assistantRuntime, drafts, agentId),
    [assistantRuntime, drafts]
  )
  const prepareNewSession = useCallback(
    (agentId: string) => drafts.prepare(agentId),
    [drafts]
  )
  // The registry holds only the shown draft's Session, and the spares of the
  // Agents shown last, so it hears every move, whichever way the workspace
  // makes it.
  useEffect(() => {
    const follow = () => {
      const state = assistantRuntime.threads.getState()
      drafts.follow(
        state.mainThreadId,
        mainSessionScope(state, threadList.agentFor)?.[1]
      )
    }
    follow()
    return assistantRuntime.threads.subscribe(follow)
  }, [assistantRuntime, drafts, threadList])
  const selectedScopeKey = useSyncExternalStore(
    assistantRuntime.threads.subscribe,
    () => {
      const scope = mainSessionScope(
        assistantRuntime.threads.getState(),
        threadList.agentFor
      )
      return scope ? JSON.stringify(scope) : undefined
    },
    () => undefined
  )
  const selectedScope = selectedScopeKey
    ? (JSON.parse(selectedScopeKey) as [string, string])
    : undefined
  const selectedSessionId = selectedScope?.[0]
  useEffect(() => {
    if (!selectedSessionId) return
    const selectedItem = Object.values(
      assistantRuntime.threads.getState().threadItems
    ).find(
      (candidate) =>
        (candidate.remoteId ?? candidate.externalId) === selectedSessionId
    )
    if (!selectedItem) return
    // Only a draft may hold a title it has not read yet; any Session re-reads
    // one the provider changes or invalidates.
    const isDraft = drafts.agentFor(selectedItem.id) !== undefined
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    let refreshing = false
    let refreshAgain = false

    const refreshTitle = async () => {
      if (!active) return
      if (refreshing) {
        refreshAgain = true
        return
      }
      refreshing = true
      try {
        do {
          refreshAgain = false
          const state = assistantRuntime.threads.getState()
          const item = Object.values(state.threadItems).find(
            (candidate) =>
              (candidate.remoteId ?? candidate.externalId) === selectedSessionId
          )
          if (!item) return
          await assistantRuntime.threads.getItemById(item.id).generateTitle()
        } while (active && refreshAgain)
      } catch {
        // The next native invalidation retries the authoritative title read.
      } finally {
        refreshing = false
      }
    }

    const scheduleRefresh = () => {
      if (timer !== undefined) clearTimeout(timer)
      timer = setTimeout(() => {
        timer = undefined
        refreshTitle().catch((err: unknown) =>
          compositionLog().warn({ err }, "session.title_refresh_failed")
        )
      }, SESSION_TITLE_REFRESH_DEBOUNCE_MS)
    }
    const unsubscribe = client.subscribeSessionInvalidation(
      selectedSessionId,
      scheduleRefresh
    )
    if (isDraft) scheduleRefresh()
    return () => {
      active = false
      if (timer !== undefined) clearTimeout(timer)
      unsubscribe()
    }
  }, [assistantRuntime, client, drafts, selectedSessionId])
  const selectedDraftKey = useSyncExternalStore(
    (listener) => {
      const unsubscribeDrafts = drafts.subscribe(listener)
      const unsubscribeThreads = assistantRuntime.threads.subscribe(listener)
      return () => {
        unsubscribeDrafts()
        unsubscribeThreads()
      }
    },
    () => {
      const state = assistantRuntime.threads.getState()
      const item = state.threadItems[state.mainThreadId]
      const agentId =
        item && !item.remoteId && !item.externalId
          ? drafts.agentFor(item.id)
          : undefined
      return item && agentId ? JSON.stringify([item.id, agentId]) : undefined
    },
    () => undefined
  )
  const selectedDraft = selectedDraftKey
    ? (JSON.parse(selectedDraftKey) as [string, string])
    : undefined
  const selectedDraftId = selectedDraft?.[0]
  const mediaScopeId = selectedSessionId ?? selectedDraftId
  const draftSessionId = useSyncExternalStore(
    useCallback((listener: () => void) => drafts.subscribe(listener), [drafts]),
    () => (selectedDraftId ? drafts.sessionFor(selectedDraftId) : undefined),
    () => undefined
  )
  // Capabilities, config options, and usage are absent until the bound Session
  // reports them, so the composer reads the selected Session's projection, or
  // on a draft its backing Session's. Everything else that names the selected
  // Session leaves a draft's alone, so the draft still looks like one.
  const composerSessionId = selectedSessionId ?? draftSessionId
  const capabilities = useAosSessionCapabilities(client, composerSessionId)
  const selectedSessionStatus = useSyncExternalStore(
    useCallback(
      (listener) =>
        selectedSessionId
          ? client.subscribeSessionStatus(selectedSessionId, listener)
          : () => undefined,
      [client, selectedSessionId]
    ),
    () =>
      selectedSessionId ? client.sessionStatus(selectedSessionId) : "unknown",
    () => "unknown"
  )
  const selectedSessionState = useSyncExternalStore(
    useCallback(
      (listener) => {
        if (!selectedSessionId) return () => undefined
        const agentId = client.knownAgentIdOf(selectedSessionId)
        return connection.subscribe(selectedSessionId, {
          ...(agentId === undefined ? {} : { agentId }),
          state: listener,
        })
      },
      [client, connection, selectedSessionId]
    ),
    () =>
      selectedSessionId === undefined
        ? undefined
        : connection.sessionState(selectedSessionId),
    () => undefined
  )
  const sessionStatus = useSessionNotice(
    connection,
    selectedSessionId,
    selectedSessionState
  )
  // A model or effort written on a draft's Session keeps that Session out of
  // the next New session; the write itself goes through unchanged.
  const composerClient = useMemo(
    () => ({
      ...client,
      updateModel: (
        sessionId: string,
        patch: Parameters<typeof client.updateModel>[1]
      ) => {
        drafts.markConfigured(sessionId)
        return client.updateModel(sessionId, patch)
      },
    }),
    [client, drafts]
  )
  const composer = useAosComposerFeatures(
    composerClient,
    config.composerFeatures,
    composerSessionId,
    capabilities
  )
  // ACP's own capability says the gateway forks, which it tells an operator
  // alone; the handshake settles it before the connection is ready.
  const forks = useSyncExternalStore(
    connection.subscribeStatus,
    () => connection.capabilities?.session?.fork != null,
    () => false
  )
  const forkSession = useMemo(
    () =>
      forks
        ? (sessionId: string) => connection.forkSession(sessionId)
        : undefined,
    [connection, forks]
  )
  const sideQuestion = useMemo(
    () =>
      forks
        ? createSideQuestions({
            connection,
            markSessionRead: client.markSessionRead,
          })
        : undefined,
    [client, connection, forks]
  )
  // No thread holds the Session, and the gateway takes a prompt only of a
  // Session this connection has opened. The turn holds it through admission,
  // then lets go: the client parts it after its grace, which leaves the
  // Session's work running (only `closeSession` would stop it). No projector
  // listens, so nothing shows the echo and no tab or row follows. It renders
  // nothing, so it opens without a replay of the Session's history.
  const startTurn = useCallback(
    async (sessionId: string, text: string) => {
      const agentId = client.knownAgentIdOf(sessionId)
      const leave = connection.subscribe(
        sessionId,
        agentId === undefined ? {} : { agentId },
        { replay: false }
      )
      try {
        await connection.prompt(sessionId, [{ type: "text", text }], {
          clientId: crypto.randomUUID(),
        })
      } finally {
        leave()
      }
    },
    [client, connection]
  )
  const capabilitiesReady = capabilities !== undefined
  const transcriptionAvailable =
    capabilities?.content.transcription.status === "available"
  const speechAvailable = capabilities?.content.speech.status === "available"
  useEffect(() => {
    media.setScope(mediaScopeId)
    media.setSafelyIdle(
      Boolean(selectedDraftId) ||
        (Boolean(selectedSessionId) && selectedSessionStatus === "idle")
    )
    if (selectedDraftId) {
      media.setAvailability(selectedDraftId, {
        transcription: "unverified",
        speech: "unverified",
      })
      return
    }
    if (!selectedSessionId || !capabilitiesReady) return
    media.setAvailability(selectedSessionId, {
      transcription: transcriptionAvailable ? "unverified" : "unavailable",
      speech: speechAvailable ? "unverified" : "unavailable",
    })
  }, [
    capabilitiesReady,
    media,
    mediaScopeId,
    selectedDraftId,
    selectedSessionId,
    selectedSessionStatus,
    speechAvailable,
    transcriptionAvailable,
  ])

  if (wireMismatch)
    return (
      <Suspense fallback={null}>
        <UpdateAppScreen
          older={wireMismatch}
          locale={locale}
          dictionary={runtimeDictionaries[locale]}
        />
      </Suspense>
    )
  return children({
    assistantRuntime,
    workspace: client,
    createSessionDraft,
    prepareNewSession,
    ...(forkSession ? { forkSession } : {}),
    ...(sideQuestion ? { sideQuestion } : {}),
    startTurn,
    interactions,
    artifacts: { resolver: artifacts },
    mcpApps,
    composer,
    // A draft rewinds nothing, even once its first message is on the way.
    messageRewind: sessionMessageRewind(
      selectedSessionId ? capabilities?.interactions.rewind : undefined
    ),
    media,
    activityCoverage: "workspace",
    push,
    connectionStatus,
    sessionStatus,
    ...(tailnet ? { tailnet } : {}),
  })
}

export function AosRuntimeProvider(props: RuntimeAdapterProps<"aos">) {
  return <ReadyAosRuntimeProvider {...props} />
}

export const runtimeAdapter: RuntimeAdapterDefinition<"aos"> = {
  mode: "aos",
  Provider: AosRuntimeProvider,
}
