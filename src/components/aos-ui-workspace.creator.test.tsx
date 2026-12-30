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
import { describe, expect, it, vi } from "vitest"

import { en } from "@/lib/i18n/dictionaries/en"
import {
  draftAgentId,
  FINISHED_DRAFT_WINDOW_MS,
  PENDING_DRAFT_AGENT_ID,
} from "@/runtime-adapters/draft-agents"

import {
  deferred,
  expectWorkspaceAt,
  draftAgents,
  FIXTURE_NOW,
  FixtureAosUiApp,
  type FixtureWorkspace,
  interviewSession,
  interviewWorkspace,
  renderNavigation,
  renderWorkspace,
  resetWorkspaceBetweenTests,
  type TestRuntime,
  useBuilderSignalRuntime,
  useCreatedAgentRuntime,
  useFixtureBundle,
  useGatedMetadataRuntime,
  usePendingInterviewRuntime,
  type WorkspaceNavigation,
} from "./aos-ui-workspace.test-helpers"

vi.mock("react-router", () => import("./test-utils/window-router"))

resetWorkspaceBetweenTests()

const fixtureClock = { readNow: () => FIXTURE_NOW }

/** A clock a test moves past the time a finished interview keeps its row. */
function finishedDraftClock() {
  let current = FIXTURE_NOW
  return {
    readNow: () => current,
    passFinishedWindow() {
      current = new Date(FIXTURE_NOW.getTime() + FINISHED_DRAFT_WINDOW_MS)
    },
  }
}

/** The fixture with its creator, over `workspace` when one is given. */
const creatorFixture =
  (workspace?: FixtureWorkspace, initialThreadId?: string) => () =>
    useFixtureBundle({
      enableAgentCreator: true,
      initialThreadId,
      ...(workspace ? { testOnly: { workspace } } : {}),
    })

const sora = { kind: "ready", id: "agent-sora", name: "Sora" } as const

const agentIds = (nav: WorkspaceNavigation) =>
  nav.displayAgents.map(({ id }) => id)

/** The texts of the messages on the runtime's main thread. */
const threadTexts = (runtime: TestRuntime) =>
  runtime.assistantRuntime.thread
    .getState()
    .messages.flatMap(({ content }) =>
      content.flatMap((part) => (part.type === "text" ? [part.text] : []))
    )

const workspaceError = (nav: WorkspaceNavigation) =>
  (nav.agentError ?? nav.sessionError ?? nav.threadListError)?.message

/** Opens the builder and waits until its interview Session exists. */
async function openInterview(
  view: { nav: WorkspaceNavigation },
  provider: () => FixtureWorkspace
) {
  await waitFor(() => expect(view.nav.selectedAgentId).toBe("agent-aster"))
  await act(() => view.nav.openAgentBuilder())
  const interview = interviewSession(provider())!
  await waitFor(() =>
    expect(view.nav.selectedAgentId).toBe(draftAgentId(interview.sessionId))
  )
  return interview
}

describe("AosUiApp fixture composition", () => {
  // Full mount: the Commands palette builds its Agent list inside the
  // workspace, from the same roster the rail shows.
  it("does not expose Agent creation in the public fixture demo, nor the creator in Agent navigation or Commands", async () => {
    const user = userEvent.setup()
    render(<FixtureAosUiApp locale="en" dictionary={en} />)

    await screen.findByRole("button", { name: /^Aster,/ })
    expect(screen.getByRole("button", { name: "Manage Agents" })).toBeVisible()
    expect(screen.queryByText("Agent Creator")).toBeNull()
    expect(screen.queryByRole("button", { name: "New Agent" })).toBeNull()
    expect(screen.queryByRole("button", { name: /^Agent Creator,/ })).toBeNull()

    await user.click(screen.getByRole("button", { name: /^Commands \(/ }))
    expect(
      screen.queryByRole("button", { name: "Select Agent: Agent Creator" })
    ).toBeNull()
  })

  // Full mount: the rail's New Agent button, the thread, the draft row, and
  // the Commands palette only meet in the workspace.
  it("opens the interview as its own New Agent draft", async () => {
    const user = userEvent.setup()
    const view = renderWorkspace(creatorFixture(), fixtureClock)

    await user.click(await screen.findByRole("button", { name: "New Agent" }))

    expect(await screen.findByText(en.creator.kickoff)).toBeVisible()
    const draftRow = await screen.findByRole("button", {
      name: /^New Agent, draft/,
    })
    expect(draftRow).toHaveAttribute("aria-current", "true")
    const interview = interviewSession(
      view.runtime.workspace as FixtureWorkspace
    )!
    expect(window.location.pathname).toBe(
      `/draft%3A${interview.sessionId}/${interview.sessionId}`
    )
    expect(screen.queryByRole("button", { name: /^Agent Creator/ })).toBeNull()

    await user.click(screen.getByRole("button", { name: /^Commands \(/ }))
    expect(
      screen.getByRole("button", { name: "Select Agent: New Agent" })
    ).toBeVisible()
  })

  it.each<[string, () => TestRuntime]>([
    ["a draft", () => usePendingInterviewRuntime(Promise.resolve())],
    ["a Session the provider makes", creatorFixture()],
  ])(
    "starts a new chat with a first message in %s, leaving the open one alone",
    async (_, useRuntime) => {
      const view = renderNavigation(useRuntime, fixtureClock)
      await waitFor(() => expect(view.nav.selectedAgentId).toBe("agent-aster"))
      const before = view.nav.visibleThreadId

      await act(() => view.nav.startSession("agent-aster", "Add my Mac."))

      await waitFor(() =>
        expect(threadTexts(view.runtime)).toEqual(
          expect.arrayContaining(["Add my Mac."])
        )
      )
      expect(threadTexts(view.runtime)[0]).toBe("Add my Mac.")
      expect(view.nav.selectedAgentId).toBe("agent-aster")
      expect(view.nav.visibleThreadId).not.toBe(before)
    }
  )

  it("opens New Agent as a pending draft before its Session exists", async () => {
    const firstTurn = deferred<void>()
    const view = renderNavigation(
      () => usePendingInterviewRuntime(firstTurn.promise),
      fixtureClock
    )
    await waitFor(() => expect(view.nav.selectedAgentId).toBe("agent-aster"))

    await act(() => view.nav.openAgentBuilder())

    expect(view.nav.selectedAgentId).toBe(PENDING_DRAFT_AGENT_ID)
    expect(view.nav.selectedAgentIsDraft).toBe(true)
    expect(window.location.pathname).toBe("/draft-pending")
    expect(threadTexts(view.runtime)).toContain(en.creator.kickoff)
    expect(
      view.runtime.workspace
        .listAllSessionMetadata()
        .map(({ agentId }) => agentId)
    ).toEqual(["agent-aster"])

    // Reselecting the pending draft keeps its interview.
    await act(() => view.nav.selectAgent(PENDING_DRAFT_AGENT_ID))
    expect(threadTexts(view.runtime)).toContain(en.creator.kickoff)
    expect(window.location.pathname).toBe("/draft-pending")

    await act(async () => firstTurn.resolve())

    const interview = await waitFor(() =>
      interviewSession(view.runtime.workspace)!
    )
    await waitFor(() =>
      expect(window.location.pathname).toBe(
        `/draft%3A${interview.sessionId}/${interview.sessionId}`
      )
    )
    expect(view.nav.selectedAgentId).toBe(draftAgentId(interview.sessionId))
  })

  it.each(["finished", "failed"] as const)(
    "renames the pending interview's Session New Agent once, after its first turn ends (%s)",
    async (outcome) => {
      const firstTurn = deferred<void>()
      const view = renderNavigation(
        () => usePendingInterviewRuntime(firstTurn.promise),
        fixtureClock
      )
      await waitFor(() => expect(view.nav.selectedAgentId).toBe("agent-aster"))
      const workspace = view.runtime.workspace
      const rename = vi.spyOn(workspace, "setSessionTitle")
      // The kickoff's turn reports nothing, so the test ends each turn itself.
      vi.spyOn(workspace, "beginRunActivity").mockReturnValueOnce(undefined)
      await act(() => view.nav.openAgentBuilder())
      await act(async () => firstTurn.resolve())
      const interview = await waitFor(() => interviewSession(workspace)!)
      await waitFor(() =>
        expect(view.nav.selectedAgentId).toBe(draftAgentId(interview.sessionId))
      )
      // The provider may not have stored the Session a rename writes to yet.
      expect(rename).not.toHaveBeenCalled()

      const endTurn = () =>
        act(async () =>
          workspace.finishRunActivity(
            workspace.beginRunActivity(interview.sessionId),
            outcome
          )
        )
      await endTurn()
      await waitFor(() =>
        expect(rename).toHaveBeenCalledWith(interview.sessionId, "New Agent")
      )
      await endTurn()
      expect(rename).toHaveBeenCalledOnce()
    }
  )

  it("discards a pending draft deleting no Session, and a started draft by deleting its interview Session", async () => {
    const expectDraftRetired = async (nav: () => WorkspaceNavigation) => {
      await waitFor(() => expect(draftAgents(nav())).toEqual([]))
      await waitFor(() => expect(nav().selectedAgentId).toBe("agent-aster"))
    }
    const firstTurn = deferred<void>()
    const pending = renderNavigation(
      () => usePendingInterviewRuntime(firstTurn.promise),
      fixtureClock
    )
    await waitFor(() => expect(pending.nav.selectedAgentId).toBe("agent-aster"))
    await act(() => pending.nav.openAgentBuilder())
    const before = pending.runtime.workspace.listAllSessionMetadata()

    await act(() => pending.nav.discardDraft(PENDING_DRAFT_AGENT_ID))

    await expectDraftRetired(() => pending.nav)
    expect(pending.runtime.workspace.listAllSessionMetadata()).toEqual(before)
    expect(workspaceError(pending.nav)).toBeUndefined()
    expect(pending.nav.actionError).toBeNull()

    cleanup()
    const started = renderNavigation(creatorFixture(), fixtureClock)
    const provider = () => started.runtime.workspace as FixtureWorkspace
    const interview = await openInterview(started, provider)

    await act(() => started.nav.discardDraft(draftAgentId(interview.sessionId)))

    await expectDraftRetired(() => started.nav)
    const threads = started.runtime.assistantRuntime.threads.getState()
    expect(
      threads.threadIds.map((id) => threads.threadItems[id]?.remoteId)
    ).not.toContain(interview.sessionId)
  })

  // Full mount: the Todo dock's and the draft row's Hebrew copy render from
  // separate parts of the workspace.
  it("localizes Session-scoped Todo copy, the interview draft, and its prompt in Hebrew", async () => {
    const user = userEvent.setup()
    renderWorkspace(creatorFixture(), { locale: "he", ...fixtureClock })

    const dock = await screen.findByRole("region", {
      name: "משימות השיחה",
    })
    expect(within(dock).getByText("משימות השיחה")).toBeInTheDocument()
    expect(
      within(dock).getByText("3 מתוך 5 משימות בשיחה הושלמו")
    ).toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: "סוכן חדש" }))

    expect(await screen.findByText("בוא ניצור סוכן חדש.")).toBeVisible()
    expect(
      await screen.findByRole("button", { name: /^סוכן חדש, טיוטה/ })
    ).toHaveAttribute("aria-current", "true")
  })

  it("rebuilds an unresolved draft from provider Sessions after a reload", async () => {
    const workspace = interviewWorkspace(0)
    const first = renderNavigation(creatorFixture(workspace), fixtureClock)
    await waitFor(() => expect(draftAgents(first.nav)).toHaveLength(1))

    cleanup()
    const reloaded = renderNavigation(creatorFixture(workspace), fixtureClock)

    await waitFor(() =>
      expect(draftAgents(reloaded.nav)).toEqual([
        expect.objectContaining({ id: draftAgentId("interview-thread") }),
      ])
    )
  })

  it("hides an interview older than the draft window", async () => {
    const view = renderNavigation(
      creatorFixture(interviewWorkspace(48 * 60 * 60 * 1000)),
      fixtureClock
    )

    await waitFor(() => expect(view.nav.selectedAgentId).toBe("agent-aster"))
    expect(draftAgents(view.nav)).toEqual([])
  })

  it("never treats a draft as the default Agent", async () => {
    window.history.replaceState({}, "", "/")
    const view = renderNavigation(
      creatorFixture(interviewWorkspace(0)),
      fixtureClock
    )

    await waitFor(() => expect(draftAgents(view.nav)).toHaveLength(1))
    expect(view.nav.selectedAgentId).toBe("agent-aster")
  })

  it("keeps a selected draft selected while Session metadata refreshes", async () => {
    const workspace = interviewWorkspace(0)
    const draftId = draftAgentId("interview-thread")
    const refresh = deferred<void>()
    let holding = false
    const hold = async () => {
      if (holding) await refresh.promise
    }
    const view = renderNavigation(
      () => useGatedMetadataRuntime(workspace, hold),
      fixtureClock
    )
    await waitFor(() => expect(draftAgents(view.nav)).toHaveLength(1))
    await act(() => view.nav.selectAgent(draftId))
    // A draft row opens its one interview, never a New session of its own.
    await expectWorkspaceAt(
      view,
      "/draft%3Ainterview-thread/interview-thread",
      "interview-thread"
    )

    holding = true
    await act(async () => {
      await workspace.createSession("agent-mica", { title: "Later" })
      await view.runtime.assistantRuntime.threads.reload()
    })

    expect(view.nav.selectedAgentId).toBe(draftId)

    holding = false
    await act(async () => refresh.resolve())
    await waitFor(() => expect(view.nav.selectedAgentId).toBe(draftId))
  })

  it("keeps the operator in a finished interview, retires its row once it is idle and they leave, and creates its Agent no Session", async () => {
    const clock = finishedDraftClock()
    const view = renderNavigation(creatorFixture(), clock)
    const provider = () => view.runtime.workspace as FixtureWorkspace
    await waitFor(() => expect(view.nav.selectedAgentId).toBe("agent-aster"))
    const createSession = vi.spyOn(provider(), "createSession")
    const interview = await openInterview(view, provider)
    const draftId = draftAgentId(interview.sessionId)

    clock.passFinishedWindow()
    await act(async () =>
      provider().completeAgentCreation(interview.sessionId, sora)
    )

    await waitFor(() => expect(agentIds(view.nav)).toContain("agent-sora"))
    expect(view.nav.selectedAgentId).toBe(draftId)
    expect(window.location.pathname).toContain("draft%3A")
    expect(draftAgents(view.nav).map(({ id }) => id)).toEqual([draftId])

    await act(() => view.nav.selectAgent("agent-aster"))

    await waitFor(() => expect(draftAgents(view.nav)).toEqual([]))
    expect(createSession).toHaveBeenCalledTimes(1)
    expect(
      provider()
        .listAllSessionMetadata()
        .filter(({ agentId }) => agentId === "agent-sora")
    ).toHaveLength(0)
  })

  it("never steals selection from the Agent in the foreground", async () => {
    const clock = finishedDraftClock()
    const view = renderNavigation(creatorFixture(), clock)
    const provider = () => view.runtime.workspace as FixtureWorkspace
    const interview = await openInterview(view, provider)
    await act(() => view.nav.selectAgent("agent-aster"))
    await waitFor(() => expect(view.nav.selectedAgentId).toBe("agent-aster"))

    clock.passFinishedWindow()
    await act(async () =>
      provider().completeAgentCreation(interview.sessionId, sora)
    )

    await waitFor(() => expect(agentIds(view.nav)).toContain("agent-sora"))
    expect(view.nav.selectedAgentId).toBe("agent-aster")
    await waitFor(() => expect(draftAgents(view.nav)).toEqual([]))
  })

  it("keeps the operator in an interview while another Agent is hidden", async () => {
    const view = renderNavigation(creatorFixture(), fixtureClock)
    const interview = await openInterview(
      view,
      () => view.runtime.workspace as FixtureWorkspace
    )
    const interviewPath = `/${encodeURIComponent(draftAgentId(interview.sessionId))}/${interview.sessionId}`
    await expectWorkspaceAt(view, interviewPath, interview.sessionId)

    await act(() => view.nav.hideAgent("agent-mica"))

    const provider = view.runtime.workspace as FixtureWorkspace
    expect(
      (await provider.listAgents()).find(({ id }) => id === "agent-mica")
    ).toMatchObject({ visibility: "hidden" })
    await expectWorkspaceAt(view, interviewPath, interview.sessionId)
  })

  // Full mount: the Activity row reaches the rail's own selection only
  // through the workspace.
  it("opens a created Agent from its ready row in Activity", async () => {
    const view = renderWorkspace(creatorFixture(), fixtureClock)
    const provider = view.runtime.workspace as FixtureWorkspace
    fireEvent.click(await screen.findByRole("button", { name: "New Agent" }))
    await screen.findByRole("button", { name: /^New Agent, draft/ })
    const interview = interviewSession(provider)!
    // Elsewhere, so the creation itself does not move the selection.
    fireEvent.click(screen.getByRole("button", { name: /^Aster,/ }))

    await act(async () =>
      provider.completeAgentCreation(interview.sessionId, sora)
    )
    fireEvent.click(
      (await screen.findAllByRole("button", { name: /^Activity, / }))[0]!
    )
    fireEvent.click(
      await screen.findByRole("button", { name: /^Sora is ready/ })
    )

    expect(
      await screen.findByRole("button", { name: /^Sora, .*Selected Agent/ })
    ).toBeVisible()
  })

  it("waits for the catalog to list the created Agent before resolving the draft", async () => {
    const view = renderNavigation(
      () => useCreatedAgentRuntime({ hideFor: 1 }),
      fixtureClock
    )
    const interview = await openInterview(view, () => view.runtime.provider)

    await act(async () =>
      view.runtime.provider.completeAgentCreation(interview.sessionId, sora)
    )

    await waitFor(() => expect(agentIds(view.nav)).toContain("agent-sora"))
    expect(view.nav.creatorNotice).not.toBe(en.creator.createdPending)
  })

  it("keeps the draft and reports the created Agent as pending when the catalog never lists it", async () => {
    const view = renderNavigation(
      () => useCreatedAgentRuntime({ hideFor: Number.MAX_SAFE_INTEGER }),
      fixtureClock
    )
    const interview = await openInterview(view, () => view.runtime.provider)

    await act(async () =>
      view.runtime.provider.completeAgentCreation(interview.sessionId, sora)
    )

    await waitFor(() =>
      expect(view.nav.creatorNotice).toBe(en.creator.createdPending)
    )
    expect(view.nav.selectedAgentId).toBe(draftAgentId(interview.sessionId))
    expect(agentIds(view.nav)).not.toContain("agent-sora")
  })

  it("reports a failed catalog refresh and keeps the draft it cannot resolve", async () => {
    const view = renderNavigation(() => useCreatedAgentRuntime(), fixtureClock)
    const interview = await openInterview(view, () => view.runtime.provider)
    view.runtime.handle.failNextRefresh()

    await act(async () =>
      view.runtime.handle.emitActivity({
        id: "created-2",
        type: "agent-ready",
        agentId: "agent-sora",
        sessionId: interview.sessionId,
        occurredAt: FIXTURE_NOW.toISOString(),
      })
    )

    // The catalog could not be read, which is the catalog's own error.
    await waitFor(() =>
      expect(view.nav.agentError?.message).toBe("Agent catalog refresh failed")
    )
    expect(view.nav.actionError).toBeNull()
    expect(view.nav.selectedAgentId).toBe(draftAgentId(interview.sessionId))
  })

  it("opens the interview even when the catalog cannot be refreshed, and the catalog reports its own failure", async () => {
    const view = renderNavigation(() => useCreatedAgentRuntime(), fixtureClock)
    view.runtime.handle.failNextRefresh()

    const interview = await openInterview(view, () => view.runtime.provider)

    await waitFor(() =>
      expect(threadTexts(view.runtime)).toContain(en.creator.kickoff)
    )
    expect(view.nav.selectedAgentId).toBe(draftAgentId(interview.sessionId))
    await waitFor(() =>
      expect(view.nav.agentError?.message).toBe("Agent catalog refresh failed")
    )
    expect(view.nav.actionError).toBeNull()
  })

  it("explains an Agent that still needs operator setup without moving the operator", async () => {
    const view = renderNavigation(creatorFixture(), fixtureClock)
    const provider = () => view.runtime.workspace as FixtureWorkspace
    const interview = await openInterview(view, provider)

    await act(async () =>
      provider().failAgentSetup(interview.sessionId, "agent-sora", "Sora")
    )

    await waitFor(() =>
      expect(view.nav.creatorNotice).toBe(en.creator.createdHidden)
    )
    // The rail leaves hidden Agents out.
    expect(
      view.nav.displayAgents.find(({ id }) => id === "agent-sora")
    ).toMatchObject({ visibility: "hidden" })
    expect(view.nav.selectedAgentId).toBe(draftAgentId(interview.sessionId))
    expect(window.location.pathname).toContain("draft%3A")
  })

  it("ignores a created Agent reported from a Session the creator does not own", async () => {
    const view = renderNavigation(() => useCreatedAgentRuntime(), fixtureClock)
    await waitFor(() => expect(view.nav.selectedAgentId).toBe("agent-aster"))
    const before = view.runtime.handle.refreshCalls()

    await act(async () =>
      view.runtime.handle.emitActivity({
        id: "created-1",
        type: "agent-ready",
        agentId: "agent-sora",
        sessionId: "thread-aster-market",
        occurredAt: FIXTURE_NOW.toISOString(),
      })
    )

    expect(view.runtime.handle.refreshCalls()).toBe(before)
    expect(view.nav.creatorNotice).toBeUndefined()
    expect(view.nav.selectedAgentId).toBe("agent-aster")
  })

  // The provider's stamp is all a reload has: nothing in the browser
  // remembers that the interview made its Agent. The `/` row opens where this
  // browser has no stored place, as another device or a later visit does.
  it.each([
    { opens: "the workspace", path: () => "/", draftRow: false },
    {
      opens: "the interview's own link",
      path: (id: string) => `/draft%3A${id}/${id}`,
      draftRow: true,
    },
  ])(
    "after a reload, gives an idle interview that made its Agent no row, unless $opens names it",
    async ({ path, draftRow }) => {
      const view = renderNavigation(creatorFixture(), fixtureClock)
      const workspace = view.runtime.workspace as FixtureWorkspace
      const interview = await openInterview(view, () => workspace)
      await act(async () =>
        workspace.completeAgentCreation(interview.sessionId, sora)
      )
      await waitFor(() => expect(agentIds(view.nav)).toContain("agent-sora"))

      cleanup()
      window.localStorage.clear()
      window.history.replaceState({}, "", path(interview.sessionId))
      const idleNow = new Date(FIXTURE_NOW.getTime() + FINISHED_DRAFT_WINDOW_MS)
      const reloaded = renderNavigation(
        creatorFixture(workspace, interview.sessionId),
        { now: idleNow, readNow: () => idleNow }
      )

      await waitFor(() =>
        expect(agentIds(reloaded.nav)).toContain("agent-sora")
      )
      const draftId = draftAgentId(interview.sessionId)
      await waitFor(() =>
        expect(reloaded.nav.selectedAgentId).toBe(
          draftRow ? draftId : "agent-aster"
        )
      )
      expect(draftAgents(reloaded.nav).map(({ id }) => id)).toEqual(
        draftRow ? [draftId] : []
      )
      if (draftRow)
        await waitFor(() =>
          expect(reloaded.nav.visibleThreadId).toBe(interview.sessionId)
        )
    }
  )

  it("refreshes the Agent catalog only after provider-signaled Builder completion", async () => {
    const view = renderNavigation(useBuilderSignalRuntime, fixtureClock)
    await waitFor(() => expect(view.nav.selectedAgentId).toBe("agent-aster"))
    await act(() => view.nav.openAgentBuilder())
    await waitFor(() => expect(draftAgents(view.nav)).toHaveLength(1))
    expect(agentIds(view.nav)).not.toContain("agent-sora")

    await act(async () => view.runtime.provider.signal!.complete())

    await waitFor(() => expect(agentIds(view.nav)).toContain("agent-sora"))
  })

  it("surfaces provider errors from Agent catalog completion signals", async () => {
    const view = renderNavigation(useBuilderSignalRuntime, fixtureClock)
    await waitFor(() => expect(view.runtime.provider.signal).toBeDefined())

    act(() =>
      view.runtime.provider.signal!.fail(
        new Error("Agent catalog signal failed")
      )
    )

    await waitFor(() =>
      expect(workspaceError(view.nav)).toBe("Agent catalog signal failed")
    )
  })
})
