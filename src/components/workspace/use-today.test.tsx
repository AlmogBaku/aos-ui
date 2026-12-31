import { act, renderHook } from "@testing-library/react"
import { expect, it, vi } from "vitest"

import { useFakeClock } from "../../../test/support/fake-clock"
import { useToday } from "./use-today"

it("turns with the day and at no other time", async () => {
  const clock = useFakeClock()
  vi.setSystemTime(new Date(2026, 0, 1, 23, 50))
  const { result } = renderHook(() => useToday())
  const first = result.current

  await act(() => clock.advance(5 * 60_000))
  expect(result.current).toBe(first)

  await act(() => clock.advance(10 * 60_000))
  expect(result.current.getDate()).toBe(2)
})
