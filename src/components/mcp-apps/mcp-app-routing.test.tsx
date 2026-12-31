import { Menu } from "@base-ui/react/menu"
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import type { ReactNode } from "react"
import { afterEach, describe, expect, it, vi } from "vitest"

import {
  AosToolPresentation,
  isAosRichTool,
  type RichToolPart,
} from "@/components/tool-ui"
import { MenuPopup } from "@/components/ui/menu-popup"
import {
  McpAppOpenInterruptedError,
  type McpAppAdapter,
  type McpAppTarget,
} from "@/runtime-adapters/contracts"

import { useFakeClock } from "../../../test/support/fake-clock"
import { McpAppPipPanel } from "./mcp-app-card"
import { McpAppHostProvider, useMcpAppHost } from "./mcp-app-host"
import type { McpAppFrameProps } from "./mcp-app-frame"
import { MCP_APP_TOOL_ARTIFACT, mcpAppToolArtifact } from "./tool-part"

/** The App frame, which the side panel shares its name with. */
const FRAME = ["show_board app", { selector: "iframe" }] as const
const frames = vi.hoisted(() => [] as McpAppFrameProps[])
vi.mock("./mcp-app-frame", () => ({
  default: (props: McpAppFrameProps) => {
    frames.push(props)
    return <iframe aria-label={props.title} />
  },
}))

afterEach(() => {
  cleanup()
  frames.length = 0
})

const lastFrame = () => frames.at(-1)

function toolPart(
  overrides: Partial<RichToolPart> & Pick<RichToolPart, "toolName">
): RichToolPart {
  const args = overrides.args ?? {}
  return {
    type: "tool-call",
    toolCallId: `call-${overrides.toolName}`,
    args,
    argsText: JSON.stringify(args),
    status: { type: "complete" },
    result: "done",
    addResult: vi.fn(),
    resume: vi.fn(),
    respondToApproval: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  }
}

function adapter(
  open: McpAppAdapter["open"] = async () => ({ html: "<p>app</p>" })
) {
  return {
    open: vi.fn(open),
    callTool: vi.fn(),
    readResource: vi.fn(),
    renewFiles: vi.fn(),
    updateModelContext: vi.fn(),
  } satisfies McpAppAdapter
}

function renderHosted(part: RichToolPart, apps: McpAppAdapter | undefined) {
  return render(
    <McpAppHostProvider
      adapter={apps}
      agentId="researcher"
      sessionId="session-1"
    >
      <AosToolPresentation {...part} />
    </McpAppHostProvider>
  )
}

describe("MCP App routing", () => {
  it("counts an App-flagged call as rich content", () => {
    expect(
      isAosRichTool(
        toolPart({ toolName: "show_board", artifact: MCP_APP_TOOL_ARTIFACT })
      )
    ).toBe(true)
    expect(isAosRichTool(toolPart({ toolName: "show_board" }))).toBe(false)
  })

  it("hosts the App above the call's own inspectable details", async () => {
    const apps = adapter()
    renderHosted(
      toolPart({ toolName: "show_board", artifact: MCP_APP_TOOL_ARTIFACT }),
      apps
    )
    expect(await screen.findByLabelText(...FRAME)).toBeInTheDocument()
    expect(apps.open).toHaveBeenCalledWith(
      {
        agentId: "researcher",
        sessionId: "session-1",
        toolCallId: "call-show_board",
      },
      expect.any(AbortSignal)
    )
    expect(screen.getByRole("button", { name: /show_board/ })).toBeVisible()
  })

  it("names a view after the file its result shows, as the side panel does", async () => {
    const toolResult = {
      content: [],
      structuredContent: { value: { filename: "report.pdf" } },
    }
    renderHosted(
      toolPart({
        toolName: "present_artifact",
        artifact: MCP_APP_TOOL_ARTIFACT,
      }),
      adapter(async () => ({ html: "<p>app</p>", toolResult }))
    )
    expect(
      await screen.findByLabelText("report.pdf", { selector: "iframe" })
    ).toBeInTheDocument()
  })

  it("hands each view the call that last showed its file, so an earlier view follows the latest", async () => {
    const results: Record<string, unknown> = {
      "call-1": { filename: "Report.pdf", fileId: "report" },
      "call-2": { filename: "Report v2.pdf", fileId: "report" },
      "call-3": { filename: "notes.txt" },
    }
    const toolResult = (toolCallId: string) => ({
      content: [],
      structuredContent: { value: results[toolCallId] },
    })
    const parts = Object.keys(results).map((toolCallId) =>
      toolPart({
        toolName: "present_artifact",
        toolCallId,
        artifact: MCP_APP_TOOL_ARTIFACT,
        result: toolResult(toolCallId),
      })
    )
    const callOf = (target: McpAppTarget) =>
      "toolCallId" in target ? target.toolCallId : ""
    render(
      <McpAppHostProvider
        adapter={adapter(async (target) => ({
          html: "<p>app</p>",
          toolResult: toolResult(callOf(target)),
        }))}
        agentId="researcher"
        sessionId="session-1"
        messages={parts.map((part) => ({
          id: `message-${part.toolCallId}`,
          role: "assistant",
          content: [part],
        }))}
      >
        {parts.map((part) => (
          <AosToolPresentation key={part.toolCallId} {...part} />
        ))}
      </McpAppHostProvider>
    )
    await screen.findByLabelText("notes.txt", { selector: "iframe" })

    const revision = (toolCallId: string) =>
      frames.findLast((frame) => callOf(frame.target) === toolCallId)
        ?.filesRevision
    expect(revision("call-1")).toBe("call-2")
    expect(revision("call-2")).toBe("call-2")
    expect(revision("call-3")).toBeUndefined()
  })

  it("hosts a settled call that carries neither input nor result", async () => {
    // A guest receives an App call as its id, name, status, and flag alone.
    const apps = adapter()
    renderHosted(
      toolPart({
        toolName: "show_board",
        artifact: mcpAppToolArtifact({ input: false, settled: true }),
        result: undefined,
      }),
      apps
    )
    expect(await screen.findByLabelText(...FRAME)).toBeInTheDocument()
    expect(apps.open).toHaveBeenCalledOnce()
    expect(screen.queryByRole("button", { name: /show_board/ })).toBeNull()
  })

  it("mounts a running call's view at once and completes it at settle", async () => {
    const result = { content: [{ type: "text" as const, text: "done" }] }
    let settled = false
    const apps = adapter(async () =>
      settled
        ? {
            html: "<p>app</p>",
            toolInput: { board: "launch" },
            toolResult: result,
          }
        : { html: "<p>app</p>" }
    )
    const running = toolPart({
      toolName: "show_board",
      args: {},
      argsText: "",
      artifact: MCP_APP_TOOL_ARTIFACT,
      result: undefined,
      status: { type: "running" },
    })
    const { rerender } = renderHosted(running, apps)
    expect(await screen.findByLabelText(...FRAME)).toBeInTheDocument()
    expect(lastFrame()?.input).toBeUndefined()
    expect(lastFrame()?.result).toBeUndefined()

    const args = { board: "launch" }
    const withInput = {
      ...running,
      args,
      argsText: JSON.stringify(args),
      artifact: mcpAppToolArtifact({ input: true, settled: false }),
    }
    rerender(
      <McpAppHostProvider
        adapter={apps}
        agentId="researcher"
        sessionId="session-1"
      >
        <AosToolPresentation {...withInput} />
      </McpAppHostProvider>
    )
    expect(lastFrame()?.input).toEqual(args)
    expect(apps.open).toHaveBeenCalledOnce()

    settled = true
    rerender(
      <McpAppHostProvider
        adapter={apps}
        agentId="researcher"
        sessionId="session-1"
      >
        <AosToolPresentation
          {...withInput}
          result="done"
          status={{ type: "complete" }}
          artifact={mcpAppToolArtifact({ input: true, settled: true })}
        />
      </McpAppHostProvider>
    )
    await waitFor(() => expect(lastFrame()?.result).toEqual(result))
    expect(apps.open).toHaveBeenCalledTimes(2)
    const views = new Set(frames.map((frame) => frame.view))
    expect(views.size).toBe(1)
  })

  it.each([
    [
      "the input the gateway recorded to a view given files",
      true,
      { title: "Q3" },
    ],
    [
      "the call's own arguments to any other view",
      false,
      { path: "/srv/reports/q3.pdf", title: "Q3" },
    ],
  ])("hands %s", async (_label, withFiles, input) => {
    const files = {
      addresses: { path: `${window.location.origin}/files/path?token=p` },
    }
    const apps = adapter(async () => ({
      html: "<p>app</p>",
      toolInput: { title: "Q3" },
      ...(withFiles ? { files } : {}),
    }))
    renderHosted(
      toolPart({
        toolName: "show_board",
        args: { path: "/srv/reports/q3.pdf", title: "Q3" },
        artifact: MCP_APP_TOOL_ARTIFACT,
      }),
      apps
    )
    expect(await screen.findByLabelText(...FRAME)).toBeInTheDocument()
    expect(lastFrame()?.input).toEqual(input)
  })

  describe("when the view does not open", () => {
    const part = toolPart({
      toolName: "show_board",
      artifact: MCP_APP_TOOL_ARTIFACT,
    })
    const interrupted = async () => {
      throw new McpAppOpenInterruptedError()
    }
    const tryAgain = () => screen.queryByRole("button", { name: "Try again" })
    /** Past every automatic retry. */
    const RETRIES_OVER = 60_000

    it("recovers by itself from an interruption, loading meanwhile", async () => {
      const clock = useFakeClock()
      const apps = adapter()
      apps.open.mockImplementationOnce(interrupted)
      renderHosted(part, apps)
      await act(() => clock.advance(500))
      expect(apps.open).toHaveBeenCalledTimes(1)
      expect(screen.getByText("Loading the app…")).toBeVisible()

      await act(() => clock.advance(RETRIES_OVER))
      expect(screen.getByLabelText(...FRAME)).toBeInTheDocument()
      expect(apps.open).toHaveBeenCalledTimes(2)
    })

    it("says a refused view is unavailable, keeps the call, and does not ask again", async () => {
      const clock = useFakeClock()
      const apps = adapter(async () => {
        throw new Error("gone")
      })
      renderHosted(part, apps)
      await act(() => clock.advance(RETRIES_OVER))
      expect(apps.open).toHaveBeenCalledTimes(1)
      expect(
        screen.getByRole("status", { name: /The app could not be shown\./ })
      ).toBeVisible()
      expect(screen.getByRole("button", { name: /show_board/ })).toBeVisible()
      expect(tryAgain()).toBeNull()
    })

    it.each([
      ["mcp__my_mac__show_screen", /Your Mac isn’t reachable\./],
      ["mcp__board__show_board", /The app could not be shown\./],
    ])("names what %s could not reach", async (toolName, notice) => {
      const clock = useFakeClock()
      renderHosted(
        toolPart({ toolName, artifact: MCP_APP_TOOL_ARTIFACT }),
        adapter(interrupted)
      )
      await act(() => clock.advance(RETRIES_OVER))
      expect(screen.getByRole("status", { name: notice })).toBeVisible()
      expect(tryAgain()).toBeVisible()
    })

    it("stops asking once the card is gone", async () => {
      const clock = useFakeClock()
      const apps = adapter(interrupted)
      const { unmount } = renderHosted(part, apps)
      await act(() => clock.advance(0))
      unmount()
      await clock.advance(RETRIES_OVER)
      expect(apps.open).toHaveBeenCalledTimes(1)
    })

    it("starts over on Try again, after its retries run out or its sandbox fails", async () => {
      const clock = useFakeClock()
      const apps = adapter()
      for (let tries = 0; tries < 4; tries++)
        apps.open.mockImplementationOnce(interrupted)
      renderHosted(part, apps)
      await act(() => clock.advance(RETRIES_OVER))
      expect(apps.open).toHaveBeenCalledTimes(4)

      fireEvent.click(tryAgain()!)
      expect(screen.getByText("Loading the app…")).toBeVisible()
      expect(document.body).not.toHaveFocus()
      await act(() => clock.advance(0))
      expect(screen.getByLabelText(...FRAME)).toBeInTheDocument()

      act(() => lastFrame()?.onUnavailable?.())
      await act(() => clock.advance(RETRIES_OVER))
      expect(apps.open).toHaveBeenCalledTimes(5)
      fireEvent.click(tryAgain()!)
      await act(() => clock.advance(0))
      expect(screen.getByLabelText(...FRAME)).toBeInTheDocument()
    })
  })

  it.each([
    ["an unflagged call", { toolName: "show_board" }, true],
    [
      "a flagged call with no App host",
      { toolName: "show_board", artifact: MCP_APP_TOOL_ARTIFACT },
      false,
    ],
  ])("falls back to the ordinary call for %s", (_label, overrides, hosted) => {
    const apps = adapter()
    renderHosted(toolPart(overrides), hosted ? apps : undefined)
    expect(apps.open).not.toHaveBeenCalled()
    expect(screen.queryByLabelText(...FRAME)).toBeNull()
    expect(screen.getByRole("button", { name: /show_board/ })).toBeVisible()
  })
})

describe("MCP App side panel", () => {
  const part = toolPart({
    toolName: "show_board",
    artifact: MCP_APP_TOOL_ARTIFACT,
  })

  /** The call's Session: its message, while rendered, and its side panel. */
  function Session({
    apps,
    sessionId = "session-1",
    message = true,
    beside,
  }: {
    apps: McpAppAdapter
    sessionId?: string
    message?: boolean
    beside?: ReactNode
  }) {
    return (
      <McpAppHostProvider
        adapter={apps}
        agentId="researcher"
        sessionId={sessionId}
      >
        {message ? <AosToolPresentation {...part} /> : null}
        {beside}
        <McpAppPipPanel locale="en" />
      </McpAppHostProvider>
    )
  }

  async function showInPanel(apps: McpAppAdapter, beside?: ReactNode) {
    const view = render(<Session apps={apps} beside={beside} />)
    await screen.findByLabelText(...FRAME)
    act(() => lastFrame()?.onMove?.("pip"))
    return view
  }

  const PANEL = ["region", { name: "show_board app" }] as const
  const panelClose = () =>
    within(screen.getByRole(...PANEL)).getByRole("button", {
      name: "Return to the message",
    })

  /** The frame the message shows, outside the side panel. */
  const messageFrame = () =>
    screen
      .getAllByLabelText(...FRAME)
      .find((frame) => !screen.queryByRole(...PANEL)?.contains(frame))

  it("shows a view in the side panel while its message keeps its own, and returns focus to the message", async () => {
    const user = userEvent.setup()
    await showInPanel(adapter())

    const panel = screen.getByRole(...PANEL)
    expect(within(panel).getByLabelText(...FRAME)).toBeInTheDocument()
    expect(messageFrame()).toBeInTheDocument()
    expect(frames.findLast((frame) => frame.placement === "pip")).toBeDefined()
    expect(panelClose()).toHaveFocus()

    act(() =>
      frames.findLast((frame) => frame.placement === "pip")?.onMove?.("inline")
    )
    expect(screen.queryByRole(...PANEL)).toBeNull()
    expect(screen.getAllByLabelText(...FRAME)).toHaveLength(1)

    act(() =>
      frames.findLast((frame) => frame.placement === undefined)?.onMove?.("pip")
    )
    await user.click(panelClose())
    expect(screen.queryByRole(...PANEL)).toBeNull()
    const focused = document.activeElement
    expect(focused).not.toBe(document.body)
    expect(focused?.contains(screen.getByLabelText(...FRAME))).toBe(true)
  })

  it("keeps the open view when the same Artifact is shown again from another card", async () => {
    // Two publications of one file share an Artifact id; each card asks for
    // the panel with its own target object.
    const user = userEvent.setup()
    const apps = adapter()
    function OpenArtifact({ label }: { label: string }) {
      const host = useMcpAppHost()
      return (
        <button
          type="button"
          onClick={() =>
            host?.showInPip({
              target: {
                agentId: "researcher",
                sessionId: "session-1",
                artifactId: "memo",
              },
              file: { filename: "episode-memo.md" },
            })
          }
        >
          {label}
        </button>
      )
    }
    render(
      <Session
        apps={apps}
        message={false}
        beside={
          <>
            <OpenArtifact label="First card" />
            <OpenArtifact label="Second card" />
          </>
        }
      />
    )
    const panelFrame = () =>
      within(
        screen.getByRole("region", { name: "episode-memo.md" })
      ).getByLabelText("episode-memo.md", { selector: "iframe" })

    await user.click(screen.getByRole("button", { name: "First card" }))
    const frame = await waitFor(panelFrame)
    await user.click(screen.getByRole("button", { name: "Second card" }))

    expect(panelFrame()).toBe(frame)
    expect(apps.open).toHaveBeenCalledTimes(1)
    const targets = new Set(
      frames.filter((f) => f.placement === "pip").map((f) => f.target)
    )
    expect(targets.size).toBe(1)
  })

  it("keeps the view while newer messages push its message out of the rendered window", async () => {
    const apps = adapter()
    const { rerender } = await showInPanel(apps)
    const frame = within(screen.getByRole(...PANEL)).getByLabelText(...FRAME)

    rerender(<Session apps={apps} message={false} />)
    expect(within(screen.getByRole(...PANEL)).getByLabelText(...FRAME)).toBe(
      frame
    )
    expect(screen.getAllByLabelText(...FRAME)).toEqual([frame])
  })

  it("returns the view to its message once its Session is left", async () => {
    const apps = adapter()
    const { rerender } = await showInPanel(apps)
    const clock = useFakeClock()

    rerender(<Session apps={apps} sessionId="session-2" message={false} />)
    expect(screen.queryByRole(...PANEL)).toBeNull()
    await act(() => clock.advance(0))

    rerender(<Session apps={apps} />)
    await act(() => clock.advance(0))
    expect(screen.queryByRole(...PANEL)).toBeNull()
    expect(screen.getByLabelText(...FRAME)).toBeInTheDocument()
    expect(lastFrame()?.placement).toBeUndefined()
  })

  it("leaves an Esc that closes a menu to the menu, and returns the view on its own", async () => {
    const user = userEvent.setup()
    await showInPanel(
      adapter(),
      <Menu.Root>
        <Menu.Trigger>Session actions</Menu.Trigger>
        <MenuPopup
          dir="ltr"
          entries={{ items: [{ id: "rename", label: "Rename", icon: null }] }}
        />
      </Menu.Root>
    )

    await user.click(screen.getByRole("button", { name: "Session actions" }))
    expect(await screen.findByRole("menu")).toBeInTheDocument()
    await user.keyboard("{Escape}")
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull())
    expect(screen.getByRole(...PANEL)).toBeInTheDocument()

    act(() => panelClose().focus())
    await user.keyboard("{Escape}")
    expect(screen.queryByRole(...PANEL)).toBeNull()
  })
})
