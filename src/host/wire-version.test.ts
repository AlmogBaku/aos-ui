import { describe, expect, it } from "vitest"

import { olderSide } from "./wire-version"

describe("olderSide", () => {
  it.each([
    ["2.0.0", "1.4.0", "app"],
    ["1.0.0", "2.0.0", "deployment"],
    // A gateway before 1.0.0 announced no release version.
    [undefined, "1.0.0", "deployment"],
  ] as const)("gateway %s, app %s: the %s is older", (gateway, app, older) => {
    expect(olderSide(gateway, app)).toBe(older)
  })
})
