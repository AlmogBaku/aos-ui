import { ExportedMessageRepository } from "@assistant-ui/core"
import type { AssistantRuntime } from "@assistant-ui/react"
import {
  AcpConnectionClosedError,
  SILENT_LOGGER,
  type Logger,
} from "@harness-gw/sdk"
import { HGW_JSONRPC_ERRORS } from "@harness-gw/sdk/protocol"

import {
  refillComposer,
  type ComposerDraft,
} from "@/components/assistant-ui/composer-draft"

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
  /** Whether the Agent may keep a spare Session ready. */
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
  /**
   * The operator chose a model or effort on the draft's Session, so leaving
   * the draft ends it: the pick never carries into another New session.
   */
  configured: boolean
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
 * How many Agents a tab keeps a spare for at once: the Agent on screen and the
 * ones shown just before it, so moving between a few Agents finds each one's
 * New session ready. Each is one held empty Session; only the Agent on
 * screen's is ever renewed, so the others cost no creates once made.
 */
const SPARE_AGENTS = 3

/**
 * A spare older than this is replaced, so New session offers the models,
 * commands, and tools the runtime has gained since. Ten minutes costs a visible
 * tab about six background creates an hour, and a model or skill added to the
 * runtime reaches New session within minutes rather than after a reload. The
 * spare of an Agent off screen is ended at this age instead.
 */
const SPARE_MAX_AGE_MS = 10 * 60_000

/**
 * How often a visible tab checks its spares' age, and the first wait after an
 * Agent's spare create fails. A check only compares timestamps, so a minute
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
  /** How many Agents keep a spare at once, the one on screen among them. */
  spareAgents?: number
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
 * successive drafts, and each Agent's unsent text waits here while another
 * Agent's New session holds that thread.
 *
 * Given a host, it also backs each draft with a Session, so the composer reads
 * its models and commands before the first message, and holds it while the
 * draft is on screen. The Session comes from the Agent's spare: an empty
 * Session made in the background for the Agent on screen, or for one the
 * operator is about to pick, which New session takes at once. Leaving an Agent
 * keeps its spare, and an untouched unsent draft's Session becomes one, for a
 * few recently shown Agents. A draft opened without a fresh one creates its
 * own. Neither ever names a thread, so no tab, row, or URL shows it.
 */
export class AosDraftRegistry {
  readonly #agents = new Map<string, string>()
  /** Per Agent, what its New session held unsent when another Agent's opened. */
  readonly #unsent = new Map<string, ComposerDraft>()
  readonly #backings = new Map<string, Backing>()
  readonly #listeners = new Set<() => void>()
  readonly #host: DraftSessionHost | undefined
  readonly #logger: Pick<Logger, "warn">
  readonly #spareAgents: number
  readonly #maxAge: number
  readonly #checkEvery: number
  readonly #retryFirst: number
  readonly #retryMax: number
  readonly #visibility: TabVisibility
  /** The Agent on screen, as last known; a thread of unknown owner keeps it. */
  #shown: string | undefined
  /**
   * Each Agent's spare, ready or still being made, the least recently shown
   * Agent's first.
   */
  readonly #spares = new Map<string, Backing>()
  /**
   * The successor of the Agent on screen's stale spare, made before that spare
   * is let go of; whenever there is one, that spare is still kept.
   */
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
      spareAgents = SPARE_AGENTS,
      maxAge = SPARE_MAX_AGE_MS,
      checkEvery = SPARE_CHECK_MS,
      retryFirst = TEMPORARY_RETRY_MS,
      retryMax = TEMPORARY_RETRY_MAX_MS,
      visibility = documentVisibility,
    }: DraftRegistryOptions = {}
  ) {
    this.#host = host
    this.#logger = logger
    this.#spareAgents = spareAgents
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
    this.#show(agentId)
    if (!kept) {
      // Taken first, so the left draft's Session fills the place it frees
      // rather than ending another Agent's spare.
      const spare = this.#takeSpare(agentId)
      if (backing) this.#leave(localId, backing)
      if (spare) this.#backings.set(localId, spare)
      else this.#back(localId, agentId)
    }
    this.#settle()
    this.#notify()
  }

  agentFor(localId: string) {
    return this.#agents.get(localId)
  }

  /**
   * Sets aside what `from`'s New session holds unsent as `to`'s takes the one
   * draft thread, and hands back what `to`'s held when it last gave it up.
   */
  handOver(from: string | undefined, draft: ComposerDraft, to: string) {
    if (from !== undefined && (draft.text !== "" || draft.attachments.length))
      this.#unsent.set(from, {
        text: draft.text,
        attachments: draft.attachments,
      })
    const unsent = this.#unsent.get(to)
    this.#unsent.delete(to)
    return unsent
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
   * Gives a refused first message's Session back to its draft: nothing was
   * stored in it, so the draft is again an unsent one backed by it.
   */
  release(localId: string) {
    const backing = this.#backings.get(localId)
    if (backing) backing.claimed = false
  }

  /**
   * Gives a draft whose first message found its Session gone another one, as a
   * loss before the message would have. Answers whether the message may go to
   * it unasked: not when the operator had chosen a model or effort, which went
   * with the lost Session.
   */
  replace(localId: string) {
    const backing = this.#backings.get(localId)
    if (!backing) return true
    backing.claimed = false
    this.#lost(backing)
    return !backing.configured
  }

  /**
   * Keeps only the backing Session of the thread on screen. Leaving an unsent
   * draft makes its Session the Agent's spare, unless a model or effort was
   * chosen on it, which ends it, so that pick is lost on return; a sent
   * draft's Session is its thread's, and is only let go of. `agentId` names
   * the owner of the Session the thread shows; a draft's is its own.
   */
  follow(mainThreadId: string, agentId?: string) {
    const left = [...this.#backings].filter(([id]) => id !== mainThreadId)
    const shown = agentId ?? this.#backings.get(mainThreadId)?.agentId
    // Shown first, so keeping a left draft's Session never ends this Agent's.
    if (shown !== undefined) this.#show(shown)
    for (const [localId, backing] of left) this.#leave(localId, backing)
    this.#settle()
    if (left.length > 0) this.#notify()
  }

  /**
   * Hears that the operator chose a model or effort on a Session, which, when
   * it backs a draft, is then never another New session's.
   */
  markConfigured(sessionId: string) {
    for (const backing of this.#backings.values())
      if (backing.sessionId === sessionId) backing.configured = true
  }

  /**
   * A hint that the operator may pick the Agent next, so its spare starts now
   * and its New session opens on it. It makes nothing for the Agent on screen,
   * whose spare is kept and renewed anyway and whose New session may be open;
   * nor for one with a fresh spare or a spare create to back off from; nor in
   * a hidden tab.
   */
  prepare(agentId: string) {
    if (
      !this.#host?.spares(agentId) ||
      agentId === this.#shown ||
      this.#backingOff(agentId)
    )
      return
    const spare = this.#spares.get(agentId)
    if (spare && !this.#stale(spare)) return
    if (spare) this.#evict(agentId)
    this.#makeSpare(agentId)
  }

  /**
   * Runs the registry's timers: it checks its spares' age on a timer while the
   * tab is visible, and as it becomes visible again (a hidden tab checks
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

  /**
   * The Agent on screen's spare becomes the most recently shown. Leaving an
   * Agent keeps its spare; a successor still being made for it takes the
   * stale one's place at once, since only the Agent on screen waits for one.
   */
  #show(agentId: string) {
    if (agentId !== this.#shown) {
      this.#renew()
      this.#shown = agentId
      this.#gaveUp = undefined
    }
    const spare = this.#spares.get(agentId)
    if (spare) {
      this.#spares.delete(agentId)
      this.#spares.set(agentId, spare)
    }
  }

  /**
   * Gives the Agent on screen its spare. While a draft of it is on screen,
   * unsent or still running its first turn, the spare waits: until then the
   * runtime has the reply to work on.
   */
  #settle() {
    const shown = this.#shown
    if (
      shown === undefined ||
      !this.#host?.spares(shown) ||
      this.#spares.has(shown) ||
      shown === this.#gaveUp ||
      this.#drafting(shown) ||
      this.#backingOff(shown)
    )
      return
    this.#makeSpare(shown)
  }

  /**
   * Starts the Agent's spare within the cap; a hidden tab starts none, and
   * the Agent on screen's waits until the tab is shown.
   */
  #makeSpare(agentId: string, replaced = 0) {
    if (!this.#visibility.visible()) return
    this.#admit(agentId)
    this.#spares.set(agentId, this.#create(agentId, replaced))
  }

  /**
   * Makes room for the Agent's spare, ending the least recently shown Agent's
   * first and never the Agent on screen's.
   */
  #admit(agentId: string) {
    for (const held of [...this.#spares.keys()]) {
      if (this.#spares.size < this.#spareAgents) return
      if (held !== this.#shown && held !== agentId) this.#evict(held)
    }
  }

  /**
   * Ends the spares of Agents off screen once they are stale, and replaces the
   * Agent on screen's, the new one made before the old one ends.
   */
  #check() {
    for (const [agentId, spare] of [...this.#spares])
      if (agentId !== this.#shown && this.#stale(spare)) this.#evict(agentId)
    this.#settle()
    const spare =
      this.#shown === undefined ? undefined : this.#spares.get(this.#shown)
    if (
      !spare ||
      !this.#stale(spare) ||
      this.#renewal ||
      this.#backingOff(spare.agentId)
    )
      return
    this.#renewal = this.#create(spare.agentId)
  }

  /** The renewal takes its stale spare's place, which ends. */
  #renew() {
    const renewal = this.#renewal
    if (!renewal) return
    const stale = this.#spares.get(renewal.agentId)
    this.#spares.set(renewal.agentId, renewal)
    this.#renewal = undefined
    if (stale) this.#end(stale)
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
    const spare = this.#spares.get(agentId)
    if (!spare) return undefined
    this.#spares.delete(agentId)
    const successor =
      this.#renewal?.agentId === agentId ? this.#renewal : undefined
    if (successor) this.#renewal = undefined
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
      configured: false,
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
          if (backing === this.#renewal) this.#renew()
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
          if (backing === this.#renewal) {
            this.#renewal = undefined
            this.#backOff(agentId, temporary)
          } else if (backing === this.#spares.get(agentId)) {
            this.#spares.delete(agentId)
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
   * The provider lost an unsent draft's Session, or the Agent on screen's
   * spare, so it gets another, once; a draft that loses that too ends as one
   * whose create failed, and the Agent keeps no spare until it leaves the
   * screen. The lost spare of an Agent off screen is only forgotten. A sent
   * draft's thread reports the loss itself.
   */
  #lost(backing: Backing) {
    if (backing.claimed) return
    const { agentId } = backing
    if (backing === this.#spares.get(agentId)) {
      // Nothing is left to close.
      backing.sessionId = undefined
      this.#evict(agentId)
      if (agentId !== this.#shown) return
      if (backing.replaced < MAX_REPLACEMENTS)
        this.#makeSpare(agentId, backing.replaced + 1)
      else {
        this.#logger.warn({ agentId }, "draft.spare_replacement_gave_up")
        this.#gaveUp = agentId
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

  /**
   * Forgets a left draft's backing Session. An unsent draft's becomes its
   * Agent's spare, within the cap, unless the operator chose a model or effort
   * on it, it is stale, or its create failed; then it ends as any other. The
   * Agent has no spare besides: while its draft was open, none was made.
   */
  #leave(localId: string, backing: Backing) {
    this.#backings.delete(localId)
    const reusable =
      !backing.claimed &&
      !backing.failed &&
      !backing.configured &&
      !this.#stale(backing) &&
      this.#host?.spares(backing.agentId)
    if (reusable) {
      this.#admit(backing.agentId)
      this.#spares.set(backing.agentId, backing)
    } else this.#end(backing)
  }

  /** Ends the Agent's spare and any successor being made for it. */
  #evict(agentId: string) {
    const spare = this.#spares.get(agentId)
    this.#spares.delete(agentId)
    if (spare) this.#end(spare)
    if (this.#renewal?.agentId === agentId) {
      this.#end(this.#renewal)
      this.#renewal = undefined
    }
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
      // Every Agent's New session is that one thread, so its composer keeps
      // what the operator wrote there while they are elsewhere, and another
      // Agent's New session sets it aside until its own Agent's opens again.
      const owner = registry.agentFor(state.mainThreadId)
      if (owner !== agentId) {
        const unsent = registry.handOver(
          owner,
          thread.composer.getState(),
          agentId
        )
        await thread.composer.reset()
        if (unsent) refillComposer(thread.composer, unsent)
      }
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
