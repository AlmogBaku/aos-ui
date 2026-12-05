import { expect, it } from "vitest"

import { requestedSettingsTab } from "./settings-tab"

it.each([
  ["?tab=agents", "agents"],
  ["?tab=notifications", "notifications"],
  ["", undefined],
  ["?tab=elsewhere", undefined],
] as const)("the page address %j names the tab %s", (search, tab) => {
  expect(requestedSettingsTab(search)).toBe(tab)
})
