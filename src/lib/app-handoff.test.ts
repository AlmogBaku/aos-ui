import { describe, expect, it } from "vitest"

import {
  arrivalAppLink,
  canOpenInApp,
  isAppPlatform,
  readOpenLinksInApp,
  writeOpenLinksInApp,
} from "./app-handoff"

const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 15_2) Safari/605.1.15"

const arrival = {
  pathname: "/agent-a/session-1",
  navigationType: "navigate",
  enabled: true,
  platform: true,
}

describe("arrivalAppLink", () => {
  it.each([
    ["a fresh Session link", {}, "aos:/agent-a/session-1"],
    [
      "a localized Session link",
      { pathname: "/he/agent-a/session-1" },
      "aos:/agent-a/session-1",
    ],
    [
      "ids that need encoding",
      { pathname: "/agent%20a/s%2F1" },
      "aos:/agent%20a/s%2F1",
    ],
    ["a reload", { navigationType: "reload" }, undefined],
    ["a step back or forward", { navigationType: "back_forward" }, undefined],
    ["the preference off", { enabled: false }, undefined],
    ["a platform without the app", { platform: false }, undefined],
    ["an Agent without a Session", { pathname: "/agent-a" }, undefined],
    ["the workspace root", { pathname: "/" }, undefined],
  ])("hands %s to the app only when it should", (_, input, expected) => {
    expect(arrivalAppLink({ ...arrival, ...input })).toBe(expected)
  })
})

describe("isAppPlatform", () => {
  it.each([
    ["Mozilla/5.0 (Macintosh; Intel Mac OS X 15_2) Safari/605.1.15", true],
    ["Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X)", true],
    ["Mozilla/5.0 (iPad; CPU OS 18_2 like Mac OS X)", true],
    ["Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0", false],
    ["Mozilla/5.0 (Linux; Android 15) Chrome/131.0 Mobile", false],
  ])("names %s a platform the app runs on: %s", (userAgent, expected) => {
    expect(isAppPlatform(userAgent)).toBe(expected)
  })
})

describe("canOpenInApp", () => {
  const page = (origin: string, extra: object = {}) =>
    ({
      location: { origin },
      navigator: { userAgent: MAC },
      ...extra,
    }) as unknown as typeof globalThis

  it.each([
    ["a browser on a Mac", page("https://aos.example"), true],
    [
      "the app's own page on a Mac",
      page("tauri://localhost", { __TAURI_INTERNALS__: {} }),
      false,
    ],
  ])("offers the hand-off from %s: %s", (_, scope, expected) => {
    expect(canOpenInApp(scope)).toBe(expected)
  })
})

describe("the open-links-in-app preference", () => {
  it("starts off, and is kept per browser until turned off again", () => {
    const store = new Map<string, string>()
    const storage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
      removeItem: (key: string) => void store.delete(key),
    }

    expect(readOpenLinksInApp(storage)).toBe(false)
    writeOpenLinksInApp(true, storage)
    expect(readOpenLinksInApp(storage)).toBe(true)
    writeOpenLinksInApp(false, storage)
    expect(readOpenLinksInApp(storage)).toBe(false)
    expect(store.size).toBe(0)
  })
})
