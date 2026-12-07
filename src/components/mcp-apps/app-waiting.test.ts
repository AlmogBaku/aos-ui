import { describe, expect, it } from "vitest"

import {
  MAX_WAITING_BYTES,
  createWaitingStore,
  waitingScope,
} from "./app-waiting"

const encode = (value: unknown) =>
  btoa(JSON.stringify(value))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/u, "")
const token = (files: Record<string, string>) =>
  `${encode({ alg: "EdDSA" })}.${encode({ sub: "operator", files })}.signature`
const target = { agentId: "aos-test", sessionId: "s-41" }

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

describe("waitingScope", () => {
  it.each([
    ["no identity", undefined, false],
    [
      "an identity naming another file",
      token({ path: "9f2c000000000000" }),
      false,
    ],
    ["text that is not a token", "not-a-token", false],
    ["an identity naming the file", token({ path: "1a2b000000000000" }), true],
  ])("keeps for %s", (_label, identity, kept) => {
    const scope = waitingScope(identity, target, "1a2b000000000000")
    expect(scope).toEqual(
      kept ? { ...target, fileId: "1a2b000000000000" } : undefined
    )
  })
})

describe("createWaitingStore", () => {
  const scope = { ...target, fileId: "1a2b000000000000" }

  it("gives back a Session's items for its file alone", () => {
    const store = createWaitingStore(memoryStorage())
    expect(store.keep(scope, [{ note: "use the 2026 prices" }])).toBe(true)

    expect(store.take(scope)).toEqual([{ note: "use the 2026 prices" }])
    expect(store.take({ ...scope, sessionId: "s-42" })).toEqual([])
    expect(store.take({ ...scope, fileId: "9f2c000000000000" })).toEqual([])
  })

  it("forgets on an empty list and refuses a list over the limit", () => {
    const store = createWaitingStore(memoryStorage())
    store.keep(scope, [{ note: "kept" }])

    const tooLarge = [{ note: "x".repeat(MAX_WAITING_BYTES) }]
    expect(store.keep(scope, tooLarge)).toBe(false)
    expect(store.take(scope)).toEqual([{ note: "kept" }])

    expect(store.keep(scope, [])).toBe(true)
    expect(store.take(scope)).toEqual([])
  })
})
