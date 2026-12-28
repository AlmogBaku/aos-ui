import { describe, expect, it, onTestFinished, vi } from "vitest"

import { AcpConnectionClosedError } from "@harness-gw/sdk"
import { HGW_JSONRPC_ERRORS } from "@harness-gw/sdk/protocol"

import { useFakeClock } from "../../../test/support/fake-clock"
import {
  AosDraftRegistry,
  createAosSessionDraft,
  type DraftSessionHost,
} from "./aos-drafts"

describe("AOS local draft registry", () => {
  it("serializes rapid new-draft selections so each local id keeps its Agent", async () => {
    let mainThreadId = ""
    let releaseFirst: (() => void) | undefined
    let releaseSecond: (() => void) | undefined
    const first = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    const second = new Promise<void>((resolve) => {
      releaseSecond = resolve
    })
    const switchToNewThread = vi.fn(() => {
      if (switchToNewThread.mock.calls.length === 1) {
        mainThreadId = "local-alpha"
        return first
      }
      mainThreadId = "local-beta"
      return second
    })
    const runtime = {
      threads: {
        switchToNewThread,
        getById: () => ({
          import: vi.fn(),
          composer: {
            reset: vi.fn(async () => undefined),
            getState: () => ({ text: "", attachments: [] }),
          },
        }),
        getState: () => ({
          mainThreadId,
          threadItems: { [mainThreadId]: { id: mainThreadId } },
        }),
      },
    } as never
    const drafts = new AosDraftRegistry()
    const alpha = createAosSessionDraft(runtime, drafts, "alpha")
    const beta = createAosSessionDraft(runtime, drafts, "beta")
    releaseFirst!()
    await vi.waitFor(() => expect(switchToNewThread).toHaveBeenCalledTimes(2))
    releaseSecond!()
    await Promise.all([alpha, beta])

    expect(drafts.agentFor("local-alpha")).toBe("alpha")
    expect(drafts.agentFor("local-beta")).toBe("beta")
  })
})

/** The Agent a host keeps no spare for, as the hidden creator. */
const CREATOR = "creator"

/** How many Agents keep a spare at once, the one on screen among them. */
const SPARE_AGENTS = 3
/** A spare this old is replaced, checked this often. */
const MAX_AGE = 1_000
const CHECK_EVERY = 100
/** A create that failed for now is tried again after this, doubling to the most. */
const RETRY_FIRST = 10
const RETRY_MAX = 40

/** How the gateway reports the runtime temporarily unavailable. */
const UNAVAILABLE = {
  code: HGW_JSONRPC_ERRORS.temporarilyUnavailable,
  message: "temporarily_unavailable",
}

/**
 * A host whose creates answer when the test says, recording what it holds and
 * closes, whose Sessions report the run states the test names, in a tab the
 * test shows and hides.
 */
function backingHost() {
  const creates: PromiseWithResolvers<{ sessionId: string }>[] = []
  const createdFor: string[] = []
  const held = new Set<string>()
  const closed: string[] = []
  const gone = new Map<string, () => void>()
  const states = new Map<string, (state: string) => void>()
  const recoveries = new Set<() => void>()
  const warn = vi.fn()
  const host: DraftSessionHost = {
    create: (agentId) => {
      const created = Promise.withResolvers<{ sessionId: string }>()
      creates.push(created)
      createdFor.push(agentId)
      return created.promise
    },
    hold: (sessionId, events) => {
      gone.set(sessionId, events.gone)
      states.set(sessionId, events.state)
      held.add(sessionId)
      return () => held.delete(sessionId)
    },
    close: (sessionId) => closed.push(sessionId),
    spares: (agentId) => agentId !== CREATOR,
    recovered: (listener) => {
      recoveries.add(listener)
      return () => recoveries.delete(listener)
    },
  }
  let visible = true
  const visibilityListeners = new Set<() => void>()
  /** Answers the nth create and lets the registry take the answer. */
  const answer = async (index: number, sessionId: string) => {
    creates[index]?.resolve({ sessionId })
    await Promise.resolve()
  }
  /** Fails the nth create, for good unless the error says otherwise. */
  const refuse = async (
    index: number,
    error: unknown = new Error("refused")
  ) => {
    creates[index]?.reject(error)
    await Promise.resolve()
  }
  return {
    drafts: new AosDraftRegistry(host, {
      logger: { warn },
      spareAgents: SPARE_AGENTS,
      maxAge: MAX_AGE,
      checkEvery: CHECK_EVERY,
      retryFirst: RETRY_FIRST,
      retryMax: RETRY_MAX,
      visibility: {
        visible: () => visible,
        subscribe: (listener) => {
          visibilityListeners.add(listener)
          return () => visibilityListeners.delete(listener)
        },
      },
    }),
    answer,
    refuse,
    held,
    closed,
    creates,
    createdFor,
    gone,
    warn,
    /** Reports a held Session's run state, as its `state_update` does. */
    stated(sessionId: string, state: string) {
      states.get(sessionId)?.(state)
    },
    /** Brings the gateway connection back after a drop. */
    recover() {
      recoveries.forEach((listener) => listener())
    },
    /** Shows or hides the tab, as `visibilitychange` reports it. */
    setVisible(next: boolean) {
      visible = next
      visibilityListeners.forEach((listener) => listener())
    },
  }
}

describe("AOS draft backing Sessions", () => {
  it.each([
    {
      case: "keeps an untouched one's Session as its Agent's spare",
      touch: async () => undefined,
      closed: [],
      created: ["alpha", "beta"],
    },
    {
      case: "ends the Session of one a model or effort was chosen on",
      touch: async (host: ReturnType<typeof backingHost>) =>
        host.drafts.markConfigured("alpha-draft"),
      closed: ["alpha-draft"],
      created: ["alpha", "beta", "alpha"],
    },
    {
      case: "ends the Session of one gone stale",
      touch: (
        _host: ReturnType<typeof backingHost>,
        clock: ReturnType<typeof useFakeClock>
      ) => clock.advance(MAX_AGE),
      closed: ["alpha-draft"],
      created: ["alpha", "beta", "alpha"],
    },
  ])(
    "leaving an unsent draft for another Agent's $case",
    async ({ touch, closed, created }) => {
      const clock = useFakeClock()
      const host = backingHost()
      const { drafts, answer, createdFor } = host
      drafts.record("local-1", "alpha")
      await answer(0, "alpha-draft")
      await touch(host, clock)

      // Assistant UI hands the one new thread's id out again.
      drafts.record("local-1", "beta")
      expect(host.closed).toEqual(closed)
      await answer(1, "beta-draft")
      expect(drafts.sessionFor("local-1")).toBe("beta-draft")
      drafts.record("local-1", "alpha")

      expect(host.closed).toEqual(closed)
      expect(createdFor).toEqual(created)
      expect(drafts.sessionFor("local-1")).toBe(
        closed.length === 0 ? "alpha-draft" : undefined
      )
    }
  )

  it("keeps the Session of a draft left while it was being made as its Agent's spare", async () => {
    const { drafts, answer, createdFor, held, closed } = backingHost()
    drafts.record("local-1", "alpha")

    drafts.follow("session-elsewhere")
    await answer(0, "alpha-session")
    drafts.record("local-2", "alpha")

    expect(closed).toEqual([])
    expect([...held]).toEqual(["alpha-session"])
    expect(createdFor).toEqual(["alpha"])
    expect(drafts.sessionFor("local-2")).toBe("alpha-session")
  })

  it("gives up on a draft whose replacement Session is lost too", async () => {
    const { drafts, answer, creates, gone, warn } = backingHost()
    drafts.record("local-1", "alpha")
    await answer(0, "first")
    gone.get("first")!()
    await answer(1, "second")
    expect(creates).toHaveLength(2)

    gone.get("second")!()

    expect(creates).toHaveLength(2)
    expect(drafts.sessionFor("local-1")).toBeUndefined()
    await expect(drafts.claim("local-1")).resolves.toBeUndefined()
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it.each([
    { case: "to send the message to", configured: false },
    { case: "but not the message, once a model was chosen", configured: true },
  ])(
    "gives a draft whose first message found its Session gone another, $case",
    async ({ configured }) => {
      const { drafts, answer, gone } = backingHost()
      drafts.record("local-1", "alpha")
      await answer(0, "lost")
      if (configured) drafts.markConfigured("lost")
      await drafts.claim("local-1")
      gone.get("lost")!()

      expect(drafts.replace("local-1")).toBe(!configured)
      await answer(1, "fresh")
      await expect(drafts.claim("local-1")).resolves.toBe("fresh")
    }
  )

  it("hands a first message the Session still being made, closing nothing", async () => {
    const { drafts, answer, creates, closed } = backingHost()
    drafts.record("local-1", "alpha")

    const claimed = drafts.claim("local-1")
    await answer(0, "alpha-session")

    await expect(claimed).resolves.toBe("alpha-session")
    expect(creates).toHaveLength(1)
    expect(closed).toEqual([])
  })
})

describe("the spare Sessions kept for the Agents shown", () => {
  it("keeps one per Agent shown, none for the creator, and hands a left Agent's back on return", async () => {
    const { drafts, answer, createdFor, held, closed } = backingHost()
    drafts.follow("thread-a", "alpha")
    drafts.follow("thread-a2", "alpha")
    drafts.follow("thread-b", "beta")
    drafts.follow("thread-c", CREATOR)
    drafts.follow("thread-a", "alpha")
    await answer(0, "alpha-1")
    await answer(1, "beta-1")

    drafts.record("local-1", "alpha")

    expect(createdFor).toEqual(["alpha", "beta"])
    expect(closed).toEqual([])
    expect([...held]).toEqual(["alpha-1", "beta-1"])
    expect(drafts.sessionFor("local-1")).toBe("alpha-1")
  })

  it("keeps spares for at most its cap of Agents, ending the least recently shown one's", async () => {
    const { drafts, answer, closed } = backingHost()
    drafts.follow("thread-a", "alpha")
    await answer(0, "alpha-1")
    drafts.follow("thread-b", "beta")
    await answer(1, "beta-1")
    drafts.follow("thread-c", "gamma")
    await answer(2, "gamma-1")
    // Shown again, alpha's spare is now more recent than beta's.
    drafts.follow("thread-a", "alpha")

    drafts.follow("thread-d", "delta")

    expect(closed).toEqual(["beta-1"])
  })

  it("never ends the Agent on screen's spare to keep another, however long ago it was shown", async () => {
    const { drafts, answer, closed } = backingHost()
    drafts.follow("thread-a", "alpha")
    await answer(0, "alpha-1")
    drafts.prepare("beta")
    await answer(1, "beta-1")
    drafts.prepare("gamma")
    await answer(2, "gamma-1")

    drafts.prepare("delta")

    expect(closed).toEqual(["beta-1"])
    drafts.record("local-1", "alpha")
    expect(drafts.sessionFor("local-1")).toBe("alpha-1")
  })

  it.each([
    {
      case: "picks it, taking its spare",
      go: (drafts: AosDraftRegistry) => drafts.record("local-1", "alpha"),
      closed: [],
    },
    {
      case: "opens one of its Sessions",
      go: (drafts: AosDraftRegistry) => drafts.follow("thread-a", "alpha"),
      closed: ["beta-1"],
    },
  ])(
    "keeps the spare of the Agent the operator leaves a draft for, however full, when the operator $case",
    async ({ go, closed }) => {
      const host = backingHost()
      const { drafts, answer, held } = host
      drafts.follow("thread-a", "alpha")
      await answer(0, "alpha-1")
      drafts.follow("thread-b", "beta")
      await answer(1, "beta-1")
      drafts.follow("thread-c", "gamma")
      await answer(2, "gamma-1")
      drafts.record("local-1", "lambda")
      await answer(3, "lambda-draft")

      go(drafts)

      expect(host.closed).toEqual(closed)
      expect(held).toContain("alpha-1")
      expect(held).toContain("lambda-draft")
    }
  )

  it("ends the stale spare of an Agent off screen and renews only the Agent on screen's", async () => {
    const clock = useFakeClock()
    const { drafts, answer, createdFor, closed } = backingHost()
    onTestFinished(drafts.watch())
    drafts.follow("thread-a", "alpha")
    await answer(0, "alpha-1")
    drafts.follow("thread-b", "beta")
    await answer(1, "beta-1")

    await clock.advance(MAX_AGE)

    expect(closed).toEqual(["alpha-1"])
    expect(createdFor).toEqual(["alpha", "beta", "beta"])
  })

  it("keeps the successor being made for a stale spare once its Agent is left, ending the stale one", async () => {
    const clock = useFakeClock()
    const { drafts, answer, createdFor, closed } = backingHost()
    onTestFinished(drafts.watch())
    drafts.follow("thread-a", "alpha")
    await answer(0, "alpha-1")
    await clock.advance(MAX_AGE)
    expect(createdFor).toEqual(["alpha", "alpha"])

    drafts.follow("thread-b", "beta")
    expect(closed).toEqual(["alpha-1"])
    await answer(1, "alpha-2")
    drafts.record("local-1", "alpha")

    expect(drafts.sessionFor("local-1")).toBe("alpha-2")
    expect(createdFor).toEqual(["alpha", "alpha", "beta"])
  })

  it("hands New session the ready spare, creating nothing", async () => {
    const { drafts, answer, creates } = backingHost()
    drafts.follow("thread-a", "alpha")
    await answer(0, "spare")

    drafts.record("local-1", "alpha")

    expect(drafts.sessionFor("local-1")).toBe("spare")
    expect(creates).toHaveLength(1)
  })

  it("hands New session the spare still being made, creating nothing", async () => {
    const { drafts, answer, creates } = backingHost()
    drafts.follow("thread-a", "alpha")

    drafts.record("local-1", "alpha")
    expect(creates).toHaveLength(1)
    await answer(0, "spare")

    expect(drafts.sessionFor("local-1")).toBe("spare")
  })

  it.each([
    {
      case: "a stale spare's successor still being made",
      visible: true,
      gets: "the successor",
    },
    {
      case: "its own Session in place of a stale spare with no successor",
      visible: false,
      gets: "its own",
    },
  ])(
    "hands New session $case, never the stale spare",
    async ({ visible, gets }) => {
      const clock = useFakeClock()
      const { drafts, answer, creates, closed, setVisible } = backingHost()
      onTestFinished(drafts.watch())
      drafts.follow("thread-a", "alpha")
      await answer(0, "stale")
      setVisible(visible)
      await clock.advance(MAX_AGE)
      expect(creates).toHaveLength(visible ? 2 : 1)

      drafts.record("local-1", "alpha")

      expect(closed).toEqual(["stale"])
      expect(drafts.sessionFor("local-1")).toBeUndefined()
      expect(creates).toHaveLength(2)
      await answer(1, gets)
      expect(drafts.sessionFor("local-1")).toBe(gets)
    }
  )

  it.each([
    {
      case: "its turn ends",
      end: (host: ReturnType<typeof backingHost>) =>
        host.stated("spare", "idle"),
    },
    {
      case: "the operator leaves it",
      end: (host: ReturnType<typeof backingHost>) =>
        host.drafts.follow("thread-b", "alpha"),
    },
  ])(
    "makes no spare while a draft's first turn runs, and one once $case",
    async ({ end }) => {
      const host = backingHost()
      const { drafts, answer, createdFor, stated } = host
      drafts.follow("thread-a", "alpha")
      await answer(0, "spare")
      drafts.record("local-1", "alpha")
      await drafts.claim("local-1")
      // The thread now shows the Session its first message runs in.
      drafts.follow("local-1", "alpha")
      // Idle before anything ran is no turn ending.
      stated("spare", "idle")
      stated("spare", "running")
      expect(createdFor).toEqual(["alpha"])

      end(host)

      expect(createdFor).toEqual(["alpha", "alpha"])
    }
  )

  it("makes an unsent draft's Session its Agent's spare once the draft is left for another of its Sessions", async () => {
    const { drafts, answer, createdFor, closed } = backingHost()
    drafts.follow("thread-a", "alpha")
    await answer(0, "spare")
    drafts.record("local-1", "alpha")
    drafts.follow("local-1")

    drafts.follow("thread-a", "alpha")
    drafts.record("local-2", "alpha")

    expect(closed).toEqual([])
    expect(createdFor).toEqual(["alpha"])
    expect(drafts.sessionFor("local-2")).toBe("spare")
  })

  it("replaces a stale spare, making the new one before ending the old", async () => {
    const clock = useFakeClock()
    const { drafts, answer, creates, held, closed } = backingHost()
    onTestFinished(drafts.watch())
    drafts.follow("thread-a", "alpha")
    await answer(0, "first")

    await clock.advance(MAX_AGE - CHECK_EVERY)
    expect(creates).toHaveLength(1)
    await clock.advance(CHECK_EVERY)
    expect(creates).toHaveLength(2)
    expect(closed).toEqual([])
    await answer(1, "second")

    expect(closed).toEqual(["first"])
    expect([...held]).toEqual(["second"])
  })

  it("makes no spare while the tab is hidden, and makes the Agent on screen's as the tab is shown", async () => {
    const { drafts, createdFor, setVisible } = backingHost()
    onTestFinished(drafts.watch())
    setVisible(false)

    drafts.follow("thread-a", "alpha")
    expect(createdFor).toEqual([])

    setVisible(true)
    expect(createdFor).toEqual(["alpha"])
  })

  it("replaces no stale spare while the tab is hidden, and replaces it as the tab is shown", async () => {
    const clock = useFakeClock()
    const { drafts, answer, creates, setVisible } = backingHost()
    onTestFinished(drafts.watch())
    drafts.follow("thread-a", "alpha")
    await answer(0, "first")

    setVisible(false)
    await clock.advance(MAX_AGE * 3)
    expect(creates).toHaveLength(1)

    setVisible(true)
    expect(creates).toHaveLength(2)
  })

  it("recreates a lost spare once, then keeps none for its Agent", async () => {
    const { drafts, answer, createdFor, gone, warn } = backingHost()
    drafts.follow("thread-a", "alpha")
    await answer(0, "first")
    gone.get("first")!()
    await answer(1, "second")
    expect(createdFor).toEqual(["alpha", "alpha"])

    gone.get("second")!()
    drafts.follow("thread-a2", "alpha")

    expect(createdFor).toEqual(["alpha", "alpha"])
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it("forgets the lost spare of an Agent off screen, making it no other", async () => {
    const { drafts, answer, createdFor, gone, held } = backingHost()
    drafts.follow("thread-a", "alpha")
    await answer(0, "alpha-1")
    drafts.follow("thread-b", "beta")
    await answer(1, "beta-1")

    gone.get("alpha-1")!()

    expect(createdFor).toEqual(["alpha", "beta"])
    expect([...held]).toEqual(["beta-1"])
  })

  it("waits out a backoff after its Agent's spare is refused, before trying again", async () => {
    const clock = useFakeClock()
    const { drafts, refuse, createdFor } = backingHost()
    onTestFinished(drafts.watch())
    drafts.follow("thread-a", "alpha")
    await refuse(0)

    await clock.advance(CHECK_EVERY - 1)
    drafts.follow("thread-a2", "alpha")
    expect(createdFor).toEqual(["alpha"])

    await clock.advance(1)
    expect(createdFor).toEqual(["alpha", "alpha"])
  })

  it("retries the Agent's spare briefly when its create failed for now", async () => {
    const clock = useFakeClock()
    const { drafts, refuse, createdFor } = backingHost()
    onTestFinished(drafts.watch())
    drafts.follow("thread-a", "alpha")
    await refuse(0, UNAVAILABLE)

    await clock.advance(RETRY_FIRST - 1)
    expect(createdFor).toEqual(["alpha"])
    await clock.advance(1)
    expect(createdFor).toEqual(["alpha", "alpha"])
  })

  it("holds back neither New session's own create nor another Agent's spare after a refused spare", async () => {
    const { drafts, refuse, createdFor } = backingHost()
    drafts.follow("thread-a", "alpha")
    await refuse(0)

    drafts.record("local-1", "alpha")
    expect(createdFor).toEqual(["alpha", "alpha"])

    drafts.follow("thread-b", "beta")
    expect(createdFor).toEqual(["alpha", "alpha", "beta"])
  })
})

describe("the hint that the operator may pick an Agent next", () => {
  it("starts that Agent's spare, which its New session then takes", async () => {
    const { drafts, answer, createdFor } = backingHost()
    drafts.follow("thread-a", "alpha")
    await answer(0, "alpha-1")

    drafts.prepare("beta")
    await answer(1, "beta-1")
    drafts.record("local-1", "beta")

    expect(createdFor).toEqual(["alpha", "beta"])
    expect(drafts.sessionFor("local-1")).toBe("beta-1")
  })

  it.each([
    {
      case: "the creator",
      agentId: CREATOR,
      before: async () => undefined,
    },
    {
      case: "the Agent on screen, whose stale spare only its renewal replaces",
      agentId: "alpha",
      before: async (
        _host: ReturnType<typeof backingHost>,
        clock: ReturnType<typeof useFakeClock>
      ) => clock.advance(MAX_AGE),
    },
    {
      case: "an Agent with a spare",
      agentId: "beta",
      before: async ({ drafts, answer }: ReturnType<typeof backingHost>) => {
        drafts.prepare("beta")
        await answer(1, "beta-1")
      },
    },
    {
      case: "an Agent whose spare is being made",
      agentId: "beta",
      before: async ({ drafts }: ReturnType<typeof backingHost>) =>
        drafts.prepare("beta"),
    },
    {
      case: "an Agent backing off after its spare was refused",
      agentId: "beta",
      before: async ({ drafts, refuse }: ReturnType<typeof backingHost>) => {
        drafts.prepare("beta")
        await refuse(1)
      },
    },
    {
      case: "a hidden tab",
      agentId: "beta",
      before: async ({ setVisible }: ReturnType<typeof backingHost>) =>
        setVisible(false),
    },
  ])("makes nothing for $case", async ({ agentId, before }) => {
    const clock = useFakeClock()
    const host = backingHost()
    host.drafts.follow("thread-a", "alpha")
    await host.answer(0, "alpha-1")
    await before(host, clock)
    const made = host.createdFor.length

    host.drafts.prepare(agentId)

    expect(host.createdFor).toHaveLength(made)
  })

  it("replaces an Agent's stale spare", async () => {
    const clock = useFakeClock()
    const { drafts, answer, createdFor, closed } = backingHost()
    drafts.follow("thread-a", "alpha")
    drafts.prepare("beta")
    await answer(1, "beta-1")
    await clock.advance(MAX_AGE)

    drafts.prepare("beta")

    expect(closed).toEqual(["beta-1"])
    expect(createdFor).toEqual(["alpha", "beta", "beta"])
  })
})

describe("a draft whose create failed for now", () => {
  it("gains its Session on a retry, backing off, and tells the composer", async () => {
    const clock = useFakeClock()
    const { drafts, answer, refuse, createdFor } = backingHost()
    onTestFinished(drafts.watch())
    drafts.record("local-1", "alpha")
    await refuse(0, UNAVAILABLE)

    await clock.advance(RETRY_FIRST - 1)
    expect(createdFor).toEqual(["alpha"])
    await clock.advance(1)
    expect(createdFor).toEqual(["alpha", "alpha"])
    await refuse(1, UNAVAILABLE)
    await clock.advance(RETRY_FIRST * 2 - 1)
    expect(createdFor).toHaveLength(2)
    await clock.advance(1)
    expect(createdFor).toHaveLength(3)

    const heard = vi.fn()
    drafts.subscribe(heard)
    await answer(2, "back")

    expect(drafts.sessionFor("local-1")).toBe("back")
    expect(heard).toHaveBeenCalled()
  })

  it.each([
    {
      case: "the gateway's temporarily unavailable code",
      error: UNAVAILABLE,
      retried: true,
    },
    {
      case: "an error named temporarily_unavailable",
      error: { code: -32603, data: { code: "temporarily_unavailable" } },
      retried: true,
    },
    {
      case: "a connection that closed under it",
      error: new AcpConnectionClosedError(),
      retried: true,
    },
    { case: "invalid params", error: { code: -32602 }, retried: false },
    { case: "a Session not found", error: { code: -32002 }, retried: false },
    {
      case: "authentication required",
      error: { code: -32000 },
      retried: false,
    },
    { case: "a plain failure", error: new Error("refused"), retried: false },
  ])(
    "tries a draft again after $case: $retried",
    async ({ error, retried }) => {
      const clock = useFakeClock()
      const { drafts, refuse, createdFor } = backingHost()
      onTestFinished(drafts.watch())
      drafts.record("local-1", "alpha")
      await refuse(0, error)

      await clock.advance(RETRY_MAX)

      expect(createdFor).toHaveLength(retried ? 2 : 1)
    }
  )

  it.each([
    {
      case: "left",
      stop: (drafts: AosDraftRegistry) => drafts.follow("thread-b", "beta"),
      created: ["alpha", "beta"],
    },
    {
      case: "sent, its first message creating the Session",
      stop: (drafts: AosDraftRegistry) => drafts.claim("local-1"),
      created: ["alpha"],
    },
  ])("stops retrying once the draft is $case", async ({ stop, created }) => {
    const clock = useFakeClock()
    const { drafts, refuse, createdFor } = backingHost()
    onTestFinished(drafts.watch())
    drafts.record("local-1", "alpha")
    await refuse(0, UNAVAILABLE)

    void stop(drafts)
    await clock.advance(RETRY_MAX * 4)

    expect(createdFor).toEqual(created)
  })

  it.each([
    {
      case: "a draft",
      open: (drafts: AosDraftRegistry) => drafts.record("local-1", "alpha"),
    },
    {
      case: "a spare",
      open: (drafts: AosDraftRegistry) => drafts.follow("thread-a", "alpha"),
    },
  ])(
    "retries $case at once when the connection comes back",
    async ({ open }) => {
      useFakeClock()
      const host = backingHost()
      onTestFinished(host.drafts.watch())
      open(host.drafts)
      await host.refuse(0, new AcpConnectionClosedError())
      expect(host.createdFor).toEqual(["alpha"])

      host.recover()

      expect(host.createdFor).toEqual(["alpha", "alpha"])
    }
  )
})
