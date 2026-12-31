import { render } from "@testing-library/react"
import { afterEach, describe, expect, it } from "vitest"

import { fakeShell, shellStatus } from "@/host/fake-shell.test-helpers"
import { createAppHost, setHostForTesting } from "@/host/host"

import { WorkspaceAgentTile } from "./workspace-agent-tile"

/** An iPhone that records its taps. */
function stubPhone() {
  const { bridge } = fakeShell({ status: shellStatus({ os: "ios" }) })
  const taps: unknown[] = []
  setHostForTesting(
    createAppHost(
      {
        ...bridge,
        channel: async () => ({}),
        invoke: async <T,>(command: string, args?: Record<string, unknown>) => {
          if (command.startsWith("plugin:haptics|")) taps.push(args)
          return undefined as T
        },
      },
      shellStatus({ os: "ios" })
    )
  )
  return taps
}

afterEach(() => setHostForTesting(undefined))

describe("WorkspaceAgentTile", () => {
  it.each([
    ["the watched run ends", { id: "s1", status: "idle" }, [{ style: "soft" }]],
    ["it fails", { id: "s1", status: "failed" }, []],
    ["it asks for an answer", { id: "s1", status: "waiting-for-input" }, []],
    ["another Session is opened", { id: "s2", status: "idle" }, []],
  ])("taps the phone only for a finished run: %s", (_, next, expected) => {
    const taps = stubPhone()
    const tile = (watches: { id: string; status: string }) => (
      <WorkspaceAgentTile
        agent={{ id: "a", avatar: "ring/blue" }}
        watches={watches}
        tells
      />
    )
    const { rerender } = render(tile({ id: "s1", status: "running" }))
    rerender(tile(next))
    expect(taps).toEqual(expected)
  })
})
