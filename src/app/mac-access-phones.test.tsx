import { act, cleanup, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

import type { AppMacAccess } from "@/host"
import { en } from "@/lib/i18n/dictionaries/en"

import { MacPhones } from "./mac-access-phones"

beforeEach(() => void vi.useFakeTimers())
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

/** One second at a time, so the page draws in between. */
async function pass(minutes: number) {
  for (let second = 0; second < minutes * 60; second += 1)
    await act(() => vi.advanceTimersByTimeAsync(1000))
}

it("makes a new code before the one on the screen ends", async () => {
  const words = en.nativeApp.macAccess.phones
  let made = 0
  const access = {
    pair: async () => `aos://pair-mac/?code=${(made += 1)}`,
  } as AppMacAccess
  render(
    <MacPhones
      phones={[]}
      mayPair
      access={access}
      busy={false}
      inUse={false}
      onPaired={async () => {}}
      remove={async () => true}
      locale="en"
      dictionary={en}
      rowClassName=""
    />
  )
  const code = () => screen.getByRole("img", { name: words.code }).innerHTML
  await act(async () =>
    screen.getByRole("button", { name: words.start }).click()
  )
  const first = code()
  await pass(8)
  expect(code()).toBe(first)
  await pass(2)
  expect(code()).not.toBe(first)
  expect(made).toBe(2)
})
