import { describe, expect, it, onTestFinished, vi } from "vitest"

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
          composer: { reset: vi.fn(async () => undefined) },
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

/** A spare this old is replaced, checked this often. */
const MAX_AGE = 1_000
const CHECK_EVERY = 100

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
  }
  let visible = true
  const visibilityListeners = new Set<() => void>()
  /** Answers the nth create and lets the registry take the answer. */
  const answer = async (index: number, sessionId: string) => {
    creates[index]?.resolve({ sessionId })
    await Promise.resolve()
  }
  /** Refuses the nth create and lets the registry hear it. */
  const refuse = async (index: number) => {
    creates[index]?.reject(new Error("provider_unavailable"))
    await Promise.resolve()
  }
  return {
    drafts: new AosDraftRegistry(host, {
      logger: { warn },
      maxAge: MAX_AGE,
      checkEvery: CHECK_EVERY,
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
    /** Shows or hides the tab, as `visibilitychange` reports it. */
    setVisible(next: boolean) {
      visible = next
      visibilityListeners.forEach((listener) => listener())
    },
  }
}

describe("AOS draft backing Sessions", () => {
  it("ends the Session of a draft slot opened again for another Agent", async () => {
    const { drafts, answer, held, closed } = backingHost()
    drafts.record("local-1", "alpha")
    await answer(0, "alpha-session")

    drafts.record("local-1", "beta")
    await answer(1, "beta-session")

    expect(closed).toEqual(["alpha-session"])
    expect([...held]).toEqual(["beta-session"])
    expect(drafts.sessionFor("local-1")).toBe("beta-session")
  })

  it("ends a Session whose draft was left while it was being made", async () => {
    const { drafts, answer, held, closed } = backingHost()
    drafts.record("local-1", "alpha")

    drafts.follow("session-elsewhere")
    await answer(0, "alpha-session")

    expect(closed).toEqual(["alpha-session"])
    expect(held.size).toBe(0)
    expect(drafts.sessionFor("local-1")).toBeUndefined()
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

describe("the spare Session kept for the Agent on screen", () => {
  it("keeps one, for the Agent on screen alone, and none for the creator", async () => {
    const { drafts, answer, createdFor, held, closed } = backingHost()
    drafts.follow("thread-a", "alpha")
    drafts.follow("thread-a2", "alpha")
    drafts.follow("thread-b", "beta")
    drafts.follow("thread-a", "alpha")
    await answer(0, "alpha-1")
    await answer(1, "beta-1")
    await answer(2, "alpha-2")

    expect(createdFor).toEqual(["alpha", "beta", "alpha"])
    expect(closed).toEqual(["alpha-1", "beta-1"])
    expect([...held]).toEqual(["alpha-2"])

    drafts.follow("thread-c", CREATOR)

    expect(createdFor).toHaveLength(3)
    expect(closed).toEqual(["alpha-1", "beta-1", "alpha-2"])
    expect(held.size).toBe(0)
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

  it("makes a fresh spare once an unsent draft is left for its Agent, ending the draft's Session", async () => {
    const { drafts, answer, createdFor, closed } = backingHost()
    drafts.follow("thread-a", "alpha")
    await answer(0, "spare")
    drafts.record("local-1", "alpha")
    drafts.follow("local-1")
    expect(createdFor).toEqual(["alpha"])

    drafts.follow("thread-a", "alpha")

    expect(closed).toEqual(["spare"])
    expect(createdFor).toEqual(["alpha", "alpha"])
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
