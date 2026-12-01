import { ExportedMessageRepository } from "@assistant-ui/core"
import type { AssistantRuntime } from "@assistant-ui/react"
import { SILENT_LOGGER, type Logger } from "@harness-gw/sdk"

/** How a draft's backing Session is made, held, and ended. */
export type DraftSessionHost = {
  create(agentId: string): Promise<{ sessionId: string }>
  /**
   * Holds the Session, so it outlives the client's grace, until the returned
   * release; `gone` hears that its provider no longer has it.
   */
  hold(sessionId: string, gone: () => void): () => void
  /** Ends a Session nothing will prompt. */
  close(sessionId: string): void
  /** Whether the Agent keeps a spare Session ready while it is on screen. */
  spares(agentId: string): boolean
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
 * How often a visible tab checks its spare's age, and the first wait after a
 * failed create. A check only compares a timestamp, so a minute costs nothing
 * and keeps a spare at most a minute past its age.
 */
const SPARE_CHECK_MS = 60_000

type DraftRegistryOptions = {
  logger?: Pick<Logger, "warn">
  /** A spare this old is replaced. */
  maxAge?: number
  /** How often a visible tab checks its spare; the first backoff, doubling. */
  checkEvery?: number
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
 * ages, which New session takes at once. A draft opened without one creates
 * its own. Neither ever names a thread, so no tab, row, or URL shows it.
 */
export class AosDraftRegistry {
  readonly #agents = new Map<string, string>()
  readonly #backings = new Map<string, Backing>()
  readonly #listeners = new Set<() => void>()
  readonly #host: DraftSessionHost | undefined
  readonly #logger: Pick<Logger, "warn">
  readonly #maxAge: number
  readonly #checkEvery: number
  readonly #visibility: TabVisibility
  /** The Agent on screen, as last known; a thread of unknown owner keeps it. */
  #shown: string | undefined
  #spare: Backing | undefined
  /** The spare's successor, made before a stale spare is let go of. */
  #renewal: Backing | undefined
  /** The Agent whose spare was lost past its replacements, until it leaves. */
  #gaveUp: string | undefined
  #failures = 0
  /** No create starts before this, after a create has failed. */
  #retryAt = 0

  constructor(
    host?: DraftSessionHost,
    {
      logger = SILENT_LOGGER,
      maxAge = SPARE_MAX_AGE_MS,
      checkEvery = SPARE_CHECK_MS,
      visibility = documentVisibility,
    }: DraftRegistryOptions = {}
  ) {
    this.#host = host
    this.#logger = logger
    this.#maxAge = maxAge
    this.#checkEvery = checkEvery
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
      // While creates back off, the draft opens as one whose create failed.
      else if (!this.#backingOff()) this.#back(localId, agentId)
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
    this.#settle()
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
   * Replaces a stale spare on a timer while the tab is visible, and as it
   * becomes visible again; a hidden tab replaces none. Returns the stop.
   */
  watch() {
    if (!this.#host) return () => undefined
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
    return () => {
      clearInterval(timer)
      unsubscribe()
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
   * Gives the Agent on screen its one spare, and no other Agent any. A draft
   * of it still waiting on its own Session has no use for one yet.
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
      this.#backingOff()
    )
      return
    this.#spare = this.#create(shown)
  }

  /** A stale spare is replaced, the new one made before the old one ends. */
  #check() {
    this.#settle()
    const spare = this.#spare
    if (
      spare?.readyAt === undefined ||
      this.#renewal ||
      Date.now() - spare.readyAt < this.#maxAge ||
      this.#backingOff()
    )
      return
    this.#renewal = this.#create(spare.agentId)
  }

  #drafting(agentId: string) {
    return [...this.#backings.values()].some(
      (backing) =>
        backing.agentId === agentId &&
        (!backing.claimed ||
          (backing.sessionId === undefined && !backing.failed))
    )
  }

  #backingOff() {
    return Date.now() < this.#retryAt
  }

  /**
   * The Agent's spare, ready or still being made. One that has aged stays
   * the one handed over, so New session never waits on its successor.
   */
  #takeSpare(agentId: string) {
    const spare = this.#spare
    if (spare?.agentId !== agentId) return undefined
    if (this.#renewal) this.#end(this.#renewal)
    this.#spare = this.#renewal = undefined
    // The draft's own opening may still replace a lost Session.
    spare.replaced = 0
    return spare
  }

  #back(localId: string, agentId: string, replaced = 0) {
    if (this.#host) this.#backings.set(localId, this.#create(agentId, replaced))
  }

  #create(agentId: string, replaced = 0) {
    // Only a registry given a host ever backs a draft or keeps a spare.
    const host = this.#host!
    const backing: Backing = {
      agentId,
      failed: false,
      claimed: false,
      dropped: false,
      replaced,
      session: host.create(agentId).then(
        ({ sessionId }) => {
          this.#failures = 0
          this.#retryAt = 0
          if (backing.dropped) {
            if (backing.claimed) return sessionId
            host.close(sessionId)
            return undefined
          }
          backing.sessionId = sessionId
          backing.readyAt = Date.now()
          backing.release = host.hold(sessionId, () => this.#lost(backing))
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
          // A draft works as it did before it had one: its first message
          // creates the Session.
          this.#logger.warn({ err, agentId }, "draft.session_create_failed")
          backing.failed = true
          this.#failures += 1
          this.#retryAt =
            Date.now() +
            Math.min(this.#checkEvery * 2 ** (this.#failures - 1), this.#maxAge)
          if (backing === this.#spare) this.#spare = undefined
          if (backing === this.#renewal) this.#renewal = undefined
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
    const localId = [...this.#backings].find(
      ([, held]) => held === backing
    )?.[0]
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
