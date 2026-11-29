import { describe, expect, it } from "vitest"

import { resolveAppLink } from "./app-links"

describe("custom-scheme links", () => {
  it.each([
    ["aos:///agent-1/session-1", "/agent-1/session-1"],
    ["aos:/agent-1/session-1", "/agent-1/session-1"],
    ["aos:///agent%20one/session%2F1", "/agent%20one/session%2F1"],
  ])("navigates %s to the Session it names", (link, pathname) => {
    expect(resolveAppLink(link)).toBe(pathname)
  })

  it.each([
    // A host, or credentials or a port with one.
    "aos://gateway.example/agent-1/session-1",
    "aos://user@gateway.example/agent-1/session-1",
    "aos://gateway.example:8443/agent-1/session-1",
    // An address parameter, or anything else beside the path.
    "aos:///agent-1/session-1?address=https://evil.example",
    "aos:///agent-1/session-1?server=evil.example",
    "aos:///agent-1/session-1#https://evil.example",
    // An unknown path: none, an Agent alone, too deep, unrooted, or spelt
    // otherwise than the workspace writes it.
    "aos:///",
    "aos:///agent-1",
    "aos:///agent-1/session-1/extra",
    "aos:agent-1/session-1",
    "aos:////agent-1/session-1",
    "aos:///agent-1/session-1/",
    "aos:///%61gent-1/session-1",
    "aos:///agent-1/%E0%A4%A",
    // Another scheme.
    "https://gateway.example/agent-1/session-1",
    "aosx:///agent-1/session-1",
    "not a link",
  ])("drops %s", (link) => {
    expect(resolveAppLink(link)).toBeUndefined()
  })
})
