import { describe, expect, it } from "vitest"

import type { TailnetState } from "@/runtime-adapters/contracts"
import { useFakeClock } from "../../../test/support/fake-clock"

import { watchTailnet } from "./tailnet-watch"

describe("watchTailnet", () => {
  it("polls while the node waits for a sign-in and stops once it is running", async () => {
    const clock = useFakeClock()
    const answers: TailnetState[] = [
      { state: "starting" },
      { state: "needs_login", loginUrl: "https://login.example.test/a" },
      { state: "running", url: "https://gateway.example.test" },
    ]
    let reads = 0
    const seen: (TailnetState | undefined)[] = []
    const stop = watchTailnet({
      read: async () => answers[Math.min(reads++, answers.length - 1)]!,
      onState: (state) => seen.push(state),
      pollMs: 10,
    })

    await clock.advance(0)
    await clock.advance(10)
    await clock.advance(10)
    expect(seen.map((state) => state?.state)).toEqual([
      "starting",
      "needs_login",
      "running",
    ])

    await clock.advance(100)
    expect(reads).toBe(3)
    stop()
  })
})
