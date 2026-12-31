import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import type { ComponentProps } from "react"
import { afterEach, describe, expect, it, vi } from "vitest"

import { createAppHost, setHostForTesting } from "@/host/host"
import {
  DEPLOYMENT,
  fakeShell,
  shellStatus,
} from "@/host/fake-shell.test-helpers"
import type { SessionSearchResult } from "@/runtime-adapters/contracts"

import { useFakeClock } from "../../../test/support/fake-clock"
import {
  AgentSessionHistory,
  type AgentSessionHistoryCopy,
} from "./agent-session-history"
import { SESSION_SEARCH_DEBOUNCE_MS } from "./use-session-search"
import type { AgentSessionNavigation } from "./workspace-navigation-catalog"

afterEach(() => {
  cleanup()
  setHostForTesting(undefined)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const copy: AgentSessionHistoryCopy = {
  searchSessions: "Search sessions",
  searchingSessions: "Searching sessions…",
  newSession: "New session",
  openSessions: "Open sessions",
  history: "History",
  clearSearch: "Clear search",
  loadMoreSessions: "Load more sessions",
  loadingMoreSessions: "Loading more Sessions…",
  noSessions: "No Sessions yet",
  noSearchResults: "No matching Sessions",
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
}

const allActions = {
  rename: true,
  archive: true,
  delete: true,
  pin: true,
  unread: true,
}

const navigation: AgentSessionNavigation = {
  agentId: "agent-a",
  openSessions: [
    {
      sessionId: "open-match",
      title: "Shared research",
      status: "running",
      updatedAt: "2026-09-08T09:00:00.000Z",
      canClose: true,
    },
  ],
  historySessions: [
    {
      sessionId: "history-match",
      title: "Shared findings",
      status: "idle",
      updatedAt: "2026-09-07T09:00:00.000Z",
    },
    {
      sessionId: "open-match",
      title: "Duplicate research",
      status: "running",
      updatedAt: "2026-09-08T09:00:00.000Z",
    },
  ],
  archivedSessions: [],
  lastSelectedThreadId: "history-match",
}

type HistoryProps = ComponentProps<typeof AgentSessionHistory>

function searchResult(sessionId: string): SessionSearchResult {
  return {
    sessionId,
    agentId: "agent-a",
    title: sessionId,
    updatedAt: "2026-09-08T09:00:00.000Z",
  }
}

/** Renders the history over `navigation` with no query and inert callbacks. */
function renderHistory(props: Partial<HistoryProps> = {}) {
  const element = (next: Partial<HistoryProps>) => (
    <AgentSessionHistory
      navigation={navigation}
      activeThreadId={null}
      locale="en"
      copy={copy}
      query=""
      onQueryChange={vi.fn()}
      onOpenSession={vi.fn()}
      {...props}
      {...next}
    />
  )
  const view = render(element({}))
  return {
    rerender: (next: Partial<HistoryProps>) => view.rerender(element(next)),
  }
}

describe("AgentSessionHistory", () => {
  it("offers Session creation beside search, including empty results", async () => {
    const user = userEvent.setup()
    const onCreateSession = vi.fn()
    renderHistory({
      query: "missing",
      onCreateSession,
    })

    const controls = screen.getByRole("group", { name: "Session actions" })
    expect(
      within(controls).getByRole("searchbox", { name: "Search sessions" })
    ).toBeVisible()
    await user.click(
      within(controls).getByRole("button", { name: "New session" })
    )
    expect(onCreateSession).toHaveBeenCalledWith("agent-a")
  })

  it("renders unique open and history rows and opens the chosen owner pair", async () => {
    const user = userEvent.setup()
    const onOpenSession = vi.fn()
    renderHistory({
      activeThreadId: "open-match",
      onOpenSession,
    })

    const open = screen.getByRole("region", { name: "Open sessions" })
    const history = screen.getByRole("region", { name: "History" })
    expect(within(open).getByText("Shared research")).toBeVisible()
    expect(within(history).getByText("Shared findings")).toBeVisible()
    expect(screen.getAllByText(/research/i)).toHaveLength(1)

    await user.click(
      within(history).getByRole("button", {
        name: /Open Session: Shared findings.*Last selected/i,
      })
    )
    expect(onOpenSession).toHaveBeenCalledWith("agent-a", "history-match")
  })

  it("lists every Session of a long History on the phone once it has slid in", async () => {
    const historySessions = Array.from({ length: 30 }, (_, index) => ({
      ...navigation.historySessions[0]!,
      sessionId: `session-${index}`,
      title: `Finding ${index}`,
    }))
    renderHistory({
      phone: true,
      navigation: { ...navigation, openSessions: [], historySessions },
    })

    const history = screen.getByRole("region", { name: "History" })
    expect(within(history).getByText("Finding 0")).toBeVisible()
    expect(await within(history).findByText("Finding 29")).toBeVisible()
  })

  it("names an unread Session last and shows its row indicator", () => {
    renderHistory({
      navigation: {
        ...navigation,
        openSessions: [
          {
            ...navigation.openSessions[0]!,
            status: "waiting-for-input",
            unread: true,
          },
        ],
        historySessions: [],
      },
      activeThreadId: "open-match",
    })

    const row = screen.getByRole("button", {
      name: "Open Session: Shared research, Status: Waiting for input, Selected, Unread",
    })
    expect(within(row).getByTitle("Waiting for input")).toBeVisible()
  })

  it("searches both sections and offers a clear action for an empty result", async () => {
    const user = userEvent.setup()
    const onQueryChange = vi.fn()
    const view = renderHistory({
      query: "research",
      onQueryChange,
    })

    expect(screen.getByRole("region", { name: "Open sessions" })).toBeVisible()
    expect(screen.queryByRole("region", { name: "History" })).toBeNull()

    view.rerender({ query: "missing" })
    expect(screen.getByText("No matching Sessions")).toBeVisible()
    // Without a provider search the titles answer alone, with nothing pending.
    expect(screen.queryByRole("status")).toBeNull()
    await user.click(screen.getByRole("button", { name: "Clear search" }))
    expect(onQueryChange).toHaveBeenCalledWith("")
  })

  it("adds the provider's matches to the title filter once typing pauses", async () => {
    const clock = useFakeClock()
    const onOpenSession = vi.fn()
    const onSearch = vi.fn(async () => [
      searchResult("history-match"),
      // History has not loaded this page yet.
      { ...searchResult("older-match"), title: "Archived notes" },
      { ...searchResult("foreign-match"), agentId: "agent-b" },
    ])
    renderHistory({ query: " research ", onSearch, onOpenSession })

    // The title filter answers at once while the provider search waits.
    expect(screen.getByText("Shared research")).toBeVisible()
    expect(screen.queryByText("Shared findings")).toBeNull()
    expect(screen.getByRole("status")).toHaveTextContent("Searching sessions…")
    await act(() => clock.advance(SESSION_SEARCH_DEBOUNCE_MS - 1))
    expect(onSearch).not.toHaveBeenCalled()

    await act(() => clock.advance(1))
    expect(onSearch).toHaveBeenCalledExactlyOnceWith("research", "agent-a")
    expect(screen.getByText("Shared research")).toBeVisible()
    expect(screen.getByText("Shared findings")).toBeVisible()
    expect(screen.queryByRole("status")).toBeNull()

    // A match not yet loaded is listed in History and opens through its Agent.
    const history = screen.getByRole("region", { name: "History" })
    fireEvent.click(
      within(history).getByRole("button", {
        name: "Open Session: Archived notes",
      })
    )
    expect(onOpenSession).toHaveBeenCalledExactlyOnceWith(
      "agent-a",
      "older-match"
    )
    expect(screen.queryByText("foreign-match")).toBeNull()
  })

  it("keeps the title filter when the provider search fails", async () => {
    const clock = useFakeClock()
    renderHistory({
      query: "research",
      onSearch: () => Promise.reject(new Error("search refused")),
    })

    await act(() => clock.advance(SESSION_SEARCH_DEBOUNCE_MS))
    expect(screen.getByText("Shared research")).toBeVisible()
    expect(screen.queryByText("Shared findings")).toBeNull()
    expect(screen.queryByRole("status")).toBeNull()
  })

  it("lets only the current query's answer narrow the list", async () => {
    const clock = useFakeClock()
    const answers: Array<(rows: SessionSearchResult[]) => void> = []
    const onSearch = vi.fn(
      () =>
        new Promise<readonly SessionSearchResult[]>((resolve) =>
          answers.push(resolve)
        )
    )
    const view = renderHistory({ query: "alpha", onSearch })
    await act(() => clock.advance(SESSION_SEARCH_DEBOUNCE_MS))
    view.rerender({ query: "beta" })
    await act(() => clock.advance(SESSION_SEARCH_DEBOUNCE_MS))
    expect(onSearch.mock.calls).toEqual([
      ["alpha", "agent-a"],
      ["beta", "agent-a"],
    ])

    await act(async () => answers[1]!([searchResult("history-match")]))
    // The older query answers last and is dropped.
    await act(async () => answers[0]!([searchResult("open-match")]))
    expect(screen.getByText("Shared findings")).toBeVisible()
    expect(screen.queryByText("Shared research")).toBeNull()
    expect(screen.queryByRole("status")).toBeNull()

    // A new query does not inherit the previous query's matches.
    view.rerender({ query: "gamma" })
    expect(screen.queryByText("Shared findings")).toBeNull()
    expect(screen.getByRole("status")).toHaveTextContent("Searching sessions…")
  })

  it("offers the same row menu on every listed Session", async () => {
    const user = userEvent.setup()
    const onRename = vi.fn()
    renderHistory({
      activeThreadId: "open-match",
      availability: allActions,
      sessionMenu: { onRename },
    })

    expect(
      screen.getByRole("button", { name: "Session actions: Shared research" })
    ).toBeVisible()
    await user.click(
      screen.getByRole("button", { name: "Session actions: Shared findings" })
    )
    await user.click(await screen.findByRole("menuitem", { name: "Rename" }))
    expect(onRename).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ sessionId: "history-match" })
    )
  })

  it("names a pinned Session and keeps it at the head of its list", () => {
    renderHistory({
      navigation: {
        ...navigation,
        openSessions: [
          { ...navigation.openSessions[0]!, pinned: true },
          {
            sessionId: "open-other",
            title: "Quarterly plan",
            status: "idle",
            updatedAt: "2026-09-09T09:00:00.000Z",
          },
        ],
        historySessions: [],
      },
    })

    const names = within(screen.getByRole("region", { name: "Open sessions" }))
      .getAllByRole("button", { name: /^Open Session:/ })
      .map((row) => row.getAttribute("aria-label"))
    expect(names).toEqual([
      "Open Session: Shared research, Status: Running, Pinned",
      "Open Session: Quarterly plan",
    ])
  })

  it("keeps archived Sessions behind a collapsed disclosure that can restore them", async () => {
    const user = userEvent.setup()
    const onToggleArchive = vi.fn()
    renderHistory({
      navigation: {
        ...navigation,
        archivedSessions: [
          {
            sessionId: "archived-one",
            title: "Campaign retrospective",
            status: "idle",
            updatedAt: "2026-09-01T09:00:00.000Z",
            archived: true,
          },
        ],
      },
      availability: allActions,
      sessionMenu: { onToggleArchive },
    })

    const archived = screen.getByRole("region", { name: "Archived" })
    expect(
      within(archived).getByText("Campaign retrospective")
    ).not.toBeVisible()

    await user.click(
      within(archived).getByRole("heading", { name: "Archived" })
    )
    expect(within(archived).getByText("Campaign retrospective")).toBeVisible()

    await user.click(
      within(archived).getByRole("button", {
        name: "Session actions: Campaign retrospective",
      })
    )
    await user.click(await screen.findByRole("menuitem", { name: "Unarchive" }))
    expect(onToggleArchive).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ sessionId: "archived-one" })
    )
  })

  it("hides the archived disclosure for an Agent without archived Sessions", () => {
    renderHistory({
      availability: allActions,
      sessionMenu: { onToggleArchive: vi.fn() },
    })

    expect(screen.queryByRole("region", { name: "Archived" })).toBeNull()
  })

  it("opens the row menu from a right click on the row", async () => {
    const onDelete = vi.fn()
    const user = userEvent.setup()
    renderHistory({
      navigation: { ...navigation, historySessions: [] },
      activeThreadId: "open-match",
      availability: allActions,
      sessionMenu: { onDelete },
    })

    fireEvent.contextMenu(
      screen.getByRole("button", { name: /Open Session: Shared research/ }),
      { clientX: 20, clientY: 30 }
    )
    await user.click(await screen.findByRole("menuitem", { name: "Delete" }))
    expect(onDelete).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ sessionId: "open-match" })
    )
  })

  it("copies a Session URL on the deployment, not the app's own page", async () => {
    setHostForTesting(createAppHost(fakeShell().bridge, shellStatus()))
    vi.stubGlobal("isSecureContext", true)
    const user = userEvent.setup()
    renderHistory({ navigation: { ...navigation, historySessions: [] } })

    fireEvent.contextMenu(
      screen.getByRole("button", { name: /Open Session: Shared research/ })
    )
    await user.click(
      await screen.findByRole("menuitem", { name: "Copy session URL" })
    )
    await expect(navigator.clipboard.readText()).resolves.toBe(
      `${DEPLOYMENT}/agent-a/open-match`
    )
  })

  it("offers no Session URL in the app before a deployment is stored", async () => {
    setHostForTesting(
      createAppHost(fakeShell().bridge, shellStatus({ storedOrigin: null }))
    )
    const user = userEvent.setup()
    renderHistory({
      sessionMenu: { onRename: vi.fn() },
      availability: allActions,
    })

    await user.click(
      screen.getByRole("button", { name: "Session actions: Shared findings" })
    )
    expect(
      await screen.findByRole("menuitem", { name: "Rename" })
    ).toBeVisible()
    expect(
      screen.queryByRole("menuitem", { name: "Copy session URL" })
    ).toBeNull()
  })

  it("hands a Session to the app from a browser on a platform the app runs on", async () => {
    const assign = vi.fn()
    vi.stubGlobal("location", { ...window.location, assign })
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 15_2) Safari/605.1.15"
    )
    const user = userEvent.setup()
    renderHistory({ navigation: { ...navigation, historySessions: [] } })

    fireEvent.contextMenu(
      screen.getByRole("button", { name: /Open Session: Shared research/ })
    )
    await user.click(
      await screen.findByRole("menuitem", { name: "Open in app" })
    )
    expect(assign).toHaveBeenCalledExactlyOnceWith("aos:/agent-a/open-match")
  })

  it("offers no hand-off to the app where the app does not run", async () => {
    renderHistory({ navigation: { ...navigation, historySessions: [] } })

    fireEvent.contextMenu(
      screen.getByRole("button", { name: /Open Session: Shared research/ })
    )
    expect(
      await screen.findByRole("menuitem", { name: "Copy session URL" })
    ).toBeVisible()
    expect(screen.queryByRole("menuitem", { name: "Open in app" })).toBeNull()
  })

  it("disables an action the runtime does not declare and says so", async () => {
    const user = userEvent.setup()
    renderHistory({
      navigation: { ...navigation, historySessions: [] },
      activeThreadId: "open-match",
      availability: { ...allActions, pin: false },
      sessionMenu: { onRename: vi.fn(), onTogglePin: vi.fn() },
    })

    await user.click(
      screen.getByRole("button", { name: "Session actions: Shared research" })
    )
    expect(
      await screen.findByRole("menuitem", { name: "Rename" })
    ).not.toHaveAttribute("aria-disabled")
    expect(
      screen.getByRole("menuitem", {
        name: "Pin, Unavailable for this runtime",
      })
    ).toHaveAttribute("aria-disabled", "true")
  })

  it("hides runtime-owned actions until the runtime answers", async () => {
    const user = userEvent.setup()
    renderHistory({
      navigation: { ...navigation, historySessions: [] },
      activeThreadId: "open-match",
      onRemoveOpenSession: vi.fn(),
      availability: null,
      sessionMenu: { onRename: vi.fn(), onDelete: vi.fn() },
    })

    await user.click(
      screen.getByRole("button", { name: "Session actions: Shared research" })
    )
    expect(
      await screen.findByRole("menuitem", {
        name: "Remove from open sessions",
      })
    ).toBeVisible()
    expect(screen.queryByRole("menuitem", { name: "Rename" })).toBeNull()
    expect(screen.queryByRole("menuitem", { name: "Delete" })).toBeNull()
  })
})
