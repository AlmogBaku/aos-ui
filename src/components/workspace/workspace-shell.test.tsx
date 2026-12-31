import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it, vi } from "vitest"

import { CONVERSATION_SEARCH_EVENT } from "@/components/assistant-ui/elements/conversation-search"
import { en } from "@/lib/i18n/dictionaries/en"
import { he } from "@/lib/i18n/dictionaries/he"
import { useSessionTabUndo } from "./session-tab-undo"

import {
  WorkspaceConversationShell,
  WorkspaceShell,
  type WorkspaceAgent,
  type WorkspaceSession,
} from "./workspace-shell"
import type { BrowserSettingsView } from "./activity"
import type { ActivityView } from "./use-activity-coordinator"
import { defaultBrowserPreferences } from "@/lib/notifications/policy"
import { attentionLevel } from "@/lib/attention-level"
import { useFakeClock } from "../../../test/support/fake-clock"

/** A device that has not answered the one-time notification ask yet. */
const askSettings: BrowserSettingsView = {
  status: "default",
  coverage: "workspace",
  preferences: { ...defaultBrowserPreferences },
  ask: true,
  pushActive: false,
  push: "not-configured",
  installable: false,
  iosInstallHint: false,
  onEnabledChange: vi.fn(),
  onCategoryChange: vi.fn(),
  onSoundChange: vi.fn(),
  onAcceptAsk: vi.fn(),
  onDeclineAsk: vi.fn(),
  onInstall: vi.fn(),
}

/** Activity with an urgent notice up for two Sessions. */
function noticeActivity(dismissNotice = () => {}): ActivityView {
  return {
    items: [],
    attention: { count: 2, waiting: 0, failed: 0, top: "unread" },
    ring: 0,
    inbox: { waiting: [], unread: [], muted: [] },
    readNow: () => new Date(),
    notice: { category: "input", agentName: "Aster", more: 1 },
    error: false,
    supported: true,
    openActivity: async () => false,
    openRow: async () => false,
    markRowRead: () => {},
    markAllRead: () => {},
    dismissNotice,
  }
}

afterEach(() => {
  cleanup()
  window.localStorage.clear()
  window.sessionStorage.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

/** Reports the workspace `width` pixels wide; 1024 or more lays it out for a desktop. */
function stubResizeObserver(width: number) {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private readonly callback: ResizeObserverCallback) {}
      observe() {
        this.callback(
          [{ contentRect: { width } } as ResizeObserverEntry],
          this as unknown as ResizeObserver
        )
      }
      unobserve() {}
      disconnect() {}
    }
  )
}

const agents: WorkspaceAgent[] = [
  {
    id: "agent-aster",
    name: "Aster",
    description: "General analysis and synthesis",
    status: "running",
  },
  {
    id: "agent-mica",
    name: "Mica",
    description: "Long-form synthesis",
    status: "idle",
  },
]

const openSessions: WorkspaceSession[] = [
  {
    sessionId: "thread-market",
    title: "Market brief",
    status: "running",
    updatedAt: "2026-09-03T11:00:00.000Z",
  },
  {
    sessionId: "thread-launch",
    title: "Launch review",
    status: "idle",
    updatedAt: "2026-09-03T07:00:00.000Z",
  },
  {
    sessionId: "thread-scan",
    title: "Competitive scan",
    status: "waiting-for-input",
    updatedAt: "2026-09-03T01:00:00.000Z",
  },
]

const allSessionActions = {
  rename: true,
  archive: true,
  delete: true,
  pin: true,
  unread: true,
}

/** The inspector lists the same Sessions, so scope tab queries to the tab bar. */
function tabSessionMenu(title: string) {
  const tabBarActions = document.querySelector("[data-session-actions]")
  expect(tabBarActions).not.toBeNull()
  return within(tabBarActions as HTMLElement).getByRole("button", {
    name: `Session actions: ${title}`,
  })
}

/** Agents are named in the inspector and drawers too, so scope to the rail. */
function agentRow(name: string | RegExp, agentsLabel = en.workspace.agents) {
  return within(
    screen.getByRole("navigation", { name: agentsLabel })
  ).getByRole("button", { name })
}

/** Collapses the desktop inspector so the Session tab strip becomes reachable. */
async function collapseInspector(user: ReturnType<typeof userEvent.setup>) {
  await user.click(
    screen.getByRole("button", {
      name: new RegExp(
        `^(${en.actions.hideAgentDetails}|${he.actions.hideAgentDetails})$`
      ),
    })
  )
}

const olderSessions: WorkspaceSession[] = [
  {
    sessionId: "thread-pricing",
    title: "Pricing analysis",
    status: "idle",
    updatedAt: "2026-09-01T11:00:00.000Z",
  },
]

function renderShell(
  overrides: Partial<React.ComponentProps<typeof WorkspaceShell>> = {}
) {
  const props: React.ComponentProps<typeof WorkspaceShell> = {
    locale: "en",
    dictionary: en,
    agents,
    openSessions,
    olderSessions,
    navigationCatalog: new Map([
      [
        "agent-aster",
        {
          agentId: "agent-aster",
          openSessions,
          historySessions: olderSessions,
          archivedSessions: [],
          lastSelectedThreadId: "thread-market",
        },
      ],
      [
        "agent-mica",
        {
          agentId: "agent-mica",
          openSessions: [
            {
              sessionId: "thread-mica-draft",
              title: "Mica draft",
              status: "idle" as const,
              updatedAt: "2026-09-02T11:00:00.000Z",
              canClose: true,
            },
          ],
          historySessions: [],
          archivedSessions: [],
          lastSelectedThreadId: "thread-mica-draft",
        },
      ],
    ]),
    selectedAgentId: "agent-aster",
    activeThreadId: "thread-market",
    onSelectAgent: vi.fn(),
    onOpenSession: vi.fn(),
    onCloseSession: vi.fn(),
    onCreateSession: vi.fn(),
    onOpenAgentBuilder: vi.fn(),
    children: <div>Assistant UI conversation</div>,
    ...overrides,
  }

  return { ...render(<WorkspaceShell {...props} />), props }
}

describe("WorkspaceShell", () => {
  it("reuses the workspace conversation and artifact pane without navigation chrome", () => {
    stubResizeObserver(1024)

    render(
      <WorkspaceConversationShell
        locale="en"
        dictionary={en}
        header={<header>Invited by Northwind</header>}
        sidePanel={<div>Artifact preview body</div>}
        sidePanelOpen
        sidePanelLabel="Output preview"
      >
        <div>Assistant UI conversation</div>
      </WorkspaceConversationShell>
    )

    expect(screen.getByText("Invited by Northwind")).toBeVisible()
    expect(screen.getByText("Assistant UI conversation")).toBeVisible()
    expect(
      within(
        screen.getByRole("complementary", { name: "Output preview" })
      ).getByText("Artifact preview body")
    ).toBeVisible()
    expect(screen.queryByRole("button", { name: "Open Agents" })).toBeNull()
    expect(screen.queryByRole("tab")).toBeNull()
    expect(
      screen.getByRole("separator", { name: "Resize output preview" })
    ).toBeVisible()
  })

  it("keeps the regular workspace artifact default independent", () => {
    renderShell({
      sidePanel: <div>Artifact</div>,
      sidePanelOpen: true,
      sidePanelLabel: "Output preview",
    })

    expect(screen.getByRole("dialog", { name: "Output preview" })).toBeVisible()
  })

  it("resizes the shared desktop artifact pane with the keyboard and persists its width", () => {
    stubResizeObserver(1024)

    const view = render(
      <WorkspaceConversationShell
        locale="en"
        dictionary={en}
        header={<header>Guest</header>}
        sidePanel={<div>Artifact</div>}
        sidePanelOpen
        sidePanelLabel="Output preview"
      >
        <div>Conversation</div>
      </WorkspaceConversationShell>
    )
    const separator = screen.getByRole("separator", {
      name: "Resize output preview",
    })
    const initialWidth = Number(separator.getAttribute("aria-valuenow"))
    vi.spyOn(
      screen.getByRole("complementary", { name: "Output preview" }),
      "getBoundingClientRect"
    ).mockReturnValue({ width: 480 } as DOMRect)

    fireEvent.keyDown(separator, { key: "ArrowLeft" })

    const resizedWidth = Number(separator.getAttribute("aria-valuenow"))
    expect(resizedWidth).toBeGreaterThan(initialWidth)

    view.unmount()
    renderShell({
      sidePanel: <div>Artifact</div>,
      sidePanelOpen: true,
      sidePanelLabel: "Output preview",
    })
    expect(
      Number(
        screen
          .getByRole("separator", { name: "Resize output preview" })
          .getAttribute("aria-valuenow")
      )
    ).toBe(resizedWidth)
  })

  it("uses physical arrow direction for the RTL artifact separator", () => {
    stubResizeObserver(1024)
    renderShell({
      locale: "he",
      dictionary: he,
      sidePanel: <div>Artifact</div>,
      sidePanelOpen: true,
      sidePanelLabel: "תצוגה מקדימה של התוצר",
    })
    const separator = screen.getByRole("separator", {
      name: "שינוי רוחב תצוגה מקדימה של התוצר",
    })
    const initialWidth = Number(separator.getAttribute("aria-valuenow"))

    fireEvent.keyDown(separator, { key: "ArrowRight" })

    const afterRight = Number(separator.getAttribute("aria-valuenow"))
    expect(afterRight).not.toBe(initialWidth)
  })

  it("replaces the inspector with the side panel when open", () => {
    stubResizeObserver(1024)
    const { rerender, props } = renderShell({})
    let inspector = screen.getByRole("complementary", { name: "Agent details" })
    expect(inspector).toBeVisible()
    expect(screen.queryByRole("tablist", { name: "Sessions" })).toBeNull()

    rerender(
      <WorkspaceShell
        {...props}
        sidePanel={<div>Artifact preview body</div>}
        sidePanelOpen
        sidePanelLabel="Output preview"
        onCloseSidePanel={vi.fn()}
      />
    )
    inspector = screen.getByRole("complementary", { name: "Output preview" })
    expect(within(inspector).getByText("Artifact preview body")).toBeVisible()
    // The pane no longer lists the Sessions, so the tabs return, and the
    // view's own close control stands in for the inspector toggle.
    expect(
      screen.getByRole("tablist", { name: "Sessions" })
    ).toBeInTheDocument()
    expect(
      screen.queryByRole("button", { name: "Hide Agent details" })
    ).toBeNull()
    expect(
      screen.queryByRole("button", { name: "Show Agent details" })
    ).toBeNull()

    rerender(<WorkspaceShell {...props} />)
    expect(screen.queryByRole("tablist", { name: "Sessions" })).toBeNull()
    expect(
      screen.getByRole("complementary", { name: "Agent details" })
    ).toBeInTheDocument()
  })

  it("mounts the side panel once in the drawer on a narrow screen, not in the inspector", () => {
    // The wide case is covered by "replaces the inspector with the side panel when open".
    stubResizeObserver(375)
    renderShell({
      sidePanel: <div>pip-content</div>,
      sidePanelOpen: true,
      sidePanelLabel: "Output preview",
    })
    expect(screen.getAllByText("pip-content")).toHaveLength(1)
    expect(
      screen.queryByRole("complementary", { name: "Output preview" })
    ).toBeNull()
  })

  it("searches the selected Agent's open Sessions and history in the desktop inspector", () => {
    renderShell()

    const inspector = screen.getByRole("complementary", {
      name: "Agent details",
    })
    expect(
      within(inspector).getByRole("region", { name: "Open sessions" })
    ).toBeVisible()
    expect(
      within(inspector).getByRole("region", { name: "History" })
    ).toBeVisible()

    fireEvent.change(
      within(inspector).getByRole("searchbox", { name: "Search sessions" }),
      { target: { value: "pricing" } }
    )
    expect(within(inspector).getByText("Pricing analysis")).toBeVisible()
    expect(within(inspector).queryByText("Market brief")).toBeNull()
  })

  it("labels Agent activity separately from execution", () => {
    renderShell({
      agents: [{ ...agents[0], status: "active" }],
      selectedAgentId: agents[0].id,
    })
    expect(screen.getAllByText("Active").length).toBeGreaterThan(0)
  })

  it.each([
    { hasActiveTab: true, inspectorOpen: false },
    { hasActiveTab: false, inspectorOpen: false },
    // The inspector lists the Sessions, so the inert tab cannot take focus.
    { hasActiveTab: true, inspectorOpen: true },
  ])(
    "returns focused Undo to a safe target at exactly 8 seconds (active tab: $hasActiveTab, inspector open: $inspectorOpen)",
    ({ hasActiveTab, inspectorOpen }) => {
      vi.useFakeTimers()
      const { result } = renderHook(() => useSessionTabUndo())
      act(() =>
        result.current.remember({
          kind: "closed",
          agentId: "agent-aster",
          sessionId: "closed",
          title: "Closed Session",
          selectedThreadId: "thread-market",
        })
      )
      const { props, rerender } = renderShell({
        openSessions: hasActiveTab ? openSessions : [],
        activeThreadId: hasActiveTab ? "thread-market" : null,
        tabUndo: {
          kind: "closed",
          title: result.current.pending!.title,
          onUndo: vi.fn(),
        },
      })
      // Collapse the inspector with fireEvent so fake timers don't interfere.
      if (!inspectorOpen)
        act(() => {
          fireEvent.click(
            screen.getByRole("button", { name: en.actions.hideAgentDetails })
          )
        })
      screen.getByRole("button", { name: "Undo" }).focus()
      act(() => vi.advanceTimersByTime(7999))
      expect(screen.getByRole("button", { name: "Undo" })).toHaveFocus()
      act(() => vi.advanceTimersByTime(1))
      rerender(<WorkspaceShell {...props} tabUndo={null} />)
      expect(
        hasActiveTab && !inspectorOpen
          ? screen.getByRole("tab", { name: "Market brief" })
          : document.getElementById("workspace-conversation-panel")
      ).toHaveFocus()
    }
  )

  it("focuses new Session when the final tab is removed", async () => {
    const user = userEvent.setup()
    const { props, rerender } = renderShell({
      openSessions: [{ ...openSessions[0], canClose: true }],
    })
    await collapseInspector(user)
    await user.click(
      screen.getByRole("button", { name: "Close session: Market brief" })
    )
    rerender(
      <WorkspaceShell {...props} openSessions={[]} activeThreadId={null} />
    )
    expect(
      within(
        document.querySelector("[data-session-actions]") as HTMLElement
      ).getByRole("button", { name: "New session" })
    ).toHaveFocus()
  })
  it("retains the neighbor focus handoff while provider selection is deferred", async () => {
    const user = userEvent.setup()
    let publishSelection!: () => void
    const switched = new Promise<void>((resolve) => {
      publishSelection = resolve
    })
    const { props, rerender } = renderShell({
      openSessions: openSessions.map((session) => ({
        ...session,
        canClose: true,
      })),
      onCloseSession: () => switched,
    })
    await collapseInspector(user)
    await user.click(
      screen.getByRole("button", { name: "Close session: Market brief" })
    )
    rerender(<WorkspaceShell {...props} openSessions={openSessions.slice(1)} />)
    expect(
      within(
        document.querySelector("[data-session-actions]") as HTMLElement
      ).getByRole("button", { name: "New session" })
    ).not.toHaveFocus()
    await act(async () => {
      publishSelection()
      await switched
    })
    rerender(
      <WorkspaceShell
        {...props}
        openSessions={openSessions.slice(1)}
        activeThreadId="thread-launch"
      />
    )
    expect(screen.getByRole("tab", { name: "Launch review" })).toHaveFocus()
  })

  it("counts on each Agent's tile, in place of a row dot, and names unread Sessions", async () => {
    const user = userEvent.setup()
    renderShell({
      agents: [
        {
          ...agents[0]!,
          attention: { count: 12, waiting: 0, failed: 0, top: "unread" },
        },
        { ...agents[1]!, attention: attentionLevel([{ status: "running" }]) },
      ],
      openSessions: [
        { ...openSessions[0]!, unread: true },
        ...openSessions.slice(1),
      ],
    })

    const aster = agentRow(/^Aster, .*12 unread/)
    expect(within(aster).getByText("9+")).toHaveAttribute("aria-hidden", "true")
    // With nothing counted, a running Agent's tile shows the running dot.
    expect(
      within(agentRow(/^Mica, .*Running/)).getByTitle("Running")
    ).toBeVisible()
    expect(within(aster).queryByTitle("Unread")).toBeNull()

    await collapseInspector(user)
    expect(
      screen.getByRole("tab", { name: "Market brief, Unread" })
    ).toBeVisible()
    expect(screen.getByRole("tab", { name: "Launch review" })).toBeVisible()
  })

  it("keeps a muted Agent's count on its tile and says it is muted", () => {
    renderShell({
      agents: [
        agents[0]!,
        {
          ...agents[1]!,
          muted: true,
          attention: { count: 3, waiting: 1, failed: 0, top: "waiting" },
        },
      ],
    })

    const mica = agentRow(/^Mica, .*3 unread.*Notifications muted/)
    expect(within(mica).getByText("3")).toHaveAttribute("aria-hidden", "true")
  })

  it("names a pinned tab, and names both states when it is unread too", async () => {
    const user = userEvent.setup()
    renderShell({
      openSessions: [
        { ...openSessions[0]!, pinned: true, unread: true },
        { ...openSessions[1]!, pinned: true },
        ...openSessions.slice(2),
      ],
    })

    await collapseInspector(user)
    expect(
      screen.getByRole("tab", { name: "Market brief, Unread, Pinned" })
    ).toBeVisible()
    expect(
      screen.getByRole("tab", { name: "Launch review, Pinned" })
    ).toBeVisible()
    expect(screen.getByRole("tab", { name: "Competitive scan" })).toBeVisible()
  })

  it("names both the operator need and the unread state of a Session and its Agent", async () => {
    const user = userEvent.setup()
    const scan: WorkspaceSession = { ...openSessions[2]!, unread: true }
    const sessions = [...openSessions.slice(0, 2), scan]
    renderShell({
      agents: [
        {
          ...agents[0]!,
          status: "attention",
          unread: true,
          attention: { count: 1, waiting: 1, failed: 0, top: "waiting" },
        },
        agents[1]!,
      ],
      openSessions: sessions,
      navigationCatalog: new Map([
        [
          "agent-aster",
          {
            agentId: "agent-aster",
            openSessions: sessions,
            historySessions: olderSessions,
            archivedSessions: [],
            lastSelectedThreadId: "thread-market",
          },
        ],
      ]),
    })

    expect(
      screen.getByRole("button", {
        name: "Aster, General analysis and synthesis, 1 unread, 1 waiting for you, Selected Agent",
      })
    ).toBeVisible()

    const inspector = screen.getByRole("complementary", {
      name: "Agent details",
    })
    expect(
      within(inspector).getByRole("button", {
        name: "Open session: Competitive scan, Status: Waiting for you, Unread",
      })
    ).toBeVisible()
    await collapseInspector(user)
    expect(
      screen.getByRole("tab", { name: "Competitive scan, Unread" })
    ).toBeVisible()
  })

  it("localizes the Activity drawer in Hebrew and inherits RTL", async () => {
    const user = userEvent.setup()
    renderShell({ locale: "he", dictionary: he })
    await user.click(
      screen.getAllByRole("button", { name: "פעילות, 0 לא נקראו" })[0]!
    )
    const drawer = screen.getByRole("dialog", { name: "פעילות" })
    expect(drawer.closest('[dir="rtl"]')).not.toBeNull()
    expect(within(drawer).getByText(he.activity.emptyTitle)).toBeVisible()
  })

  it("opens Activity from either header, steps into its settings and back, and restores keyboard focus", async () => {
    const user = userEvent.setup()
    renderShell()
    const triggers = screen.getAllByRole("button", {
      name: "Activity, 0 unread",
    })
    expect(triggers).toHaveLength(2)
    await user.click(triggers[0]!)
    const drawer = screen.getByRole("dialog", { name: "Activity" })
    const close = within(drawer).getByRole("button", { name: "Close panel" })
    await waitFor(() => expect(close).toHaveFocus())
    expect(
      screen.getByText("Assistant UI conversation").closest("[inert]")
    ).toHaveAttribute("aria-hidden", "true")
    expect(within(drawer).getByText(en.activity.emptyTitle)).toBeVisible()
    // Focus stays trapped: back from Close wraps to the header's last control.
    await user.tab({ shift: true })
    const settings = () =>
      within(drawer).getByRole("button", { name: en.activity.settings })
    await waitFor(() => expect(settings()).toHaveFocus())
    await user.keyboard("{Enter}")
    expect(
      within(drawer).getByRole("heading", { name: en.activity.settings })
    ).toHaveFocus()
    expect(
      within(drawer).getByRole("checkbox", {
        name: en.activity.browserNotifications,
      })
    ).toBeVisible()
    await user.click(
      within(drawer).getByRole("button", { name: en.activity.backToActivity })
    )
    expect(settings()).toHaveFocus()
    await user.tab()
    await waitFor(() => expect(close).toHaveFocus())
    await user.keyboard("{Escape}")
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    expect(triggers[0]).toHaveFocus()
  })

  it("closes the phone navigator or Activity once for each Session opened from outside them", async () => {
    const user = userEvent.setup()
    const { props, rerender } = renderShell()
    const openNavigator = () =>
      user.click(screen.getByRole("button", { name: en.actions.openAgents }))

    await openNavigator()
    expect(screen.getByRole("dialog")).toBeVisible()
    rerender(<WorkspaceShell {...props} conversationRevealRequest={1} />)
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()

    await user.click(
      screen.getAllByRole("button", { name: "Activity, 0 unread" })[0]!
    )
    expect(screen.getByRole("dialog", { name: "Activity" })).toBeVisible()
    rerender(<WorkspaceShell {...props} conversationRevealRequest={2} />)
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()

    // A request already served closes nothing the operator opens after it.
    await openNavigator()
    rerender(<WorkspaceShell {...props} conversationRevealRequest={2} />)
    expect(screen.getByRole("dialog")).toBeVisible()
  })

  it("shows an optional environment label in both responsive headers", () => {
    renderShell({ environmentLabel: "Demo workspace" })

    expect(screen.getAllByText("Demo workspace")).toHaveLength(2)
  })

  it("marks the active Session tab selected and keyboard-reachable", async () => {
    const user = userEvent.setup()
    renderShell()

    await collapseInspector(user)
    const tablist = screen.getByRole("tablist", { name: "Sessions" })
    const activeTab = within(tablist).getByRole("tab", {
      name: "Market brief",
    })

    expect(activeTab).toHaveAttribute("aria-selected", "true")
    expect(activeTab).toHaveAttribute("tabindex", "0")
    expect(within(tablist).getAllByRole("tab")).toHaveLength(3)
  })

  describe("a selected draft Agent", () => {
    const interview: WorkspaceSession = {
      sessionId: "thread-interview",
      title: "New Agent",
      status: "idle",
      updatedAt: "2026-09-03T11:30:00.000Z",
    }

    const renderDraftShell = (
      overrides: Partial<React.ComponentProps<typeof WorkspaceShell>> = {}
    ) =>
      renderShell({
        agents: [
          ...agents,
          { id: "draft:thread-interview", name: "New Agent" },
        ],
        selectedAgentId: "draft:thread-interview",
        selectedAgentIsDraft: true,
        activeThreadId: "thread-interview",
        openSessions: [interview],
        olderSessions: [],
        navigationCatalog: new Map([
          [
            "draft:thread-interview",
            {
              agentId: "draft:thread-interview",
              openSessions: [interview],
              historySessions: [],
              archivedSessions: [],
              lastSelectedThreadId: "thread-interview",
            },
          ],
        ]),
        ...overrides,
      })

    it("carries no Session tabs, Session menu, or Agent details", () => {
      renderDraftShell({
        sessionActions: allSessionActions,
        onDeleteSession: vi.fn(),
      })

      expect(screen.queryByRole("tablist")).toBeNull()
      expect(
        screen.queryByRole("button", { name: en.actions.newSession })
      ).toBeNull()
      expect(
        screen.queryByRole("button", { name: en.actions.hideAgentDetails })
      ).toBeNull()
      expect(
        screen.queryByRole("button", { name: en.actions.showAgentDetails })
      ).toBeNull()
      expect(
        screen.queryByRole("complementary", { name: en.workspace.agentDetails })
      ).toBeNull()
      expect(
        screen.queryByRole("button", {
          name: new RegExp(`^${en.actions.sessionActions}: `),
        })
      ).toBeNull()
      expect(agentRow(/^New Agent, draft/)).toHaveAttribute(
        "aria-current",
        "true"
      )
    })

    it("discards the draft from its own row menu, and never hides it", async () => {
      const user = userEvent.setup()
      const onDiscardDraft = vi.fn()
      renderDraftShell({ onDiscardDraft, onHideAgent: vi.fn() })

      fireEvent.contextMenu(agentRow(/^New Agent, draft/), {
        clientX: 16,
        clientY: 24,
      })
      expect(
        await screen.findByRole("menuitem", { name: en.actions.discardDraft })
      ).toBeVisible()
      expect(
        screen.queryByRole("menuitem", { name: en.actions.hideAgent })
      ).toBeNull()

      await user.click(
        screen.getByRole("menuitem", { name: en.actions.discardDraft })
      )
      // Discarding a draft that owns a Session destroys it, so it asks first.
      const cancelled = await screen.findByRole("alertdialog")
      await user.click(
        within(cancelled).getByRole("button", { name: en.actions.cancel })
      )
      expect(onDiscardDraft).not.toHaveBeenCalled()

      fireEvent.contextMenu(agentRow(/^New Agent, draft/), {
        clientX: 16,
        clientY: 24,
      })
      await user.click(
        await screen.findByRole("menuitem", { name: en.actions.discardDraft })
      )
      await user.click(
        within(await screen.findByRole("alertdialog")).getByRole("button", {
          name: en.actions.discardDraft,
        })
      )
      expect(onDiscardDraft).toHaveBeenCalledExactlyOnceWith(
        "draft:thread-interview"
      )
    })

    it("offers the same row menu before the interview owns a Session, and discards it without asking", async () => {
      const user = userEvent.setup()
      const onDiscardDraft = vi.fn()
      renderDraftShell({
        onDiscardDraft,
        agents: [...agents, { id: "draft-pending", name: "New Agent" }],
        selectedAgentId: "draft-pending",
        activeThreadId: null,
        openSessions: [],
        navigationCatalog: new Map(),
      })

      fireEvent.contextMenu(agentRow(/^New Agent, draft/), {
        clientX: 16,
        clientY: 24,
      })
      await user.click(
        await screen.findByRole("menuitem", { name: en.actions.discardDraft })
      )
      // Nothing but a local thread is lost, so there is nothing to confirm.
      expect(screen.queryByRole("alertdialog")).toBeNull()
      expect(onDiscardDraft).toHaveBeenCalledExactlyOnceWith("draft-pending")
    })

    it("localizes the draft row and its menu in Hebrew", async () => {
      renderDraftShell({
        locale: "he",
        dictionary: he,
        onDiscardDraft: vi.fn(),
        // The hook names a draft in the operator's own locale.
        agents: [...agents, { id: "draft:thread-interview", name: "סוכן חדש" }],
      })

      const row = agentRow(/^סוכן חדש, טיוטה/, he.workspace.agents)
      expect(row).toBeVisible()
      fireEvent.contextMenu(row, { clientX: 16, clientY: 24 })
      expect(
        await screen.findByRole("menuitem", { name: he.actions.discardDraft })
      ).toBeVisible()
    })
  })

  it("keeps new-session actions available with no provider Sessions", async () => {
    const user = userEvent.setup()
    const onCreateSession = vi.fn()
    renderShell({
      openSessions: [],
      olderSessions: [],
      navigationCatalog: new Map([
        [
          "agent-aster",
          {
            agentId: "agent-aster",
            openSessions: [],
            historySessions: [],
            archivedSessions: [],
            lastSelectedThreadId: null,
          },
        ],
      ]),
      activeThreadId: null,
      onCreateSession,
    })

    const sessionActions = document.querySelector("[data-session-actions]")
    expect(sessionActions).not.toBeNull()
    const inspectorAction = within(
      screen.getByRole("complementary", { name: "Agent details" })
    ).getByRole("button", { name: "New session" })

    fireEvent.click(inspectorAction)
    await collapseInspector(user)
    const tabBarAction = within(sessionActions as HTMLElement).getByRole(
      "button",
      { name: "New session" }
    )
    fireEvent.click(tabBarAction)
    expect(onCreateSession).toHaveBeenNthCalledWith(1, "agent-aster")
    expect(onCreateSession).toHaveBeenNthCalledWith(2, "agent-aster")
  })

  it("shows the selected Agent identity and status in the Hebrew mobile header", () => {
    renderShell({ locale: "he", dictionary: he })
    const identity = screen.getByRole("group", {
      name: new RegExp(
        `Aster, Market brief, ${he.status.label}: ${he.status.running}`
      ),
    })
    expect(identity).toHaveTextContent("Aster")
    expect(identity).toHaveTextContent("Market brief")
  })

  it("names where Back leads on a phone", async () => {
    stubResizeObserver(375)
    const user = userEvent.setup()
    renderShell()
    await user.click(screen.getByRole("button", { name: "Back to Agents" }))
    const navigator = screen.getByRole("dialog", { name: "Agents" })
    await user.click(within(navigator).getByRole("button", { name: /^Aster,/ }))
    await user.click(
      screen.getByRole("button", { name: /^Open session: Market brief/ })
    )

    expect(
      await screen.findByRole("button", { name: "Back to Aster" })
    ).toBeVisible()
    expect(screen.queryByRole("button", { name: "Open Agents" })).toBeNull()
  })

  it("has no details action when no Agent is selected", () => {
    renderShell({
      agents: [],
      selectedAgentId: null,
      openSessions: [],
      activeThreadId: null,
    })
    expect(
      screen.queryByRole("button", { name: "Open Agent details" })
    ).toBeNull()
    expect(
      screen.getByRole("button", { name: "Open Agents" })
    ).toBeInTheDocument()
  })

  it("closes only the active tab from the pinned Session overflow", async () => {
    const user = userEvent.setup()
    const onCloseSession = vi.fn()
    renderShell({
      openSessions: openSessions.map((session) => ({
        ...session,
        canClose: true,
      })),
      onCloseSession,
    })
    await collapseInspector(user)
    await user.click(
      screen.getByRole("button", { name: "Session actions: Market brief" })
    )
    await user.click(await screen.findByRole("menuitem", { name: "Close tab" }))
    expect(onCloseSession).toHaveBeenCalledExactlyOnceWith(
      "thread-market",
      "agent-aster"
    )
  })

  it("offers every declared Session action on the active tab, closing last before Delete", async () => {
    const user = userEvent.setup()
    renderShell({
      openSessions: openSessions.map((session) => ({
        ...session,
        canClose: true,
      })),
      sessionActions: allSessionActions,
      onRenameSession: vi.fn(),
      onSetSessionPinned: vi.fn(),
      onSetSessionUnread: vi.fn(),
      onArchiveSession: vi.fn(),
      onUnarchiveSession: vi.fn(),
      onForkSession: vi.fn(),
      onDeleteSession: vi.fn(),
    })

    await collapseInspector(user)
    await user.click(tabSessionMenu("Market brief"))
    const items = await screen.findAllByRole("menuitem")
    expect(items.map((item) => item.textContent)).toEqual([
      "Rename",
      "Pin",
      "Mark unread",
      "Archive",
      "Branch",
      "Copy link",
      "Close tab",
      "Delete",
    ])
  })

  // The handler exists only where the runtime forks, which the connection
  // already said, so Branch waits on no other runtime answer.
  it("forks the Session its row menu belongs to", async () => {
    const user = userEvent.setup()
    const onForkSession = vi.fn()
    renderShell({ sessionActions: null, onForkSession })

    await collapseInspector(user)
    await user.click(tabSessionMenu("Market brief"))
    await user.click(await screen.findByRole("menuitem", { name: "Branch" }))
    expect(onForkSession).toHaveBeenCalledExactlyOnceWith("thread-market")
  })

  it("renames the active Session through the shared dialog", async () => {
    const user = userEvent.setup()
    const onRenameSession = vi.fn()
    renderShell({ sessionActions: allSessionActions, onRenameSession })

    await collapseInspector(user)
    await user.click(tabSessionMenu("Market brief"))
    await user.click(await screen.findByRole("menuitem", { name: "Rename" }))

    const dialog = await screen.findByRole("dialog", { name: "Rename session" })
    const input = within(dialog).getByRole("textbox", { name: "Session title" })
    expect(input).toHaveValue("Market brief")
    await user.clear(input)
    await user.type(input, "Market brief II{Enter}")
    expect(onRenameSession).toHaveBeenCalledExactlyOnceWith(
      "thread-market",
      "Market brief II"
    )
  })

  it("deletes a Session only from the destructive confirmation", async () => {
    const user = userEvent.setup()
    const onDeleteSession = vi.fn()
    renderShell({ sessionActions: allSessionActions, onDeleteSession })

    await collapseInspector(user)
    async function openDelete() {
      await user.click(tabSessionMenu("Market brief"))
      await user.click(await screen.findByRole("menuitem", { name: "Delete" }))
      return screen.findByRole("alertdialog", {
        name: "Delete this session?",
      })
    }

    const cancelled = await openDelete()
    await user.click(within(cancelled).getByRole("button", { name: "Cancel" }))
    expect(onDeleteSession).not.toHaveBeenCalled()

    const confirmed = await openDelete()
    await user.click(
      within(confirmed).getByRole("button", { name: "Delete session" })
    )
    expect(onDeleteSession).toHaveBeenCalledExactlyOnceWith("thread-market")
  })

  it("hides an Agent from a right click on its rail row", async () => {
    const user = userEvent.setup()
    const onHideAgent = vi.fn()
    renderShell({ onHideAgent })

    fireEvent.contextMenu(agentRow(/^Mica,/), { clientX: 16, clientY: 24 })
    await user.click(
      await screen.findByRole("menuitem", { name: en.actions.hideAgent })
    )
    expect(onHideAgent).toHaveBeenCalledExactlyOnceWith("agent-mica")
  })

  it.each([
    [false, en.actions.muteNotifications, true],
    [true, en.actions.unmuteNotifications, false],
  ] as const)(
    "offers a rail row muted=%s the switch to its opposite",
    async (muted, label, next) => {
      const user = userEvent.setup()
      const onSetAgentMuted = vi.fn()
      renderShell({
        onSetAgentMuted,
        agents: [
          { ...agents[0]!, muteEditable: false },
          { ...agents[1]!, muteEditable: true, ...(muted ? { muted } : {}) },
        ],
      })

      fireEvent.contextMenu(agentRow(/^Mica,/), { clientX: 16, clientY: 24 })
      await user.click(await screen.findByRole("menuitem", { name: label }))
      expect(onSetAgentMuted).toHaveBeenCalledExactlyOnceWith(
        "agent-mica",
        next
      )

      // A runtime that cannot store Aster's mute offers it no menu at all.
      fireEvent.contextMenu(agentRow(/^Aster,/), { clientX: 16, clientY: 24 })
      await waitFor(() =>
        expect(
          screen.queryByRole("menuitem", { name: en.actions.muteNotifications })
        ).toBeNull()
      )
    }
  )

  it("offers no Agent row menu when the runtime cannot hide an Agent", async () => {
    renderShell()

    fireEvent.contextMenu(agentRow(/^Mica,/), { clientX: 16, clientY: 24 })
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull())
    expect(
      screen.queryByRole("menuitem", { name: en.actions.hideAgent })
    ).toBeNull()
  })

  it("opens the same tab menu from a right click on any tab", async () => {
    const user = userEvent.setup()
    const onSetSessionPinned = vi.fn()
    renderShell({ sessionActions: allSessionActions, onSetSessionPinned })

    await collapseInspector(user)
    fireEvent.contextMenu(screen.getByRole("tab", { name: "Launch review" }), {
      clientX: 24,
      clientY: 12,
    })
    await user.click(await screen.findByRole("menuitem", { name: "Pin" }))
    expect(onSetSessionPinned).toHaveBeenCalledExactlyOnceWith(
      "thread-launch",
      true
    )
  })

  it.each([
    {
      name: "read Session shows Mark unread and calls onSetSessionUnread(id, true)",
      session: openSessions[0]!,
      itemLabel: "Mark unread",
      expectedUnread: true,
    },
    {
      name: "unread Session shows Mark read and calls onSetSessionUnread(id, false)",
      session: { ...openSessions[0]!, unread: true },
      itemLabel: "Mark read",
      expectedUnread: false,
    },
  ])("$name", async ({ session, itemLabel, expectedUnread }) => {
    const user = userEvent.setup()
    const onSetSessionUnread = vi.fn()
    renderShell({
      openSessions: [session, ...openSessions.slice(1)],
      sessionActions: allSessionActions,
      onSetSessionUnread,
    })

    await collapseInspector(user)
    await user.click(tabSessionMenu("Market brief"))
    await user.click(await screen.findByRole("menuitem", { name: itemLabel }))
    expect(onSetSessionUnread).toHaveBeenCalledExactlyOnceWith(
      "thread-market",
      expectedUnread
    )
  })

  it("only exposes close controls for manually closable sessions", async () => {
    const user = userEvent.setup()
    renderShell({
      openSessions: [
        openSessions[0],
        { ...openSessions[1], canClose: true },
        openSessions[2],
      ],
    })

    await collapseInspector(user)
    expect(
      screen.queryByRole("button", {
        name: "Close session: Market brief",
      })
    ).not.toBeInTheDocument()
    expect(
      screen.getByRole("button", {
        name: "Close session: Launch review",
      })
    ).toBeInTheDocument()
  })

  it("moves and activates the roving tab with horizontal arrow keys", async () => {
    const user = userEvent.setup()
    const onOpenSession = vi.fn()
    renderShell({ onOpenSession })

    await collapseInspector(user)
    const market = screen.getByRole("tab", { name: "Market brief" })
    const launch = screen.getByRole("tab", { name: "Launch review" })
    market.focus()
    await user.keyboard("{ArrowDown}")
    expect(market).toHaveFocus()
    await user.keyboard("{ArrowRight}")

    expect(launch).toHaveFocus()
    expect(onOpenSession).toHaveBeenCalledWith("thread-launch")
  })

  it("keeps the first session keyboard-reachable when no open tab is active", async () => {
    const user = userEvent.setup()
    renderShell({ activeThreadId: null })

    await collapseInspector(user)
    expect(screen.getByRole("tab", { name: "Market brief" })).toHaveAttribute(
      "tabindex",
      "0"
    )
  })

  it("reverses horizontal tab movement for a Hebrew RTL workspace", async () => {
    const user = userEvent.setup()
    const onOpenSession = vi.fn()
    renderShell({ locale: "he", dictionary: he, onOpenSession })

    await collapseInspector(user)
    const market = screen.getByRole("tab", { name: "Market brief" })
    const scan = screen.getByRole("tab", { name: "Competitive scan" })
    market.focus()
    await user.keyboard("{ArrowRight}")

    expect(scan).toHaveFocus()
    expect(onOpenSession).toHaveBeenCalledWith("thread-scan")
  })

  it("closes a tab without also opening it", async () => {
    const user = userEvent.setup()
    const onOpenSession = vi.fn()
    const onCloseSession = vi.fn()
    renderShell({
      openSessions: openSessions.map((session) =>
        session.sessionId === "thread-launch"
          ? { ...session, canClose: true }
          : session
      ),
      onOpenSession,
      onCloseSession,
    })

    await collapseInspector(user)
    await user.click(
      screen.getByRole("button", {
        name: "Close session: Launch review",
      })
    )

    expect(onCloseSession).toHaveBeenCalledWith("thread-launch", "agent-aster")
    expect(onOpenSession).not.toHaveBeenCalled()
  })

  it("contains only Agent identity, status, description, and sessions in the inspector", () => {
    renderShell()

    const inspector = screen.getByRole("complementary", {
      name: "Agent details",
    })

    expect(within(inspector).getByText("Aster")).toBeInTheDocument()
    expect(within(inspector).getByText("Running")).toBeInTheDocument()
    expect(
      within(inspector).getByText("General analysis and synthesis")
    ).toBeInTheDocument()
    expect(within(inspector).getByText("Pricing analysis")).toBeInTheDocument()
    expect(within(inspector).queryByText(/skills/i)).not.toBeInTheDocument()
    expect(within(inspector).queryByText(/tools/i)).not.toBeInTheDocument()
  })

  it("exposes the Session tabs only while the inspector is collapsed", async () => {
    const user = userEvent.setup()
    renderShell()
    // The inspector lists the Sessions, so the strip is out of reach and the
    // conversation is a region named by its Session rather than a tab panel.
    expect(screen.queryByRole("tablist", { name: "Sessions" })).toBeNull()
    expect(
      screen.getByRole("region", { name: "Market brief" })
    ).toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: "Hide Agent details" }))
    expect(
      screen.queryByRole("complementary", { name: "Agent details" })
    ).toBeNull()
    expect(
      screen.getByRole("tablist", { name: "Sessions" })
    ).toBeInTheDocument()
    expect(
      screen.getByRole("tabpanel", { name: "Market brief" })
    ).toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: "Show Agent details" }))
    expect(screen.queryByRole("tablist", { name: "Sessions" })).toBeNull()
    expect(
      screen.getByRole("complementary", { name: "Agent details" })
    ).toBeInTheDocument()
  })

  it("keeps the collapsed desktop inspector across a remount, with the mobile identity intact", async () => {
    const user = userEvent.setup()
    const firstRender = renderShell()
    const hideInspector = screen.getByRole("button", {
      name: "Hide Agent details",
    })
    expect(hideInspector).toHaveAttribute("aria-expanded", "true")

    await user.click(hideInspector)
    expect(
      screen.queryByRole("complementary", { name: "Agent details" })
    ).toBeNull()

    firstRender.unmount()
    renderShell()

    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Show Agent details" })
      ).toHaveAttribute("aria-expanded", "false")
    )
    expect(
      screen.queryByRole("complementary", { name: "Agent details" })
    ).toBeNull()
    expect(
      screen.getByRole("group", {
        name: /Aster, Market brief, Status: Running/,
      })
    ).toBeVisible()
  })

  it("states the open Session's own status in the phone header, not its Agent's", () => {
    renderShell({
      agents: [{ ...agents[0], status: "running" }],
      openSessions: [{ ...openSessions[0], status: "idle" }],
      activeThreadId: openSessions[0].sessionId,
    })
    expect(
      screen.getByRole("group", { name: /Aster, Market brief, Status: Idle/ })
    ).toBeVisible()
  })

  it("opens conversation search and a new Session from the phone header's name", async () => {
    const user = userEvent.setup()
    const onSearch = vi.fn()
    window.addEventListener(CONVERSATION_SEARCH_EVENT, onSearch, { once: true })
    const { props } = renderShell()
    const openMenu = () =>
      user.click(
        within(
          screen.getByRole("group", { name: /Aster, Market brief/ })
        ).getByRole("button")
      )
    await openMenu()
    await user.click(
      await screen.findByRole("menuitem", {
        name: en.actions.searchConversation,
      })
    )
    expect(onSearch).toHaveBeenCalledOnce()
    await openMenu()
    await user.click(
      await screen.findByRole("menuitem", { name: en.actions.newSession })
    )
    expect(props.onCreateSession).toHaveBeenCalledWith("agent-aster")
  })

  it("includes meaningful status in history button names", () => {
    const statusHistory: WorkspaceSession[] = [
      olderSessions[0],
      {
        sessionId: "thread-running-history",
        title: "Running history",
        status: "running",
        updatedAt: "2026-08-31T11:00:00.000Z",
      },
      {
        sessionId: "thread-waiting-history",
        title: "Waiting history",
        status: "waiting-for-input",
        updatedAt: "2026-08-30T11:00:00.000Z",
      },
      {
        sessionId: "thread-failed-history",
        title: "Failed history",
        status: "failed",
        updatedAt: "2026-08-29T11:00:00.000Z",
      },
    ]
    renderShell({
      olderSessions: statusHistory,
      navigationCatalog: new Map([
        [
          "agent-aster",
          {
            agentId: "agent-aster",
            openSessions,
            historySessions: statusHistory,
            archivedSessions: [],
            lastSelectedThreadId: "thread-market",
          },
        ],
      ]),
    })

    const agentsNavigation = screen.getByRole("navigation", { name: "Agents" })
    expect(within(agentsNavigation).queryByRole("img")).not.toBeInTheDocument()

    const inspector = screen.getByRole("complementary", {
      name: "Agent details",
    })
    expect(
      within(inspector).getByRole("button", {
        name: "Open session: Pricing analysis",
      })
    ).toBeInTheDocument()
    expect(
      within(inspector).getByRole("button", {
        name: "Open session: Running history, Status: Running",
      })
    ).toBeInTheDocument()
    expect(
      within(inspector).getByRole("button", {
        name: "Open session: Waiting history, Status: Waiting for you",
      })
    ).toBeInTheDocument()
    expect(
      within(inspector).getByRole("button", {
        name: "Open session: Failed history, Status: Failed",
      })
    ).toBeInTheDocument()
    expect(within(inspector).queryByRole("img")).not.toBeInTheDocument()
  })

  it("traps focus in a narrow-screen drawer and restores it on Escape", async () => {
    const user = userEvent.setup()
    renderShell()

    const trigger = screen.getByRole("button", { name: "Open Agents" })
    await user.click(trigger)

    const drawer = screen.getByRole("dialog", { name: "Agents" })
    expect(
      within(drawer).getByRole("heading", { name: en.productName })
    ).toHaveFocus()

    await user.keyboard("{Escape}")
    expect(screen.queryByRole("dialog", { name: "Agents" })).toBeNull()
    await waitFor(() => expect(trigger).toHaveFocus())
  })

  it("goes back from Activity to the first screen it was opened from", async () => {
    const user = userEvent.setup()
    renderShell()
    await user.click(screen.getByRole("button", { name: "Open Agents" }))
    await user.click(
      within(screen.getByRole("dialog", { name: "Agents" })).getByRole(
        "button",
        { name: /^Activity/ }
      )
    )
    await user.click(
      within(screen.getByRole("dialog", { name: "Activity" })).getByRole(
        "button",
        { name: "Back to Agents" }
      )
    )
    expect(await screen.findByRole("dialog", { name: "Agents" })).toBeVisible()
  })

  it("browses an Agent without switching, then closes after choosing its Session", async () => {
    const user = userEvent.setup()
    const onSelectAgent = vi.fn()
    const onOpenSession = vi.fn()
    renderShell({ onSelectAgent, onOpenSession })

    const trigger = screen.getByRole("button", { name: "Open Agents" })
    await user.click(trigger)
    let drawer = screen.getByRole("dialog", { name: "Agents" })
    await user.click(within(drawer).getByRole("button", { name: /^Mica,/ }))

    expect(onSelectAgent).not.toHaveBeenCalled()
    drawer = screen.getByRole("dialog", { name: "Sessions" })
    expect(within(drawer).getByRole("heading", { name: "Mica" })).toBeVisible()
    await user.click(
      within(drawer).getByRole("button", {
        name: /Open Session: Mica draft/i,
      })
    )

    expect(onSelectAgent).not.toHaveBeenCalled()
    expect(onOpenSession).toHaveBeenCalledWith(
      "thread-mica-draft",
      "agent-mica"
    )
    expect(screen.queryByRole("dialog", { name: "Sessions" })).toBeNull()
    await waitFor(() => expect(trigger).toHaveFocus())
  })

  it("routes rejected action promises to the optional error callback", async () => {
    const user = userEvent.setup()
    const error = new Error("provider unavailable")
    const onActionError = vi.fn()
    renderShell({
      onCreateSession: () => Promise.reject(error),
      onActionError,
    })

    await user.click(
      within(
        screen.getByRole("complementary", { name: "Agent details" })
      ).getByRole("button", { name: "New session" })
    )

    await waitFor(() => expect(onActionError).toHaveBeenCalledWith(error))
  })

  it("offers the notification ask above the conversation, alongside any notice", () => {
    renderShell({ browserSettings: askSettings, activity: noticeActivity() })

    const ask = screen.getByRole("region", { name: en.activity.askTitle })
    expect(ask).toBeVisible()
    // The ask is part of the conversation column, ahead of the thread itself.
    const conversation = screen.getByRole("main", {
      name: en.workspace.conversation,
    })
    expect(
      ask.compareDocumentPosition(conversation) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
    expect(screen.getByText("Assistant UI conversation")).toBeVisible()
    // A transient notice no longer competes with it for one slot.
    expect(screen.getByRole("alert")).toHaveTextContent(en.activity.needsInput)
  })

  it("opens Activity from the notice, clears it, and returns focus to the bell", async () => {
    const user = userEvent.setup()
    const dismissNotice = vi.fn()
    renderShell({ activity: noticeActivity(dismissNotice) })
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()

    await user.click(
      within(screen.getByRole("alert")).getByRole("button", {
        name: `Aster · ${en.activity.needsInput} +1 more`,
      })
    )

    expect(screen.getByRole("dialog", { name: "Activity" })).toBeVisible()
    expect(dismissNotice).toHaveBeenCalledOnce()
    // The phone header's bell leads the DOM and is the one this width shows.
    await user.keyboard("{Escape}")
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    expect(
      screen.getAllByRole("button", { name: "Activity, 2 unread" })[0]
    ).toHaveFocus()
  })
})

describe("the Agent list's hint that the operator may pick an Agent", () => {
  it.each([
    {
      case: "a mouse rests on its row",
      rest: (row: HTMLElement) =>
        fireEvent.pointerEnter(row, { pointerType: "mouse" }),
    },
    {
      case: "a pen rests on its row",
      rest: (row: HTMLElement) =>
        fireEvent.pointerEnter(row, { pointerType: "pen" }),
    },
    {
      case: "focus stays on its row",
      rest: (row: HTMLElement) => act(() => row.focus()),
    },
  ])("names the Agent once when $case", async ({ rest }) => {
    const clock = useFakeClock()
    const onPrepareAgent = vi.fn()
    renderShell({ onPrepareAgent })

    rest(agentRow(/Mica/))
    await clock.advance(1_000)
    await clock.advance(1_000)

    expect(onPrepareAgent.mock.calls).toEqual([["agent-mica"]])
  })

  it("names none for a sweep across the rows, or for a touch", async () => {
    const clock = useFakeClock()
    const onPrepareAgent = vi.fn()
    renderShell({ onPrepareAgent })

    for (const name of [/Aster/, /Mica/]) {
      const row = agentRow(name)
      fireEvent.pointerEnter(row, { pointerType: "mouse" })
      await clock.advance(100)
      fireEvent.pointerLeave(row, { pointerType: "mouse" })
    }
    fireEvent.pointerEnter(agentRow(/Mica/), { pointerType: "touch" })
    await clock.advance(1_000)

    expect(onPrepareAgent).not.toHaveBeenCalled()
  })
})
