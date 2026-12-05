import { describe, expect, it, vi } from "vitest"

import { useFakeClock } from "../test/support/fake-clock"
import { withTailnetOrigin } from "./listener-origins"
import {
  watchTailnetOrigin,
  type LearnedTailnetOrigin,
  type TailnetWatchPlatform,
} from "./tailnet-origin"

const GATEWAY = "http://gateway:4100"
const GUEST_GATEWAY = "http://gateway:4101"
const running = (url: string) => ({ state: "running", url })

/**
 * A watch over `bases` on the fake clock, rereading after 100 ms while it
 * knows an origin and after 10 ms while it does not, every read answered by
 * the body `answers` holds for its URL at that moment (a thrown value is a
 * failed read), and every change and log line recorded.
 */
function watch(bases: string[], answers: Map<string, unknown>) {
  const changes: Array<LearnedTailnetOrigin | undefined> = []
  const log = vi.fn<TailnetWatchPlatform["log"]>()
  const readJson = vi.fn(async (url: string) => {
    const body = answers.get(url)
    if (body instanceof Error) throw body
    return body
  })
  const watching = watchTailnetOrigin({
    bases,
    intervalMs: 100,
    retryIntervalMs: 10,
    readJson,
    setTimer: (run, ms) => setTimeout(run, ms),
    clearTimer: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
    log,
    onChange: (learned) => changes.push(learned),
  })
  return { ...watching, changes, log, readJson }
}

const stateAt = (base: string) => `${base}/api/v1/tailscale`

describe("the gateway's tailnet address", () => {
  it("learns the running node's origin, picks up a rename on the next read, and drops it once the node stops running", async () => {
    const clock = useFakeClock()
    const answers = new Map<string, unknown>([
      [stateAt(GATEWAY), running("https://aos.tail1234.ts.net")],
    ])
    const watching = watch([GATEWAY], answers)
    await watching.ready
    expect(watching.current()).toEqual({
      origin: "https://aos.tail1234.ts.net",
      base: GATEWAY,
    })

    answers.set(stateAt(GATEWAY), running("https://agents.tail1234.ts.net"))
    await clock.advance(99)
    expect(watching.current()?.origin).toBe("https://aos.tail1234.ts.net")
    await clock.advance(1)
    expect(watching.current()?.origin).toBe("https://agents.tail1234.ts.net")

    answers.set(stateAt(GATEWAY), { state: "needs_login" })
    await clock.advance(100)
    expect(watching.current()).toBeUndefined()
    // One change per distinct value, none for a read that repeats one.
    expect(watching.changes.map((learned) => learned?.origin)).toEqual([
      "https://aos.tail1234.ts.net",
      "https://agents.tail1234.ts.net",
      undefined,
    ])
    watching.stop()
  })

  it("asks again soon while it knows no origin, and only at the slow interval once it does", async () => {
    const clock = useFakeClock()
    const answers = new Map<string, unknown>([
      [stateAt(GATEWAY), new Error("connection refused")],
    ])
    const watching = watch([GATEWAY], answers)
    await watching.ready
    const reads = () => watching.readJson.mock.calls.length
    expect(reads()).toBe(1)

    // Unreachable, then answering without a URL: the retry interval.
    answers.set(stateAt(GATEWAY), { state: "running" })
    await clock.advance(9)
    expect(reads()).toBe(1)
    await clock.advance(1)
    expect(reads()).toBe(2)

    // Known: nothing at the retry interval, the next read at the slow one.
    answers.set(stateAt(GATEWAY), running("https://aos.tail1234.ts.net"))
    await clock.advance(10)
    expect(reads()).toBe(3)
    expect(watching.current()?.origin).toBe("https://aos.tail1234.ts.net")
    await clock.advance(99)
    expect(reads()).toBe(3)

    // Lost while the gateway restarts: kept, and back to the retry interval.
    answers.set(stateAt(GATEWAY), new Error("connection refused"))
    await clock.advance(1)
    expect(reads()).toBe(4)
    expect(watching.current()?.origin).toBe("https://aos.tail1234.ts.net")
    await clock.advance(10)
    expect(reads()).toBe(5)
    watching.stop()
  })

  it.each([
    ["off", { state: "off" }],
    ["running without a URL", { state: "running" }],
  ])("learns nothing while the node is %s", async (_case, body) => {
    useFakeClock()
    const watching = watch([GATEWAY], new Map([[stateAt(GATEWAY), body]]))
    await watching.ready
    expect(watching.current()).toBeUndefined()
    expect(watching.changes).toEqual([])
    expect(watching.log).not.toHaveBeenCalled()
    watching.stop()
  })

  it("keeps the last address while the gateway cannot be read or answers no state, and logs that once", async () => {
    const clock = useFakeClock()
    const answers = new Map<string, unknown>([
      [stateAt(GATEWAY), running("https://aos.tail1234.ts.net")],
    ])
    const watching = watch([GATEWAY], answers)
    await watching.ready

    answers.set(stateAt(GATEWAY), new Error("connection refused"))
    await clock.advance(100)
    answers.set(stateAt(GATEWAY), { state: "running", url: "not a url" })
    await clock.advance(100)

    expect(watching.current()?.origin).toBe("https://aos.tail1234.ts.net")
    expect(watching.log).toHaveBeenCalledOnce()
    expect(watching.log.mock.calls[0]![0]).toContain(
      "keeping https://aos.tail1234.ts.net"
    )
    watching.stop()
  })

  it("reads each base in turn and maps the address to the one that answers it", async () => {
    useFakeClock()
    const watching = watch(
      [GUEST_GATEWAY, GATEWAY],
      new Map<string, unknown>([
        [stateAt(GUEST_GATEWAY), new Error("HTTP 404")],
        [stateAt(GATEWAY), running("https://aos.tail1234.ts.net/")],
      ])
    )
    await watching.ready
    expect(watching.current()).toEqual({
      origin: "https://aos.tail1234.ts.net",
      base: GATEWAY,
    })
    watching.stop()
  })

  it("reads no more once stopped", async () => {
    const clock = useFakeClock()
    const watching = watch(
      [GATEWAY],
      new Map([[stateAt(GATEWAY), { state: "off" }]])
    )
    await watching.ready
    watching.stop()
    await clock.advance(1_000)
    expect(watching.readJson).toHaveBeenCalledOnce()
  })
})

describe("the operator's origins with the tailnet address", () => {
  const SETTINGS: Record<string, string> = {
    AOS_UI_PUBLIC_ORIGIN:
      "https://agents.example.com,https://aos.tail1234.ts.net",
    AOS_UI_MCP_APP_SANDBOX_ORIGIN: "https://mcp-apps.example.com",
  }
  const env =
    (values: Record<string, string | undefined>) =>
    (name: string): string | undefined =>
      values[name]

  it("adds the address after every configured origin, which all stay", () => {
    expect(
      withTailnetOrigin(env(SETTINGS), "https://agents.tail1234.ts.net")
        .publicOrigins
    ).toEqual([
      "https://agents.example.com",
      "https://aos.tail1234.ts.net",
      "https://agents.tail1234.ts.net",
    ])
    expect(
      withTailnetOrigin(env(SETTINGS), "https://aos.tail1234.ts.net")
        .publicOrigins
    ).toEqual(["https://agents.example.com", "https://aos.tail1234.ts.net"])
  })

  it("stands alone while no origin is configured but the gateway is named", () => {
    const settings = {
      AOS_UI_MCP_APP_SANDBOX_ORIGIN: "https://aos.tail1234.ts.net:8443",
      AOS_UI_GATEWAY_TARGET: "http://127.0.0.1:4100",
    }
    expect(
      withTailnetOrigin(env(settings), "https://aos.tail1234.ts.net")
        .publicOrigins
    ).toEqual(["https://aos.tail1234.ts.net"])
  })

  it.each([
    ["shares the sandbox's host and port", "https://mcp-apps.example.com"],
    ["is loopback beside public pages", "https://localhost:8443"],
  ])("refuses an address that %s, as it would a listed one", (_case, url) => {
    expect(() => withTailnetOrigin(env(SETTINGS), url)).toThrow(
      /AOS_UI_PUBLIC_ORIGIN|AOS_UI_MCP_APP_SANDBOX_ORIGIN/u
    )
  })
})
