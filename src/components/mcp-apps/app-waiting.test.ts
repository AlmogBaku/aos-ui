import { describe, expect, it } from "vitest"

import { MAX_WAITING_BYTES, createWaitingStore } from "./app-waiting"

const view = { agentId: "aos-test", sessionId: "s-41", toolCallId: "call-1" }

function memoryStorage(): Storage {
  const entries = new Map<string, string>()
  return {
    get length() {
      return entries.size
    },
    clear: () => entries.clear(),
    getItem: (key) => entries.get(key) ?? null,
    key: (index) => [...entries.keys()][index] ?? null,
    removeItem: (key) => void entries.delete(key),
    setItem: (key, value) => void entries.set(key, value),
  }
}

describe("createWaitingStore", () => {
  it("gives a view back its own items alone", () => {
    const store = createWaitingStore(memoryStorage())
    expect(store.keep(view, [{ note: "use the 2026 prices" }])).toBe(true)

    expect(store.take(view)).toEqual([{ note: "use the 2026 prices" }])
    expect(store.take({ ...view, toolCallId: "call-2" })).toEqual([])
    expect(store.take({ ...view, sessionId: "s-42" })).toEqual([])
    expect(
      store.take({
        agentId: view.agentId,
        sessionId: view.sessionId,
        artifactId: "a-1",
      })
    ).toEqual([])
  })

  it("forgets on an empty list and refuses a list over the limit", () => {
    const store = createWaitingStore(memoryStorage())
    store.keep(view, [{ note: "kept" }])

    const tooLarge = [{ note: "x".repeat(MAX_WAITING_BYTES) }]
    expect(store.keep(view, tooLarge)).toBe(false)
    expect(store.take(view)).toEqual([{ note: "kept" }])

    expect(store.keep(view, [])).toBe(true)
    expect(store.take(view)).toEqual([])
  })
})
