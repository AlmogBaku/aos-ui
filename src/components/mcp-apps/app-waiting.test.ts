import { describe, expect, it } from "vitest"

import { MAX_WAITING_BYTES, createWaitingStore } from "./app-waiting"

const view = {
  agentId: "aos-test",
  sessionId: "s-41",
  toolCallId: "call-1",
  fileId: "1a2b000000000000",
}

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
  it.each([
    [
      "the same file from another tool call",
      true,
      {},
      { toolCallId: "call-2" },
    ],
    ["another file", false, {}, { fileId: "9f2c000000000000" }],
    ["another Session", false, {}, { sessionId: "s-42" }],
    [
      "another tool call, where neither shows a file",
      false,
      { fileId: undefined },
      { toolCallId: "call-2", fileId: undefined },
    ],
  ])("%s gets what one view kept: %s", (_case, kept, keeper, taker) => {
    const store = createWaitingStore(memoryStorage())
    expect(store.keep({ ...view, ...keeper }, [{ note: "2026 prices" }])).toBe(
      true
    )

    expect(store.take({ ...view, ...taker })).toEqual(
      kept ? [{ note: "2026 prices" }] : []
    )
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
