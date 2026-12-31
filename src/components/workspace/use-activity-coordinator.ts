"use client"

import type { ActivityRecord } from "@/lib/notifications/activity"
import { categoryOf } from "@/lib/notifications/category"
import type { ActivityContext } from "@/lib/notifications/policy"
import {
  defaultBrowserPreferences,
  getActivityPolicy,
  isSelectionExposed,
  shouldChime,
} from "@/lib/notifications/policy"
import { isSessionUnread } from "@/lib/workspace-view-model"
import {
  attentionLevel,
  bellSessions,
  railSessions,
  type AttentionLevel,
} from "@/lib/attention-level"
import { ActivityStore } from "@/lib/notifications/store"
import {
  buildInbox,
  type Inbox,
  type InboxRow,
  type ReadyAgent,
} from "@/lib/notifications/inbox"
import { isRosterAgent } from "@/runtime-adapters/agent-identity"
import { isDraftAgentId } from "@/runtime-adapters/draft-agents"
import { activityEventSchema } from "@/lib/notifications/activity"
import {
  BrowserActivityCoordinator,
  type ActivityBrowserPlatform,
} from "@/lib/notifications/browser-coordinator"
import {
  createActivityBrowserPlatform,
  createBrowserNotificationPort,
} from "@/lib/notifications/browser-platform"
import type { BrowserNotificationPort } from "@/lib/notifications/browser-port"
import {
  createActivitySoundPort,
  type ActivitySoundPort,
} from "@/lib/notifications/sound"
import type { PushCategory } from "@harness-gw/sdk/protocol"
import type {
  PushOpenTarget,
  PushSubscriptionManager,
} from "@/lib/notifications/push-subscription"
import {
  createHeartbeat,
  createIdleTracker,
  type IdleTracker,
} from "@/lib/notifications/presence"
import type { Locale } from "@/lib/i18n/config"
import type { BrowserSettingsView } from "./activity"
import { useInstallPrompt } from "./use-install-prompt"
import { currentHost } from "@/host"
import { useStableHandlers } from "@/hooks/use-stable-handlers"
import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react"
import { sameData } from "@/lib/utils"
import type {
  SessionMetadata,
  WorkspaceAdapter,
} from "@/runtime-adapters/contracts"

export type ActivityItem = ActivityRecord & {
  agentName?: string
  sessionTitle?: string
  available: boolean
}
/** What newly arrived elsewhere: the Agent to name, and how many more. */
export type ActivityNoticeState = {
  category: PushCategory
  agentName?: string | undefined
  more: number
}
/** The bell and the sound each go once in this long, however many Sessions call. */
const BURST_MS = 3000
/** Runs at most once per burst. */
function oncePerBurst(run: () => void) {
  let ranAt = -Infinity
  return () => {
    const at = performance.now()
    if (at - ranAt < BURST_MS) return
    ranAt = at
    run()
  }
}
/**
 * The newest arrival leads, and one that needs the operator leads a finished
 * run. The rest are counted by Session, and only those of the same weight.
 */
function noticeOf(
  arrivals: readonly ActivityRecord[],
  agents: readonly ActivityAgent[]
): ActivityNoticeState | null {
  const bySession = new Map(
    arrivals.map((record) => [
      record.sessionId,
      { ...record, category: categoryOf(record.type) ?? "completion" },
    ])
  )
  const latest = [...bySession.values()]
  const urgent = latest.filter(({ category }) => category !== "completion")
  const shown = urgent.length ? urgent : latest
  const lead = shown.at(-1)
  return lead
    ? {
        category: lead.category,
        agentName: agents.find(({ id }) => id === lead.agentId)?.name,
        more: shown.length - 1,
      }
    : null
}
export type ActivityView = {
  items: ActivityItem[]
  /**
   * What the rail's Sessions hold for the operator: unread ones, including
   * open attention requests, and the most urgent state among them.
   */
  attention: AttentionLevel
  /** Counts the bell's rings, each one a Session that newly waits elsewhere. */
  ring: number
  /** The counted Sessions, one row each: the Activity drawer's contents. */
  inbox: Inbox
  /** The workspace clock the inbox's times are relative to. */
  readNow: () => Date
  notice: ActivityNoticeState | null
  error: boolean
  supported: boolean
  openActivity: (id: string) => Promise<boolean>
  /**
   * Opens a row's Session once the provider confirms the Agent still owns it,
   * or a ready row's new Agent.
   */
  openRow: (row: InboxRow) => Promise<boolean>
  markRowRead: (row: InboxRow) => void
  markAllRead: () => void
  dismissNotice: () => void
}
/** A navigable Agent: a rail row or a draft, or one the rail hides. */
export type ActivityAgent = {
  id: string
  name: string
  description?: string
  avatar?: string
  role?: "creator"
  visibility?: "visible" | "hidden"
  muted?: true
}
type Options = {
  workspace: WorkspaceAdapter
  agents: readonly ActivityAgent[]
  sessions: readonly SessionMetadata[]
  titles: ReadonlyMap<string, string>
  selection: ActivityContext["selection"]
  conversationExposed?: boolean
  quietSessionIds?: ReadonlySet<string>
  /** Push notifications are authored on the gateway, in the device's language. */
  locale: Locale
  readNow: () => Date
  onOpenTarget: (agentId: string, sessionId: string) => Promise<void>
  /** Opens an Agent the creator just made, which owns no Session yet. */
  onOpenAgent: (agentId: string) => Promise<void>
  /**
   * An open that fails is that action's failure, reported where every other
   * workspace action's is; it never marks Activity itself as interrupted.
   */
  onActionError: (error: unknown) => void
  browser?: {
    port?: BrowserNotificationPort
    platform?: ActivityBrowserPlatform
    sound?: ActivitySoundPort
    /** Present only where a provider can subscribe this device to Web Push. */
    push?: PushSubscriptionManager
  }
}
/**
 * Runs a provider call whose failure the workspace outlives. It lives outside
 * the hook because React Compiler cannot compile optional chaining inside `try`.
 */
function ignoreFailure(action: () => void) {
  try {
    action()
  } catch {
    /* A provider that cannot accept the call keeps the workspace usable. */
  }
}

/**
 * State re-read from a store on every focus change and activity event. The
 * setter keeps the value it has when the re-read carries the same data, so an
 * unchanged read does not re-render the workspace.
 */
function useDataState<Value>(initial: Value) {
  const [value, setValue] = useState(initial)
  const setData = useCallback(
    (next: Value) =>
      setValue((previous) => (sameData(previous, next) ? previous : next)),
    []
  )
  return [value, setData] as const
}

export function useActivityCoordinator(
  options: Options
): ActivityView & { browserSettings: Omit<BrowserSettingsView, "coverage"> } {
  const { workspace, selection } = options
  const current = useRef(options)
  useEffect(() => {
    current.current = options
  })
  const storeRef = useRef<ActivityStore | null>(null)
  const browserRef = useRef<BrowserActivityCoordinator | null>(null)
  const openRef = useRef<(id: string) => Promise<boolean>>(async () => false)
  const syncPushRef = useRef<() => void>(() => {})
  const [browserState, setBrowserState] = useDataState<
    Pick<BrowserSettingsView, "status" | "preferences" | "ask" | "pushActive">
  >({
    status: "not-configured",
    preferences: { ...defaultBrowserPreferences },
    ask: false,
    pushActive: false,
  })
  const [pushStatus, setPushStatus] =
    useState<BrowserSettingsView["push"]>("not-configured")
  const install = useInstallPrompt()
  // The ask has to know it can only point at the Home Screen, and the
  // coordinator outlives the renders that carry the hint.
  const installFirstRef = useRef(install.iosInstallHint)
  useEffect(() => {
    installFirstRef.current = install.iosInstallHint
  })
  const validateOwnerRef = useRef<
    (sessionId: string, revalidate?: boolean) => Promise<string | undefined>
  >(async () => undefined)
  const [records, setRecords] = useDataState<ActivityRecord[]>([])
  /** Agents the creator made since this tab loaded, until the operator acts. */
  const [ready, setReady] = useState<readonly ReadyAgent[]>([])
  /** The arrivals the notice tells of, oldest first. */
  const [notice, setNotice] = useState<readonly string[] | null>(null)
  const [ring, setRing] = useState(0)
  const reported = useRef<
    { sessionId: string | null; foreground: boolean; idle: boolean } | undefined
  >(undefined)
  const idleRef = useRef<IdleTracker | null>(null)
  const [error, setError] = useState(false)
  const [unavailableIds, setUnavailableIds] = useState<ReadonlySet<string>>(
    new Set()
  )

  const context = (): ActivityContext => ({
    selection: current.current.selection,
    conversationExposed: current.current.conversationExposed,
    pageVisible: document.visibilityState === "visible",
    pageFocused: document.hasFocus(),
    quietAgentIds: new Set(
      current.current.agents.filter(({ muted }) => muted).map(({ id }) => id)
    ),
    quietSessionIds: current.current.quietSessionIds,
  })
  /**
   * The gateway owns read state, so the browser only reports what is exposed, and
   * it decides which devices still need a push from the presence reported with
   * it. A repeat carries the same values, which is what keeps presence fresh.
   */
  const reportPresence = useEffectEvent((repeat = false) => {
    const state = context()
    const exposed = isSelectionExposed(state)
      ? (state.selection?.sessionId ?? null)
      : null
    const foreground = state.pageVisible && state.pageFocused
    // Only a foreground connection can be attended, so a hidden one is not idle.
    const idle = foreground && (idleRef.current?.idle() ?? false)
    const last = reported.current
    if (
      !repeat &&
      last?.sessionId === exposed &&
      last.foreground === foreground &&
      last.idle === idle
    )
      return
    reported.current = { sessionId: exposed, foreground, idle }
    current.current.workspace.reportFocus?.(exposed, { foreground, idle })
  })
  const refresh = useEffectEvent(() => {
    reportPresence()
    const store = storeRef.current
    if (!store) return
    const state = context()
    const nextRecords = store.records()
    setRecords(nextRecords)
    browserRef.current?.publish()
    if (
      !state.pageVisible ||
      !state.pageFocused ||
      !nextRecords.some((record) => !record.read && !record.resolved)
    ) {
      setNotice(null)
    }
  })

  useEffect(() => {
    let active = true
    const verifiedOwners = new Map<string, string>()
    const snapshotOwner = (sessionId: string) =>
      current.current.sessions.find(
        (session) => session.sessionId === sessionId
      )?.agentId
    const owner = (sessionId: string) =>
      snapshotOwner(sessionId) ?? verifiedOwners.get(sessionId)
    async function validateOwner(sessionId: string, revalidate = false) {
      const knownOwner = snapshotOwner(sessionId)
      if (knownOwner !== undefined && !revalidate) return knownOwner
      const metadata = await workspace.getSessionMetadata([sessionId])
      if (!active) return undefined
      const providerOwner = metadata.find(
        (session) => session.sessionId === sessionId
      )?.agentId
      if (providerOwner === undefined) {
        verifiedOwners.delete(sessionId)
        if (revalidate || snapshotOwner(sessionId) === undefined) {
          const stale = store
            .records()
            .filter((record) => record.sessionId === sessionId)
          for (const record of stale) store.markUnavailable(record.id)
          if (stale.length) {
            setUnavailableIds(
              (previous) =>
                new Set([...previous, ...stale.map((record) => record.id)])
            )
            setRecords(store.records())
          }
        }
      } else verifiedOwners.set(sessionId, providerOwner)
      // A newer authoritative snapshot supersedes an in-flight event lookup.
      if (!revalidate) return snapshotOwner(sessionId) ?? providerOwner
      const latestOwner = snapshotOwner(sessionId)
      return latestOwner !== undefined && latestOwner !== providerOwner
        ? undefined
        : providerOwner
    }
    validateOwnerRef.current = validateOwner
    const store = new ActivityStore({
      now: () => current.current.readNow().getTime(),
      getThreadOwner: owner,
      getSessions: () => current.current.sessions,
    })
    storeRef.current = store
    const browserOptions = current.current.browser
    const sound = browserOptions
      ? (browserOptions.sound ?? createActivitySoundPort())
      : null
    const push = browserOptions?.push
    const browser = browserOptions
      ? new BrowserActivityCoordinator({
          store,
          port: browserOptions.port ?? createBrowserNotificationPort(),
          platform: browserOptions.platform ?? createActivityBrowserPlatform(),
          now: () => current.current.readNow().getTime(),
          context,
          locale: () => current.current.locale,
          names: () => ({
            agents: current.current.agents,
            titles: current.current.titles,
          }),
          open: (id) => openRef.current(id),
          // A subscribed device leaves the OS alerts to push.
          ...(push ? { push } : {}),
          installFirst: () => installFirstRef.current,
          onChange: () =>
            queueMicrotask(() => {
              if (!active) return
              setRecords(store.records())
              if (browser) setBrowserState(browser.settings())
              syncPush()
            }),
        })
      : null
    browserRef.current = browser
    // Preferences, permission, and locale are what the gateway has to be told.
    let pushQueue = Promise.resolve()
    function syncPush() {
      if (!push || !browser) return
      pushQueue = pushQueue.then(async () => {
        if (!active || !browser) return
        const { status, preferences } = browser.settings()
        await push.sync({
          permission: status,
          preferences,
          locale: current.current.locale,
        })
      })
    }
    syncPushRef.current = syncPush
    /** A notification click routes through the same ownership check as Activity. */
    async function openPushed(target?: PushOpenTarget) {
      // Without ids the worker already focused this tab and nothing more is owed.
      if (!target) return
      // A promise `catch`, not `try`: React Compiler cannot compile the
      // conditionals inside a `try` yet.
      await (async () => {
        const validated = await validateOwner(target.sessionId, true)
        if (!active || validated !== target.agentId) return
        await current.current.onOpenTarget(target.agentId, target.sessionId)
        if (!active) return
        void Promise.resolve(
          current.current.workspace.markSessionRead?.(target.sessionId)
        ).catch(() => {})
        setRecords(store.records())
        setNotice(null)
      })().catch((reason: unknown) => {
        if (active) current.current.onActionError(reason)
      })
    }
    const stopPushListening = push?.listen({
      onChange: () =>
        queueMicrotask(() => {
          if (!active) return
          setPushStatus(push.status())
          // Whether this device still holds a subscription is part of what the
          // settings panel promises, so it cannot wait for the next arrival.
          if (browser) setBrowserState(browser.settings())
        }),
      onOpen: (target) => void openPushed(target),
    })
    browser?.start()
    if (push && browser)
      void push.prepare(browser.settings().status).then(() => {
        if (!active) return
        setPushStatus(push.status())
        syncPush()
      })
    queueMicrotask(() => {
      if (!active) return
      setRecords(store.records())
      setNotice(null)
      setError(false)
      setUnavailableIds(new Set())
    })
    /**
     * One chain per Session keeps its events in arrival order, so an owner
     * lookup that never settles holds back only its own Session's Activity.
     */
    const queues = new Map<string, Promise<void>>()
    let unsubscribe: (() => void) | undefined
    /** Only the creator's own Session, or a draft of it, reports creations. */
    const createdBy = (owner: string | undefined) =>
      owner !== undefined &&
      (isDraftAgentId(owner) ||
        current.current.agents.some(
          ({ id, role }) => id === owner && role === "creator"
        ))
    const ringBell = oncePerBurst(() => setRing((count) => count + 1))
    const chime = oncePerBurst(() => sound?.play())
    function ingest(input: unknown) {
      const parsed = activityEventSchema.safeParse(input)
      if (!parsed.success) return
      const event = parsed.data
      const queued = (queues.get(event.sessionId) ?? Promise.resolve())
        .then(async () => {
          if (!active) return
          const validatedOwner = await validateOwner(event.sessionId)
          if (!active) return
          // A new Agent owns no Session yet, so its creator's Session reports
          // it; a report from any other Session is forged and ignored.
          if (event.type === "agent-ready") {
            if (createdBy(validatedOwner)) {
              const { agentId, sessionId, occurredAt } = event
              setReady((previous) =>
                previous.some((entry) => entry.agentId === agentId)
                  ? previous
                  : [...previous, { agentId, sessionId, occurredAt }]
              )
            }
            return
          }
          if (validatedOwner !== event.agentId) return
          const state = context()
          // A start is bookkeeping the store drops, but it is the proof the
          // operator is watching this Session work.
          if (event.type === "turn-started") browser?.noteTurnStarted(event)
          const arrival = store.ingest(event)
          browser?.publish(arrival)
          setRecords(store.records())
          setError(false)
          if (arrival) {
            const preferences =
              browser?.settings().preferences ?? defaultBrowserPreferences
            // In-app notice excludes the Session on screen and anything re-sent
            // on connect, so the bell never rings for a wait already seen.
            if (
              getActivityPolicy(arrival, state, preferences, "unsupported")
                .inAppNotice
            ) {
              setNotice((previous) => [...(previous ?? []), arrival.id])
              if (arrival.type === "attention-requested") ringBell()
            }
            if (shouldChime(arrival, state, preferences)) chime()
          }
        })
        .catch(() => {
          if (active) setError(true)
        })
      queues.set(event.sessionId, queued)
      // A drained chain leaves nothing behind.
      void queued.then(() => {
        if (queues.get(event.sessionId) === queued)
          queues.delete(event.sessionId)
      })
    }
    // Outside `try`: React Compiler cannot compile optional chaining there.
    const subscribe = () =>
      workspace.subscribeActivity?.(ingest, () => {
        queueMicrotask(() => {
          if (active) setError(true)
        })
      })
    try {
      unsubscribe = subscribe()
    } catch {
      queueMicrotask(() => {
        if (active) setError(true)
      })
    }
    // An attended tab holds this device's pushes back, so going idle and staying
    // present are both reports the gateway has to hear. The tracker listens to
    // `focus` first, so a return to the window is attended before it is reported.
    const idleTracker = createIdleTracker({ target: window })
    idleRef.current = idleTracker
    const stopWatchingIdle = idleTracker.subscribe(() => reportPresence())
    const onFocus = () => {
      browser?.recheckPermission()
      refresh()
    }
    window.addEventListener("focus", onFocus)
    window.addEventListener("blur", refresh)
    document.addEventListener("visibilitychange", refresh)
    const heartbeat = createHeartbeat({
      active: () =>
        document.visibilityState === "visible" && document.hasFocus(),
      tick: () => reportPresence(true),
    })
    return () => {
      active = false
      reported.current = undefined
      // A provider that cannot accept the report keeps the workspace usable.
      ignoreFailure(() =>
        workspace.reportFocus?.(null, { foreground: false, idle: false })
      )
      heartbeat.stop()
      stopWatchingIdle()
      idleTracker.stop()
      if (idleRef.current === idleTracker) idleRef.current = null
      browser?.stop()
      sound?.stop()
      stopPushListening?.()
      if (syncPushRef.current === syncPush) syncPushRef.current = () => {}
      if (browserRef.current === browser) browserRef.current = null
      if (storeRef.current === store) storeRef.current = null
      window.removeEventListener("focus", onFocus)
      window.removeEventListener("blur", refresh)
      document.removeEventListener("visibilitychange", refresh)
      // Subscription teardown cannot break the workspace.
      ignoreFailure(() => unsubscribe?.())
    }
  }, [setBrowserState, setRecords, workspace])

  useEffect(() => {
    refresh()
  }, [
    selection?.agentId,
    selection?.sessionId,
    options.sessions,
    options.conversationExposed,
    records.length,
  ])
  useEffect(() => {
    if (!notice) return
    const timeout = window.setTimeout(() => setNotice(null), 8000)
    return () => window.clearTimeout(timeout)
  }, [notice])
  // The gateway authors push bodies, so a language change is a registration change.
  useEffect(() => {
    syncPushRef.current()
  }, [options.locale])

  const rail = railSessions(options.agents, options.sessions)
  const forgetReady = (agentId: string) =>
    setReady((previous) =>
      previous.filter((entry) => entry.agentId !== agentId)
    )
  // The inbox lists a muted Agent's Sessions; the bell counts none of them.
  const attention = attentionLevel(
    bellSessions(options.agents, options.sessions)
  )
  /**
   * Reading a Session is a provider write; the browser never stores it. A
   * write that fails leaves the Session unread, which the provider still
   * reports, so it is no Activity failure.
   */
  const markSessionsRead = (sessionIds: readonly string[]) => {
    void Promise.all(
      sessionIds.map((sessionId) =>
        current.current.workspace.markSessionRead?.(sessionId)
      )
    ).catch(() => {})
  }
  // One identity per method, so a render that changes no Activity data hands
  // the bell, the panel, and the settings the same object.
  const actions = useStableHandlers({
    async openActivity(id: string) {
      const store = storeRef.current
      const record = store?.records().find((item) => item.id === id)
      if (!record || !store) return false
      // A promise `catch`, not `try`: React Compiler cannot compile the
      // conditionals inside a `try` yet.
      return (async () => {
        const validatedOwner = await validateOwnerRef.current(
          record.sessionId,
          true
        )
        if (storeRef.current !== store) return false
        if (
          !current.current.agents.some(({ id }) => id === record.agentId) ||
          validatedOwner !== record.agentId
        ) {
          setUnavailableIds((previous) => new Set([...previous, id]))
          store.markUnavailable(id)
          setRecords(store.records())
          browserRef.current?.publish()
          return false
        }
        await current.current.onOpenTarget(record.agentId, record.sessionId)
        if (storeRef.current !== store) return false
        markSessionsRead([record.sessionId])
        setUnavailableIds(
          (previous) =>
            new Set([...previous].filter((entryId) => entryId !== id))
        )
        setRecords(store.records())
        browserRef.current?.publish()
        setNotice(null)
        return true
      })().catch((reason: unknown) => {
        current.current.onActionError(reason)
        return false
      })
    },
    async openRow(row: InboxRow) {
      const { agentId, sessionId } = row
      if (row.state === "ready") {
        const agent = current.current.agents.find(({ id }) => id === agentId)
        if (!agent || !isRosterAgent(agent)) return false
        return current.current.onOpenAgent(agentId).then(
          () => {
            forgetReady(agentId)
            setNotice(null)
            return true
          },
          (reason: unknown) => {
            current.current.onActionError(reason)
            return false
          }
        )
      }
      const store = storeRef.current
      if (!store) return false
      // A promise `catch`, not `try`: React Compiler cannot compile the
      // conditionals inside a `try` yet.
      return (async () => {
        // A draft is this browser's projection of a creator Session, so the
        // snapshot that projected it is the only owner it has.
        const owner = isDraftAgentId(agentId)
          ? current.current.sessions.find(
              (session) => session.sessionId === sessionId
            )?.agentId
          : await validateOwnerRef.current(sessionId, true)
        if (storeRef.current !== store) return false
        if (
          !current.current.agents.some(({ id }) => id === agentId) ||
          owner !== agentId
        )
          return false
        await current.current.onOpenTarget(agentId, sessionId)
        if (storeRef.current !== store) return false
        markSessionsRead([sessionId])
        setNotice(null)
        return true
      })().catch((reason: unknown) => {
        current.current.onActionError(reason)
        return false
      })
    },
    markRowRead(row: InboxRow) {
      if (row.state === "ready") forgetReady(row.agentId)
      else markSessionsRead([row.sessionId])
    },
    markAllRead() {
      // Exactly the inbox's unread rows, a muted Agent's among them; a hidden
      // Agent's Session is never touched, and only answering clears a wait.
      markSessionsRead(
        railSessions(current.current.agents, current.current.sessions)
          .filter(
            ({ unread, status }) =>
              unread === true && status !== "waiting-for-input"
          )
          .map(({ sessionId }) => sessionId)
      )
      setReady([])
      setNotice(null)
    },
    dismissNotice() {
      setNotice(null)
    },
    onEnabledChange(enabled: boolean) {
      void browserRef.current?.setEnabled(enabled)
    },
    onCategoryChange(
      category: Parameters<BrowserSettingsView["onCategoryChange"]>[0],
      enabled: boolean
    ) {
      browserRef.current?.setCategory(category, enabled)
    },
    onSoundChange(enabled: boolean) {
      browserRef.current?.setSound(enabled)
    },
    onAcceptAsk() {
      void browserRef.current?.acceptAsk()
    },
    onDeclineAsk() {
      browserRef.current?.declineAsk()
    },
  })
  const view: ActivityView = {
    items: records.map((record) => ({
      ...record,
      agentName: options.agents.find(({ id }) => id === record.agentId)?.name,
      sessionTitle: options.titles.get(record.sessionId),
      available:
        !unavailableIds.has(record.id) &&
        options.agents.some(({ id }) => id === record.agentId) &&
        !options.sessions.some(
          (session) =>
            session.sessionId === record.sessionId &&
            session.agentId !== record.agentId
        ),
    })),
    attention,
    ring,
    inbox: buildInbox({
      sessions: rail.filter(isSessionUnread),
      records,
      ready,
      // Only an Agent the rail lists can be opened, so only it gets a row.
      agents: options.agents.filter(isRosterAgent),
      titles: options.titles,
      quietSessionIds: options.quietSessionIds,
    }),
    readNow: options.readNow,
    // One answered or read meanwhile has nothing left to tell.
    notice: noticeOf(
      (notice ?? []).flatMap(
        (id) =>
          records.find(
            (record) => record.id === id && !record.read && !record.resolved
          ) ?? []
      ),
      options.agents
    ),
    error,
    supported: !!workspace.subscribeActivity,
    openActivity: actions.openActivity,
    openRow: actions.openRow,
    markRowRead: actions.markRowRead,
    markAllRead: actions.markAllRead,
    dismissNotice: actions.dismissNotice,
  }
  useEffect(() => {
    openRef.current = actions.openActivity
  })
  return {
    ...view,
    browserSettings: {
      ...browserState,
      // The app turns notifications on from Settings, so it does not ask.
      ask: browserState.ask && currentHost().kind !== "app",
      push: pushStatus,
      installable: install.installable,
      iosInstallHint: install.iosInstallHint,
      onInstall: install.install,
      onEnabledChange: actions.onEnabledChange,
      onCategoryChange: actions.onCategoryChange,
      onSoundChange: actions.onSoundChange,
      onAcceptAsk: actions.onAcceptAsk,
      onDeclineAsk: actions.onDeclineAsk,
    },
  }
}
