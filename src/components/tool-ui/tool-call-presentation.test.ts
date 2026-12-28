import { describe, expect, it } from "vitest"

import { toolSubject } from "./tool-call-presentation"

describe("toolSubject", () => {
  it.each([
    ["mcp__desktop__browser_open", { url: "https://a.test/" }, "browser open"],
    [
      "mcp__desktop__browser_screenshot",
      { name: "m-1a2b" },
      "browser screenshot",
    ],
    ["mcp__desktop__browser_read", { name: "m-1a2b" }, "browser"],
    ["mcp__exa__web_search", { query: "socks" }, "socks"],
    ["my_tool", { name: "report" }, "report"],
    ["my_tool", {}, "my_tool"],
  ])("%s with %o reads as %s", (toolName, args, subject) => {
    expect(toolSubject({ toolName, args })).toBe(subject)
  })
})
