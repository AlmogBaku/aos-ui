import { ExportedMessageRepository } from "@assistant-ui/core"
import type { AssistantRuntime } from "@assistant-ui/react"
import {
  AcpConnectionClosedError,
  SILENT_LOGGER,
  type Logger,
} from "@harness-gw/sdk"
import { HGW_JSONRPC_ERRORS } from "@harness-gw/sdk/protocol"

import { isRecord } from "./acp/projector-messages"

/** How a draft's backing Session is made, held, and ended. */
export type DraftSessionHost = {
  create(agentId: string): Promise<{ sessionId: string }>
  /**
   * Holds the Session, so it outlives the client's grace, until the returned
   * release. `gone` hears that its provider no longer has it, and `state` the
   * run state each of its `state_update`s reports.
   */
  hold(
    sessionId: string,
    events: { gone(): void; state(state: string): void }
  ): () => void
  /** Ends a Session nothing will prompt. */
  close(sessionId: string): void
  /** Whether the Agent keeps a spare Session ready while it is on screen. */
  spares(agentId: string): boolean
  /** Hears the gateway connection come back after it dropped. */
  recovered(listener: () => void): () => void
}

/**
 * Whether a create failed for now rather than for good: the gateway names the
 * runtime temporarily unavailable, by its JSON-RPC code or its error's code,
 * or the connection closed under the request. Anything else is a refusal.
 */
function isTemporary(error: unknown) {
  return (
    error instanceof AcpConnectionClosedError ||
    (isRecord(error) &&
      (error.code === HGW_JSONRPC_ERRORS.temporarilyUnavailable ||
        (isRecord(error.data) &&
          error.data.code === "temporarily_unavailable")))
  )
}

/** Whether the tab is shown, and a way to hear it change. */
type TabVisibility = {
  visible(): boolean
  subscribe(listener: () => void): () => void
}

const documentVisibility: TabVisibility = {
  visible: () => globalThis.document?.visibilityState !== "hidden",
  subscribe(listener) {
    const document = globalThis.document
    if (!document) return () => undefined
    document.addEventListener("visibilitychange", listener)
    return () => document.removeEventListener("visibilitychange", listener)
  },
}

/** A Session created ahead of the draft that will use it. */
type Backing = {
  readonly agentId: string
  /** The Session, or undefined once its create has failed. */
  readonly session: Promise<string | undefined>
  sessionId?: string
  /** When its create answered, which is how old its models and commands are. */
  readyAt?: number
  failed: boolean
  release?: () => void
  /** The draft's first message took the Session, so its thread owns it. */
  claimed: boolean
  /** Let go of: a Session its create answers with afterwards is not held. */
  dropped: boolean
  /** Sessions this opening of the draft, or this spare, has lost and replaced. */
  replaced: number
  /** A turn has run in the Session since its draft's first message took it. */
  ran: boolean
  /** That first turn has ended, so the draft no longer holds back a spare. */
  ended: boolean
  /** Creates of the draft's Session that failed for now, before this one. */
  attempts: number
  /** The draft's next try after a create that failed for now. */
  retry?: ReturnType<typeof setTimeout>
}

/** A draft or a spare recreates a lost Session at most this often. */
const MAX_REPLACEMENTS = 1

/**
 * A spare older than this is replaced, so New session offers the models,
 * commands, and tools the runtime has gained since. Ten minutes costs a visible
 * tab about six background creates an hour, and a model or skill added to the
 * runtime reaches New session within minutes rather than after a reload.
 */
const SPARE_MAX_AGE_MS = 10 * 60_000

/**
 * How often a visible tab checks its spare's age, and the first wait after an
 * Agent's spare create fails. A check only compares a timestamp, so a minute
 * costs nothing and keeps a spare at most a minute past its age.
 */
const SPARE_CHECK_MS = 60_000

/**
 * The first wait before a create that failed for now is tried again, doubling
 * to at most `TEMPORARY_RETRY_MAX_MS`: a runtime restart takes seconds, so the
 * picker returns soon after it, and a longer outage costs a create every half
 * minute while a draft waits on it.
 */
const TEMPORARY_RETRY_MS = 1_000
const TEMPORARY_RETRY_MAX_MS = 30_000

type DraftRegistryOptions = {
  logger?: Pick<Logger, "warn">
  /** A spare this old is replaced. */
  maxAge?: number
  /** How often a visible tab checks its spare; the first backoff, doubling. */
  checkEvery?: number
  /** The first wait after a create that failed for now, doubling. */
  retryFirst?: number
  /** The longest wait after a create that failed for now. */
  retryMax?: number
  visibility?: TabVisibility
}

/**
 * Keeps an AOS-only association between Assistant UI's optimistic local id
 * and the Agent chosen before a remote Session exists. Assistant UI keeps one
 * new thread at a time and hands its id out again, so a local id can name
 * successive drafts.
 *
 * Given a host, it also backs each draft with a Session, so the composer reads
 * its models and commands before the first message, and holds it while the
 * draft is on screen. The Session comes from the Agent's spare: one empty
 * Session, made in the background for the Agent on screen and replaced as it
 * ages, which New session takes at once. A draft opened without a fresh one
 * creates its own. Neither ever names a thread, so no tab, row, or URL shows
 * it.
 */
export class AosDraftRegistry {
  readonly #agents = new Map<string, string>()
  readonly #backings = new Map<string, Backing>()
  readonly #listeners = new Set<() => void>()
  readonly #host: DraftSessionHost | undefined
  readonly #logger: Pick<Logger, "warn">
  readonly #maxAge: number
  readonly #checkEvery: number
  readonly #retryFirst: number
  readonly #retryMax: number
  readonly #visibility: TabVisibility
  /** The Agent on screen, as last known; a thread of unknown owner keeps it. */
  #shown: string | undefined
  #spare: Backing | undefined
  /** The spare's successor, made before a stale spare is let go of. */
  #renewal: Backing | undefined
  /** The Agent whose spare was lost past its replacements, until it leaves. */
  #gaveUp: string | undefined
  /**
   * Per Agent, how often its spare create has failed, when it may retry, and
   * whether the last failure was only for now.
   */
  readonly #backoff = new Map<
    string,
    { failures: number; retryAt: number; temporary: boolean }
  >()
  /** Retries wait on timers only while `watch` runs, so none outlives it. */
  #watching = false
  readonly #timers = new Set<ReturnType<typeof setTimeout>>()

  constructor(
    host?: DraftSessionHost,
    {
      logger = SILENT_LOGGER,
      maxAge = SPARE_MAX_AGE_MS,
      checkEvery = SPARE_CHECK_MS,
      retryFirst = TEMPORARY_RETRY_MS,
      retryMax = TEMPORARY_RETRY_MAX_MS,
      visibility = documentVisibility,
    }: DraftRegistryOptions = {}
  ) {
    this.#host = host
    this.#logger = logger
    this.#maxAge = maxAge
    this.#checkEvery = checkEvery
    this.#retryFirst = retryFirst
    this.#retryMax = retryMax
    this.#visibility = visibility
  }

  #notify() {
    this.#listeners.forEach((listener) => listener())
  }

  record(localId: string, agentId: string) {
    this.#agents.set(localId, agentId)
    const backing = this.#backings.get(localId)
    // One empty draft per Agent: opening it again keeps the Session it has.
    const kept =
      backing?.agentId === agentId && !backing.claimed && !backing.failed
    if (!kept) {
      if (backing) this.#drop(localId, backing)
      const spare = this.#takeSpare(agentId)
      if (spare) this.#backings.set(localId, spare)
      else this.#back(localId, agentId)
    }
    this.#show(agentId)
    this.#notify()
  }

  agentFor(localId: string) {
    return this.#agents.get(localId)
  }

  /** The draft's backing Session, once its create has answered. */
  sessionFor(localId: string) {
    return this.#backings.get(localId)?.sessionId
  }

  /**
   * Hands the draft's backing Session to its first message, waiting out a
   * create still in flight; undefined when the draft has none to give.
   */
  claim(localId: string): Promise<string | undefined> {
    const backing = this.#backings.get(localId)
    if (!backing) return Promise.resolve(undefined)
    backing.claimed = true
    // A failed create stays failed: the first message creates the Session.
    this.#stopRetry(backing)
    return backing.session
  }

  /**
   * Keeps only the backing Session of the thread on screen. Leaving an unsent
   * draft ends its Session, so a pick made on it is lost on return; a sent
   * draft's Session is its thread's, and is only let go of. `agentId` names
   * the owner of the Session the thread shows; a draft's is its own.
   */
  follow(mainThreadId: string, agentId?: string) {
    const left = [...this.#backings].filter(([id]) => id !== mainThreadId)
    for (const [localId, backing] of left) this.#drop(localId, backing)
    const shown = agentId ?? this.#backings.get(mainThreadId)?.agentId
    if (shown === undefined) this.#settle()
    else this.#show(shown)
    if (left.length > 0) this.#notify()
  }

  /**
   * Runs the registry's timers: it replaces a stale spare on a timer while the
   * tab is visible, and as it becomes visible again (a hidden tab replaces
   * none), and retries a create that failed for now, at once when the
   * connection comes back. Returns the stop, which ends every timer.
   */
  watch() {
    const host = this.#host
    if (!host) return () => undefined
    this.#watching = true
    let timer: ReturnType<typeof setInterval> | undefined
    const sync = () => {
      clearInterval(timer)
      timer = undefined
      if (!this.#visibility.visible()) return
      this.#check()
      timer = setInterval(() => this.#check(), this.#checkEvery)
    }
    sync()
    const unsubscribe = this.#visibility.subscribe(sync)
    const unrecovered = host.recovered(() => this.#recovered())
    return () => {
      this.#watching = false
      clearInterval(timer)
      unsubscribe()
      unrecovered()
      for (const retry of this.#timers) clearTimeout(retry)
      this.#timers.clear()
    }
  }

  subscribe(listener: () => void) {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  #show(agentId: string) {
    if (agentId !== this.#shown) {
      this.#shown = agentId
      this.#gaveUp = undefined
    }
    this.#settle()
  }

  /**
   * Gives the Agent on screen its one spare, and no other Agent any. While a
   * draft of it is on screen, unsent or still running its first turn, the
   * spare waits: until then the runtime has the reply to work on.
   */
  #settle() {
    const host = this.#host
    if (!host) return
    const shown =
      this.#shown !== undefined && host.spares(this.#shown)
        ? this.#shown
        : undefined
    if (this.#spare && this.#spare.agentId !== shown) this.#dropSpare()
    if (
      this.#spare ||
      shown === undefined ||
      shown === this.#gaveUp ||
      this.#drafting(shown) ||
      this.#backingOff(shown)
    )
      return
    this.#spare = this.#create(shown)
  }

  /** A stale spare is replaced, the new one made before the old one ends. */
  #check() {
    this.#settle()
    const spare = this.#spare
    if (
      !spare ||
      !this.#stale(spare) ||
      this.#renewal ||
      this.#backingOff(spare.agentId)
    )
      return
    this.#renewal = this.#create(spare.agentId)
  }

  #stale(backing: Backing) {
    return (
      backing.readyAt !== undefined &&
      Date.now() - backing.readyAt >= this.#maxAge
    )
  }

  #drafting(agentId: string) {
    return [...this.#backings.values()].some(
      (backing) => backing.agentId === agentId && !backing.ended
    )
  }

  #backingOff(agentId: string) {
    return Date.now() < (this.#backoff.get(agentId)?.retryAt ?? 0)
  }

  /**
   * The Agent's spare, ready or still being made. An old empty Session never
   * reaches the operator: a stale spare is ended, and the draft takes its
   * successor still being made, or, with none, creates its own.
   */
  #takeSpare(agentId: string) {
    const spare = this.#spare
    if (spare?.agentId !== agentId) return undefined
    const successor = this.#renewal
    this.#spare = this.#renewal = undefined
    let taken: Backing | undefined = spare
    if (successor || this.#stale(spare)) {
      this.#end(spare)
      taken = successor
    }
    // The draft's own opening may still replace a lost Session.
    if (taken) taken.replaced = 0
    return taken
  }

  /** A draft's first turn ends once its Session, having run, is idle again. */
  #stated(backing: Backing, state: string) {
    if (!backing.claimed || backing.ended) return
    if (state === "running") backing.ran = true
    else if (state === "idle" && backing.ran) {
      backing.ended = true
      this.#settle()
    }
  }

  #back(localId: string, agentId: string, replaced = 0) {
    if (this.#host) this.#backings.set(localId, this.#create(agentId, replaced))
  }

  #retryDelay(failures: number) {
    return Math.min(this.#retryFirst * 2 ** failures, this.#retryMax)
  }

  #later(ms: number, run: () => void) {
    if (!this.#watching) return undefined
    const timer = setTimeout(() => {
      this.#timers.delete(timer)
      run()
    }, ms)
    this.#timers.add(timer)
    return timer
  }

  #stopRetry(backing: Backing) {
    if (backing.retry === undefined) return
    clearTimeout(backing.retry)
    this.#timers.delete(backing.retry)
    backing.retry = undefined
  }

  /**
   * An empty draft on screen whose create failed for now tries again; leaving
   * or sending it stops its retry.
   */
  #retry(localId: string, backing: Backing) {
    this.#stopRetry(backing)
    this.#backings.set(
      localId,
      this.#create(backing.agentId, backing.replaced, backing.attempts + 1)
    )
  }

  /** What waited out the outage tries again at once. */
  #recovered() {
    for (const [localId, backing] of [...this.#backings])
      if (backing.retry !== undefined) this.#retry(localId, backing)
    for (const [agentId, { temporary }] of [...this.#backoff])
      if (temporary) this.#backoff.delete(agentId)
    this.#settle()
  }

  /**
   * A failed spare create waits before the Agent's next: briefly when it
   * failed for now, a check interval and doubling when it was refused.
   */
  #backOff(agentId: string, temporary: boolean) {
    const failures = (this.#backoff.get(agentId)?.failures ?? 0) + 1
    const delay = temporary
      ? this.#retryDelay(failures - 1)
      : Math.min(this.#checkEvery * 2 ** (failures - 1), this.#maxAge)
    this.#backoff.set(agentId, {
      failures,
      retryAt: Date.now() + delay,
      temporary,
    })
    if (temporary) this.#later(delay, () => this.#settle())
  }

  #create(agentId: string, replaced = 0, attempts = 0) {
    // Only a registry given a host ever backs a draft or keeps a spare.
    const host = this.#host!
    const backing: Backing = {
      agentId,
      failed: false,
      claimed: false,
      dropped: false,
      replaced,
      ran: false,
      ended: false,
      attempts,
      session: host.create(agentId).then(
        ({ sessionId }) => {
          this.#backoff.delete(agentId)
          if (backing.dropped) {
            if (backing.claimed) return sessionId
            host.close(sessionId)
            return undefined
          }
          backing.sessionId = sessionId
          backing.readyAt = Date.now()
          backing.release = host.hold(sessionId, {
            gone: () => this.#lost(backing),
            state: (state) => this.#stated(backing, state),
          })
          if (backing === this.#renewal) {
            const stale = this.#spare
            this.#spare = backing
            this.#renewal = undefined
            if (stale) this.#end(stale)
          }
          this.#settle()
          this.#notify()
          return sessionId
        },
        (err: unknown) => {
          // Until a retry gains it one, a draft works as it did before it had
          // one: its first message creates the Session.
          this.#logger.warn({ err, agentId }, "draft.session_create_failed")
          backing.failed = true
          const temporary = isTemporary(err)
          // Only a background create backs off; New session always tries.
          if (backing === this.#spare || backing === this.#renewal) {
            if (backing === this.#spare) this.#spare = undefined
            else this.#renewal = undefined
            this.#backOff(agentId, temporary)
          } else if (temporary) {
            const localId = this.#localIdOf(backing)
            if (localId !== undefined && !backing.claimed)
              backing.retry = this.#later(
                this.#retryDelay(backing.attempts),
                () => this.#retry(localId, backing)
              )
          }
          this.#settle()
          return undefined
        }
      ),
    }
    return backing
  }

  /**
   * The provider lost an unsent draft's Session, or the spare, so it gets
   * another, once; a draft that loses that too ends as one whose create
   * failed, and the Agent keeps no spare until it leaves the screen. A sent
   * draft's thread reports the loss itself.
   */
  #lost(backing: Backing) {
    if (backing.claimed) return
    if (backing === this.#spare) {
      // Nothing is left to close.
      backing.sessionId = undefined
      this.#dropSpare()
      if (backing.replaced < MAX_REPLACEMENTS)
        this.#spare = this.#create(backing.agentId, backing.replaced + 1)
      else {
        this.#logger.warn(
          { agentId: backing.agentId },
          "draft.spare_replacement_gave_up"
        )
        this.#gaveUp = backing.agentId
      }
      return
    }
    const localId = this.#localIdOf(backing)
    if (localId === undefined) return
    backing.sessionId = undefined
    this.#drop(localId, backing)
    if (backing.replaced < MAX_REPLACEMENTS) {
      this.#back(localId, backing.agentId, backing.replaced + 1)
    } else {
      this.#logger.warn(
        { agentId: backing.agentId },
        "draft.session_replacement_gave_up"
      )
      this.#backings.set(localId, {
        ...backing,
        session: Promise.resolve(undefined),
        failed: true,
        dropped: false,
        release: undefined,
      })
    }
    this.#notify()
  }

  #localIdOf(backing: Backing) {
    return [...this.#backings].find(([, held]) => held === backing)?.[0]
  }

  /** Forgets a draft's backing Session, ending it unless a first message took it. */
  #drop(localId: string, backing: Backing) {
    this.#backings.delete(localId)
    this.#end(backing)
  }

  #dropSpare() {
    for (const backing of [this.#spare, this.#renewal])
      if (backing) this.#end(backing)
    this.#spare = this.#renewal = undefined
  }

  #end(backing: Backing) {
    backing.dropped = true
    this.#stopRetry(backing)
    // Closing first forgets the Session, so the release parts nothing.
    if (!backing.claimed && backing.sessionId !== undefined)
      this.#host?.close(backing.sessionId)
    backing.release?.()
  }
}

type DraftRuntime = Pick<AssistantRuntime, "threads">

const transitions = new WeakMap<DraftRuntime, Promise<unknown>>()

/** Creates a local Assistant UI thread and records its owning Agent. */
export async function createAosSessionDraft(
  runtime: DraftRuntime,
  registry: AosDraftRegistry,
  agentId: string
) {
  const previous = transitions.get(runtime) ?? Promise.resolve()
  const transition = previous
    .catch(() => undefined)
    .then(async () => {
      await runtime.threads.switchToNewThread()
      const state = runtime.threads.getState()
      const item = state.threadItems[state.mainThreadId]
      if (!item || item.remoteId || item.externalId)
        throw new Error("AOS draft did not create a local thread")
      const thread = runtime.threads.getById(state.mainThreadId)
      // Assistant UI can hand back a draft slot that still holds a refused
      // turn. `reset` writes through `setMessages`, which the ACP store leaves
      // out, so the slot is emptied through the store's import instead.
      thread.import(ExportedMessageRepository.fromArray([]))
      await thread.composer.reset()
      registry.record(state.mainThreadId, agentId)
      return state.mainThreadId
    })
  transitions.set(runtime, transition)
  try {
    return await transition
  } finally {
    if (transitions.get(runtime) === transition) transitions.delete(runtime)
  }
}
