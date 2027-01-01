import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { useReducer } from "react"
import { afterEach, describe, expect, it, vi } from "vitest"

import {
  MobileNavigator,
  mobileNavigatorReducer,
  type MobileNavigatorCopy,
  type MobileNavigatorProps,
  type MobileNavigatorState,
} from "./mobile-navigator"
import { completesSwipe, releaseSlide } from "./page-swipe"
import type { WorkspaceAgent, WorkspaceSession } from "./workspace-shell"
import { agentRowCopy } from "./agent-row-label"
import { agentRowMenuCopy } from "./agent-row-menu"
import { en } from "@/lib/i18n/dictionaries/en"
import { useFakeClock } from "../../../test/support/fake-clock"
import { SESSION_SEARCH_DEBOUNCE_MS } from "./use-session-search"

afterEach(cleanup)

const agents: WorkspaceAgent[] = [
  {
    id: "agent-a",
    name: "Researcher",
    description: "Finds primary sources",
    status: "running",
  },
  {
    id: "agent-b",
    name: "Writer",
    description: "Shapes the final answer",
    status: "attention",
    unread: true,
    attention: { count: 1, waiting: 1, failed: 0, top: "waiting" },
  },
]

const session = (
  sessionId: string,
  title: string,
  status: WorkspaceSession["status"] = "idle",
  unread = false
): WorkspaceSession => ({
  sessionId,
  title,
  status,
  updatedAt: "2026-09-08T09:00:00.000Z",
  unread,
  canClose: true,
})

const copy: MobileNavigatorCopy = {
  agents: "Agents",
  sessions: "Sessions",
  backToAgents: "Back to Agents",
  search: "Search",
  searchSessions: "Search sessions",
  searchingSessions: "Searching sessions…",
  openSessions: "Open sessions",
  history: "History",
  newAgent: "New Agent",
  newSession: "New Session",
  manageAgents: "Manage Agents",
  preferences: "Settings",
  agentDetails: "Agent details",
  clearSearch: "Clear search",
  loadMoreSessions: "Load more sessions",
  loadingMoreSessions: "Loading more Sessions…",
  noAgents: "No Agents found",
  noSessions: "No Sessions yet",
  noSearchResults: "No matching Sessions",
  nothingFound: "No matching Agents or sessions",
  newSessionWith: "New session with",
  holdForMore: "Touch and hold a session",
  openSession: "Open Session",
  sessionActions: "Session actions",
  removeOpenSession: "Remove from open sessions",
  selected: "Selected",
  lastSelected: "Last selected",
  statusLabel: "Status",
  status: {
    idle: "Idle",
    running: "Running",
    unknown: "Unknown",
    waitingForInput: "Waiting for input",
    failed: "Failed",
  },
  unread: "Unread",
  archivedSessions: "Archived",
  noArchivedSessions: "No archived sessions",
  pinned: "Pinned",
  archived: "In archive",
  platform: {
    buzz: "From Buzz",
    whatsapp: "From WhatsApp",
    slack: "From Slack",
    telegram: "From Telegram",
    discord: "From Discord",
    email: "From email",
  },
  sessionMenu: {
    sessionActions: "Session actions",
    rename: "Rename",
    pin: "Pin",
    unpin: "Unpin",
    markUnread: "Mark unread",
    markRead: "Mark read",
    archive: "Archive",
    unarchive: "Unarchive",
    branch: "Branch",
    copyLink: "Copy session URL",
    copyLinkFailed: "The session URL could not be copied.",
    openInApp: "Open in app",
    delete: "Delete",
    closeTab: "Close tab",
    removeOpenSession: "Remove from open sessions",
    unavailable: "Unavailable for this runtime",
  },
  agentRow: agentRowCopy(en),
  agentMenu: agentRowMenuCopy(en),
}

const defaultProps = (): MobileNavigatorProps => ({
  state: { view: "agents" },
  title: "AOS",
  agents,
  selectedAgentId: "agent-a",
  activeThreadId: "a-1",
  sessionsByAgentId: [
    {
      agentId: "agent-a",
      openSessions: [
        session("a-1", "Current investigation", "running"),
        session("a-2", "Secondary investigation"),
      ],
      historySessions: [session("a-old", "Earlier findings")],
      archivedSessions: [session("a-archived", "Campaign retrospective")],
      lastSelectedThreadId: "a-1",
    },
    {
      agentId: "agent-b",
      openSessions: [
        session("b-1", "Draft release", "waiting-for-input", true),
      ],
      historySessions: [],
      archivedSessions: [],
      lastSelectedThreadId: "b-1",
    },
  ],
  otherAgents: { count: 2, waiting: 1, failed: 0, top: "waiting" },
  locale: "en",
  copy,
  onStateChange: vi.fn(),
  onOpenSession: vi.fn(),
  onCreateSession: vi.fn(),
  onRemoveOpenSession: vi.fn(),
  onNewAgent: vi.fn(),
  onManageAgents: vi.fn(),
  onAgentDetails: vi.fn(),
  renderAgentIcon: (agent) => <span aria-hidden="true">{agent.name[0]}</span>,
})

describe("mobileNavigatorReducer", () => {
  it.each([
    ["the Agent's page it was opened from", "agent-a", "sessions"],
    ["the first screen once another Agent is selected", "agent-b", "agents"],
  ] as const)(
    "goes back from a conversation to %s",
    (_, selectedAgentId, view) => {
      const closed = mobileNavigatorReducer(
        { view: "sessions", agentId: "agent-a" },
        { type: "DISMISS" }
      )
      expect(
        mobileNavigatorReducer(closed, { type: "OPEN", selectedAgentId }).view
      ).toBe(view)
    }
  )

  it("goes back to the first screen from a conversation opened there", () => {
    const closed = mobileNavigatorReducer(
      { view: "agents" },
      { type: "DISMISS" }
    )
    expect(
      mobileNavigatorReducer(closed, {
        type: "OPEN",
        selectedAgentId: "agent-a",
      })
    ).toEqual({ view: "agents" })
  })

  it("browses Agents, goes back, dismisses, and recovers unavailable Agents", () => {
    const agentsState: MobileNavigatorState = { view: "agents" }
    expect(
      mobileNavigatorReducer(agentsState, {
        type: "BROWSE_AGENT",
        agentId: "agent-b",
      })
    ).toEqual({ view: "sessions", agentId: "agent-b" })
    expect(
      mobileNavigatorReducer(
        { view: "sessions", agentId: "agent-b" },
        { type: "BACK_TO_AGENTS" }
      )
    ).toEqual({ view: "agents" })
    expect(mobileNavigatorReducer(agentsState, { type: "DISMISS" })).toEqual({
      view: "closed",
    })
    expect(
      mobileNavigatorReducer(
        { view: "sessions", agentId: "missing" },
        { type: "BROWSED_AGENT_UNAVAILABLE" }
      )
    ).toEqual({ view: "agents" })
  })

  it.each([
    ["settings", { view: "settings" }],
    ["agents", { view: "agents" }],
  ] as const)(
    "leaves the Agent list opened from %s back where it was opened",
    (from, back) => {
      const opened = mobileNavigatorReducer(
        { view: from },
        { type: "OPEN_AGENT_SETTINGS", from }
      )
      expect(opened).toEqual({ view: "agentSettings", from })
      expect(
        mobileNavigatorReducer(opened, { type: "LEAVE_AGENT_SETTINGS" })
      ).toEqual(back)
    }
  )
})

describe("MobileNavigator", () => {
  it("lists every Agent's Sessions on the first screen, whoever waits first", () => {
    const props = defaultProps()
    props.sessionsByAgentId[0]!.openSessions = [
      {
        ...session("a-1", "Current investigation"),
        updatedAt: "2026-09-09T09:00:00.000Z",
      },
      { ...session("a-2", "Kept investigation"), pinned: true },
    ]
    render(<MobileNavigator {...props} />)

    const rows = within(
      screen.getByRole("region", { name: "Sessions" })
    ).getAllByRole("button")
    expect(rows.map((row) => row.getAttribute("aria-label"))).toEqual([
      expect.stringMatching(/Draft release, Writer, .*Waiting for input/),
      expect.stringMatching(/Kept investigation, Researcher/),
      expect.stringMatching(/Current investigation, Researcher/),
      expect.stringMatching(/Earlier findings, Researcher/),
    ])
    fireEvent.click(rows[0]!)
    expect(props.onOpenSession).toHaveBeenCalledWith("agent-b", "b-1")
  })

  it("finds a Session no list has loaded yet, among the Agents shown", async () => {
    const clock = useFakeClock()
    const props = defaultProps()
    props.onSearchSessions = async () =>
      [
        ["agent-a", "a-far", "Forgotten budget"],
        ["agent-a", "a-archived", "Campaign retrospective"],
        ["agent-gone", "gone-1", "Budget of a hidden Agent"],
      ].map(([agentId, sessionId, title]) => ({
        agentId: agentId!,
        sessionId: sessionId!,
        title: title!,
        updatedAt: "2026-01-02T00:00:00.000Z",
      }))
    render(<MobileNavigator {...props} />)

    fireEvent.change(screen.getByRole("searchbox", { name: "Search" }), {
      target: { value: "budget" },
    })
    expect(screen.getByRole("status")).toHaveTextContent("Searching sessions…")
    await act(() => clock.advance(SESSION_SEARCH_DEBOUNCE_MS))

    const [row, ...others] = screen.getAllByRole("button", {
      name: /^Open Session: /,
    })
    expect(others).toEqual([])
    fireEvent.click(row!)
    expect(props.onOpenSession).toHaveBeenCalledWith("agent-a", "a-far")
  })

  it("asks which Agent a new Session from the first screen is with", async () => {
    const user = userEvent.setup()
    const props = defaultProps()
    render(<MobileNavigator {...props} />)
    await user.click(screen.getByRole("button", { name: "New Session" }))
    await user.click(await screen.findByRole("menuitem", { name: /Writer/ }))
    expect(props.onCreateSession).toHaveBeenCalledWith("agent-b")
    expect(props.onStateChange).toHaveBeenCalledWith({ type: "DISMISS" })
  })

  it("drills into an Agent without selecting a conversation", () => {
    const props = defaultProps()
    render(<MobileNavigator {...props} />)

    fireEvent.click(screen.getByRole("button", { name: /^Writer,/ }))

    expect(props.onStateChange).toHaveBeenCalledWith({
      type: "BROWSE_AGENT",
      agentId: "agent-b",
    })
    expect(props.onOpenSession).not.toHaveBeenCalled()
  })

  it("closes onto a pending draft instead of browsing a Session list", () => {
    const props = defaultProps()
    props.agents = [...agents, { id: "draft-pending", name: "New Agent" }]
    props.selectedAgentId = "draft-pending"
    render(<MobileNavigator {...props} />)

    fireEvent.click(screen.getByRole("button", { name: /^New Agent, draft/ }))

    expect(props.onStateChange).toHaveBeenCalledWith({ type: "DISMISS" })
    expect(props.onOpenSession).not.toHaveBeenCalled()
    expect(props.onStateChange).not.toHaveBeenCalledWith({
      type: "BROWSE_AGENT",
      agentId: "draft-pending",
    })
  })

  it("selects a draft's only interview Session instead of browsing it", () => {
    const props = defaultProps()
    props.agents = [...agents, { id: "draft:interview-1", name: "New Agent" }]
    props.sessionsByAgentId = [
      ...props.sessionsByAgentId,
      {
        agentId: "draft:interview-1",
        openSessions: [session("interview-1", "New Agent")],
        historySessions: [],
        archivedSessions: [],
        lastSelectedThreadId: "interview-1",
      },
    ]
    render(<MobileNavigator {...props} />)

    fireEvent.click(screen.getByRole("button", { name: /^New Agent, draft/ }))

    expect(props.onStateChange).toHaveBeenCalledWith({ type: "DISMISS" })
    expect(props.onOpenSession).toHaveBeenCalledWith(
      "draft:interview-1",
      "interview-1"
    )
    expect(props.onStateChange).not.toHaveBeenCalledWith({
      type: "BROWSE_AGENT",
      agentId: "draft:interview-1",
    })
  })

  it("shows each Agent's count and filters Agents by name or description", () => {
    const props = defaultProps()
    render(<MobileNavigator {...props} />)

    const writer = screen.getByRole("button", {
      name: /^Writer, .*1 waiting for you/,
    })
    expect(within(writer).getByText("1")).toHaveAttribute("aria-hidden", "true")
    fireEvent.change(screen.getByRole("searchbox", { name: "Search" }), {
      target: { value: "primary sources" },
    })
    expect(screen.getByRole("button", { name: /Researcher/ })).toBeVisible()
    expect(
      screen.queryByRole("button", { name: /Writer/ })
    ).not.toBeInTheDocument()
  })

  it("offers each Agent row the rail's menu on a long press", async () => {
    const user = userEvent.setup()
    const onSetMuted = vi.fn()
    const props = defaultProps()
    props.agentMenu = (agent) =>
      agent.id === "agent-b" ? { muted: false, onSetMuted } : {}
    render(<MobileNavigator {...props} />)

    // A long press reaches Base UI's context menu as this event.
    fireEvent.contextMenu(screen.getByRole("button", { name: /^Writer,/ }), {
      clientX: 16,
      clientY: 24,
    })
    await user.click(
      await screen.findByRole("menuitem", {
        name: en.actions.muteNotifications,
      })
    )
    expect(onSetMuted).toHaveBeenCalledExactlyOnceWith(true)
  })

  it("renders a browsed Agent's open and historical Sessions and opens the chosen owner pair", () => {
    const props = defaultProps()
    props.state = { view: "sessions", agentId: "agent-b" }
    render(<MobileNavigator {...props} />)

    expect(screen.getByRole("heading", { name: "Writer" })).toBeVisible()
    expect(screen.getByRole("heading", { name: "Open sessions" })).toBeVisible()
    expect(
      screen.queryByRole("heading", { name: "History" })
    ).not.toBeInTheDocument()

    fireEvent.click(
      screen.getByRole("button", { name: /Open Session: Draft release/i })
    )
    expect(props.onOpenSession).toHaveBeenCalledWith("agent-b", "b-1")
    expect(props.onStateChange).toHaveBeenCalledWith({ type: "DISMISS" })
  })

  it("dismisses when choosing the current Session without switching it again", () => {
    const props = defaultProps()
    props.state = { view: "sessions", agentId: "agent-a" }
    render(<MobileNavigator {...props} />)

    fireEvent.click(
      screen.getByRole("button", {
        name: /Open Session: Current investigation/i,
      })
    )

    expect(props.onStateChange).toHaveBeenCalledWith({ type: "DISMISS" })
    expect(props.onOpenSession).not.toHaveBeenCalled()
  })

  it("keeps the Session row and its overflow action as separate controls", async () => {
    const user = userEvent.setup()
    const props = defaultProps()
    props.state = { view: "sessions", agentId: "agent-a" }
    render(<MobileNavigator {...props} />)

    const row = document.querySelector<HTMLElement>('[data-session-id="a-2"]')
    expect(row).not.toBeNull()
    const openButton = within(row!).getByRole("button", {
      name: /Open Session: Secondary investigation/i,
    })
    const actionsButton = within(row!).getByRole("button", {
      name: /Session actions: Secondary investigation/i,
    })
    expect(openButton.contains(actionsButton)).toBe(false)

    await user.click(actionsButton)
    await user.click(
      await screen.findByRole("menuitem", {
        name: "Remove from open sessions",
      })
    )
    expect(props.onRemoveOpenSession).toHaveBeenCalledWith("agent-a", "a-2")
    expect(props.onStateChange).toHaveBeenCalledWith({ type: "DISMISS" })
  })

  it("offers the runtime Session actions and the archived disclosure in the drawer", async () => {
    const user = userEvent.setup()
    const props = defaultProps()
    props.state = { view: "sessions", agentId: "agent-a" }
    props.availability = {
      rename: true,
      archive: true,
      delete: false,
      pin: true,
      unread: true,
    }
    const onRename = vi.fn()
    props.sessionMenu = { onRename, onDelete: vi.fn() }
    render(<MobileNavigator {...props} />)

    await user.click(
      screen.getByRole("button", {
        name: /Session actions: Current investigation/i,
      })
    )
    await user.click(await screen.findByRole("menuitem", { name: "Rename" }))
    expect(onRename).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ sessionId: "a-1" })
    )

    const archived = screen.getByRole("region", { name: "Archived" })
    expect(
      within(archived).getByText("Campaign retrospective")
    ).not.toBeVisible()
    await user.click(
      within(archived).getByRole("heading", { name: "Archived" })
    )
    expect(within(archived).getByText("Campaign retrospective")).toBeVisible()
  })

  it("preserves visible Session ordering while open, removes missing rows, and appends discoveries", () => {
    const props = defaultProps()
    props.state = { view: "sessions", agentId: "agent-a" }
    const view = render(<MobileNavigator {...props} />)

    const updated = defaultProps()
    updated.state = props.state
    updated.sessionsByAgentId = [
      {
        agentId: "agent-a",
        openSessions: [
          session("a-3", "New discovery"),
          session("a-2", "Secondary investigation updated"),
        ],
        historySessions: [session("a-old", "Earlier findings")],
        archivedSessions: [],
        lastSelectedThreadId: "a-2",
      },
    ]
    view.rerender(<MobileNavigator {...updated} />)

    const names = within(screen.getByLabelText("Open sessions"))
      .getAllByRole("button", { name: /^Open Session:/i })
      .map((button) => button.getAttribute("aria-label"))
    expect(names).toEqual([
      expect.stringContaining("Secondary investigation updated"),
      expect.stringContaining("New discovery"),
    ])
  })

  it("leads the open list with a Session pinned while the drawer is open", () => {
    const props = defaultProps()
    props.state = { view: "sessions", agentId: "agent-a" }
    const view = render(<MobileNavigator {...props} />)

    // The provider answers a pin by moving the row out of history and into the
    // open list, where the pin has to lead however late the row arrives.
    const updated = defaultProps()
    updated.state = props.state
    updated.sessionsByAgentId = [
      {
        agentId: "agent-a",
        openSessions: [
          { ...session("a-old", "Earlier findings"), pinned: true },
          session("a-1", "Current investigation", "running"),
          session("a-2", "Secondary investigation"),
        ],
        historySessions: [],
        archivedSessions: [],
        lastSelectedThreadId: "a-1",
      },
    ]
    view.rerender(<MobileNavigator {...updated} />)

    const names = within(screen.getByLabelText("Open sessions"))
      .getAllByRole("button", { name: /^Open Session:/i })
      .map((button) => button.getAttribute("aria-label"))
    expect(names).toEqual([
      expect.stringContaining("Earlier findings, Pinned"),
      expect.stringContaining("Current investigation"),
      expect.stringContaining("Secondary investigation"),
    ])
  })

  it("filters Sessions, clears an empty search, and creates for the browsed Agent", () => {
    const props = defaultProps()
    props.state = { view: "sessions", agentId: "agent-a" }
    render(<MobileNavigator {...props} />)

    fireEvent.change(
      screen.getByRole("searchbox", { name: "Search sessions" }),
      {
        target: { value: "missing" },
      }
    )
    expect(screen.getByText("No matching Sessions")).toBeVisible()
    fireEvent.click(screen.getAllByRole("button", { name: "Clear search" })[0]!)
    expect(
      screen.getByRole("button", {
        name: /^Open Session: Current investigation/i,
      })
    ).toBeVisible()

    expect(screen.getAllByRole("button", { name: "New Session" })).toHaveLength(
      1
    )
    fireEvent.click(screen.getByRole("button", { name: "New Session" }))
    expect(props.onCreateSession).toHaveBeenCalledWith("agent-a")
    expect(props.onStateChange).toHaveBeenCalledWith({ type: "DISMISS" })
  })

  it("opens the app's Settings as its own destination, and goes back to Agents", async () => {
    const user = userEvent.setup()
    function Navigator() {
      const [state, dispatch] = useReducer(mobileNavigatorReducer, {
        view: "agents",
      })
      return (
        <MobileNavigator
          {...defaultProps()}
          state={state}
          onStateChange={dispatch}
          settings={<p>App settings</p>}
        />
      )
    }
    render(<Navigator />)

    // With app Settings, Manage Agents lives inside it, not in the footer.
    expect(screen.queryByRole("button", { name: "Manage Agents" })).toBeNull()
    await user.click(screen.getByRole("button", { name: "Settings" }))
    expect(screen.getByRole("heading", { name: "Settings" })).toHaveFocus()
    expect(screen.getByText("App settings")).toBeVisible()
    expect(screen.queryByRole("navigation", { name: "Agents" })).toBeNull()

    await user.click(screen.getByRole("button", { name: "Back to Agents" }))
    expect(screen.getByRole("navigation", { name: "Agents" })).toBeVisible()
    expect(screen.queryByText("App settings")).toBeNull()
  })

  it("keeps the browser's preferences in the footer where there is no app Settings", () => {
    render(
      <MobileNavigator
        {...defaultProps()}
        preferences={<button type="button">Theme</button>}
      />
    )
    expect(screen.getByRole("button", { name: "Theme" })).toBeVisible()
    expect(screen.getByRole("button", { name: "Manage Agents" })).toBeVisible()
    expect(screen.queryByRole("button", { name: "Settings" })).toBeNull()
  })

  it.each([
    {
      locale: "en",
      view: { view: "sessions", agentId: "agent-a" },
      dx: 80,
      dy: 10,
      back: "BACK_TO_AGENTS",
    },
    {
      locale: "en",
      view: { view: "sessions", agentId: "agent-a" },
      dx: -80,
      dy: 10,
      back: null,
    },
    {
      locale: "en",
      view: { view: "sessions", agentId: "agent-a" },
      dx: 6,
      dy: 0,
      back: null,
    },
    {
      locale: "en",
      view: { view: "sessions", agentId: "agent-a" },
      dx: 80,
      dy: 60,
      back: null,
    },
    {
      locale: "he",
      view: { view: "sessions", agentId: "agent-a" },
      dx: -80,
      dy: 10,
      back: "BACK_TO_AGENTS",
    },
    {
      locale: "he",
      view: { view: "sessions", agentId: "agent-a" },
      dx: 80,
      dy: 10,
      back: null,
    },
    {
      locale: "en",
      view: { view: "settings" },
      dx: 80,
      dy: 10,
      back: "BACK_TO_AGENTS",
    },
    {
      locale: "en",
      view: { view: "agentSettings", from: "settings" },
      dx: 80,
      dy: 10,
      back: "LEAVE_AGENT_SETTINGS",
    },
    { locale: "en", view: { view: "agents" }, dx: 80, dy: 10, back: null },
  ] as const)(
    "a $locale swipe of $dx,$dy on the $view.view page, released, sends $back",
    ({ locale, view, dx, dy, back }) => {
      vi.useFakeTimers()
      try {
        const props = defaultProps()
        props.locale = locale
        props.state = view
        const { container } = render(<MobileNavigator {...props} />)
        const navigator = container.firstElementChild as HTMLElement

        fireEvent.touchStart(navigator, {
          touches: [{ clientX: 150, clientY: 300 }],
        })
        fireEvent.touchMove(navigator, {
          touches: [{ clientX: 150 + dx, clientY: 300 + dy }],
        })
        // Nothing goes back while the finger is still down.
        expect(props.onStateChange).not.toHaveBeenCalled()
        fireEvent.touchEnd(navigator, { touches: [] })
        act(() => vi.advanceTimersByTime(1000))

        if (back)
          expect(props.onStateChange).toHaveBeenCalledWith({ type: back })
        else expect(props.onStateChange).not.toHaveBeenCalled()
      } finally {
        vi.useRealTimers()
      }
    }
  )

  it("a back swipe that starts on a Session row does not open its menu", () => {
    vi.useFakeTimers()
    try {
      const props = defaultProps()
      props.state = { view: "sessions", agentId: "agent-a" }
      props.availability = {
        rename: true,
        archive: true,
        delete: false,
        pin: true,
        unread: true,
      }
      props.sessionMenu = { onRename: vi.fn(), onDelete: vi.fn() }
      render(<MobileNavigator {...props} />)
      const row = screen.getByRole("button", {
        name: /^Open Session: Current investigation/i,
      })

      fireEvent.touchStart(row, { touches: [{ clientX: 100, clientY: 300 }] })
      act(() => vi.advanceTimersByTime(200))
      fireEvent.touchMove(row, { touches: [{ clientX: 500, clientY: 302 }] })
      act(() => vi.advanceTimersByTime(600))

      expect(screen.queryByRole("menuitem", { name: "Rename" })).toBeNull()
      fireEvent.touchEnd(row, { touches: [] })
      act(() => vi.advanceTimersByTime(1000))
      expect(props.onStateChange).toHaveBeenCalledWith({
        type: "BACK_TO_AGENTS",
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it.each([
    { distance: 250, velocity: 1.5 },
    { distance: 120, velocity: 8 },
    { distance: 15, velocity: 2 },
  ])(
    "a page let go $distance px from its end at $velocity px/ms is seen to stop there",
    ({ distance, velocity }) => {
      vi.stubGlobal("matchMedia", () => ({ matches: false }))
      try {
        const { duration, ease } = releaseSlide(distance, velocity)
        const steps = ease.match(/[\d.]+/g)!.map(Number)
        expect(Math.max(...steps)).toBe(1)
        expect(steps.at(-1)).toBe(1)
        expect(duration).toBeGreaterThanOrEqual(300)
      } finally {
        vi.unstubAllGlobals()
      }
    }
  )

  it.each([
    { offset: 400, velocity: 0, back: true },
    { offset: 700, velocity: -0.8, back: false },
    { offset: 300, velocity: 0, back: false },
    { offset: 60, velocity: 0.8, back: true },
    { offset: 0, velocity: 0.8, back: false },
  ])(
    "a back swipe released at $offset px of 1000 moving $velocity px/ms goes back: $back",
    ({ offset, velocity, back }) => {
      expect(completesSwipe(offset, 1000, velocity)).toBe(back)
    }
  )

  it("uses RTL direction and exposes the navigation actions", () => {
    const props = defaultProps()
    props.locale = "he"
    props.state = { view: "sessions", agentId: "agent-a" }
    const { container } = render(<MobileNavigator {...props} />)

    expect(container.firstElementChild).toHaveAttribute("dir", "rtl")
    fireEvent.click(
      screen.getByRole("button", {
        name: "Back to Agents, 2 unread, 1 waiting for you",
      })
    )
    expect(props.onStateChange).toHaveBeenCalledWith({ type: "BACK_TO_AGENTS" })
  })
})
