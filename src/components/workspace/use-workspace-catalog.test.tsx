import { act, renderHook, waitFor } from "@testing-library/react"
import { expect, it, vi } from "vitest"
import type {
  AgentSummary,
  WorkspaceAdapter,
} from "@/runtime-adapters/contracts"
import { useWorkspaceCatalog } from "./use-workspace-catalog"

it("coalesces discovery signals behind the initial catalog read", async () => {
  let initial!: (agents: AgentSummary[]) => void
  let notify!: () => void
  const discovered: AgentSummary = { kind: "ready", id: "new", name: "New" }
  const workspace: WorkspaceAdapter = {
    listAgents: () =>
      new Promise((resolve) => {
        initial = resolve
      }),
    refreshAgents: vi.fn(async () => [discovered]),
    getSessionMetadata: async () => [],
    createSession: async () => ({ sessionId: "unused" }),
    subscribeAgentCatalog: (listener) => {
      notify = listener
      return () => {}
    },
  }
  const { result } = renderHook(() => useWorkspaceCatalog(workspace, 0))
  await act(async () => {
    notify()
    notify()
    notify()
  })
  expect(workspace.refreshAgents).not.toHaveBeenCalled()
  await act(async () => initial([]))
  await waitFor(() => expect(result.current.agents).toEqual([discovered]))
  expect(workspace.refreshAgents).toHaveBeenCalledTimes(1)
  expect(result.current.agents).toEqual([discovered])
  expect(result.current.agentsLoading).toBe(false)
})

it("unsubscribes and ignores delayed reads after unmount", async () => {
  let resolveRead!: (agents: AgentSummary[]) => void
  const unsubscribe = vi.fn()
  const workspace: WorkspaceAdapter = {
    listAgents: () =>
      new Promise((resolve) => {
        resolveRead = resolve
      }),
    refreshAgents: vi.fn(async () => []),
    getSessionMetadata: async () => [],
    createSession: async () => ({ sessionId: "unused" }),
    subscribeAgentCatalog: () => unsubscribe,
  }
  const { result, unmount } = renderHook(() =>
    useWorkspaceCatalog(workspace, 0)
  )
  unmount()
  await act(async () =>
    resolveRead([{ kind: "ready", id: "late", name: "Late" }])
  )
  expect(unsubscribe).toHaveBeenCalledTimes(1)
  expect(result.current.agents).toEqual([])
})

it.each([undefined, "idle", "active"] as const)(
  "keeps the catalog but invalidates native activity %s when refresh fails",
  async (activity) => {
    let notify!: () => void
    const agent: AgentSummary = {
      kind: "ready",
      id: "native",
      name: "Native",
      ...(activity ? { activity } : {}),
    }
    const workspace: WorkspaceAdapter = {
      listAgents: async () => [agent],
      refreshAgents: async () => {
        throw new Error("Native unavailable")
      },
      getSessionMetadata: async () => [],
      createSession: async () => ({ sessionId: "unused" }),
      subscribeAgentCatalog: (listener) => {
        notify = listener
        return () => {}
      },
    }
    const { result } = renderHook(() => useWorkspaceCatalog(workspace, 0))
    await waitFor(() => expect(result.current.agents).toEqual([agent]))
    await act(async () => notify())
    await waitFor(() =>
      expect(result.current.agentError?.message).toBe("Native unavailable")
    )
    expect(result.current.agents).toEqual([
      activity ? { ...agent, activity: "unknown" } : agent,
    ])
  }
)

it("keeps the roster it has when an invalidation re-reads the same one", async () => {
  let notify!: () => void
  const read = () => [{ kind: "ready", id: "aster", name: "Aster" } as const]
  const workspace: WorkspaceAdapter = {
    listAgents: async () => read(),
    refreshAgents: vi.fn(async () => read()),
    getSessionMetadata: async () => [],
    createSession: async () => ({ sessionId: "unused" }),
    subscribeAgentCatalog: (listener) => {
      notify = listener
      return () => {}
    },
  }
  const { result } = renderHook(() => useWorkspaceCatalog(workspace, 0))
  await waitFor(() => expect(result.current.agentsLoading).toBe(false))
  const roster = result.current.agents
  await act(async () => notify())
  expect(workspace.refreshAgents).toHaveBeenCalledTimes(1)
  expect(result.current.agents).toBe(roster)
})

it("reads a management catalog once per load for the roster, its avatars, and its mutes, and reloads through it", async () => {
  const entry = (
    id: string,
    avatarEditable: boolean,
    muteEditable = false
  ) => ({
    summary: { kind: "ready" as const, id, name: id },
    visibility: "visible" as const,
    selectable: true,
    editable: true,
    avatarEditable,
    muteEditable,
    positionEditable: false,
    displayNameEditable: false,
    descriptionEditable: false,
    archiveEditable: false,
  })
  let entries = [entry("agent-a", true), entry("agent-b", false, true)]
  const workspace: WorkspaceAdapter = {
    listAgents: vi.fn(async () => []),
    refreshAgents: vi.fn(async () => []),
    listAgentCatalog: vi.fn(async () => entries),
    getSessionMetadata: async () => [],
    createSession: async () => ({ sessionId: "unused" }),
  }
  const { result } = renderHook(() => useWorkspaceCatalog(workspace, 0))
  await waitFor(() => expect(result.current.agentsLoading).toBe(false))
  expect(result.current.agents.map(({ id }) => id)).toEqual([
    "agent-a",
    "agent-b",
  ])
  expect(result.current.avatarEditableIds).toEqual(["agent-a"])
  expect(result.current.muteEditableIds).toEqual(["agent-b"])
  expect(workspace.listAgentCatalog).toHaveBeenCalledTimes(1)

  entries = [entry("agent-a", true), entry("agent-b", true)]
  await act(async () => result.current.reloadCatalog())
  await waitFor(() =>
    expect(result.current.avatarEditableIds).toEqual(["agent-a", "agent-b"])
  )
  expect(workspace.listAgentCatalog).toHaveBeenCalledTimes(2)
  expect(workspace.listAgents).not.toHaveBeenCalled()
  expect(workspace.refreshAgents).not.toHaveBeenCalled()
})

it("lists the roster by position, then catalog order, however it is read", async () => {
  const agent = (id: string, position?: number): AgentSummary => ({
    kind: "ready",
    id,
    name: id,
    ...(position === undefined ? {} : { position }),
  })
  const workspace: WorkspaceAdapter = {
    listAgents: vi.fn(async () => []),
    refreshAgents: vi.fn(async () => []),
    listAgentCatalog: async () =>
      [agent("unplaced"), agent("second", 1), agent("first", 0)].map(
        (summary) => ({
          summary,
          visibility: "visible" as const,
          selectable: true,
          editable: true,
          avatarEditable: false,
          muteEditable: false,
          positionEditable: false,
          displayNameEditable: false,
          descriptionEditable: false,
          archiveEditable: false,
        })
      ),
    getSessionMetadata: async () => [],
    createSession: async () => ({ sessionId: "unused" }),
  }
  const { result } = renderHook(() => useWorkspaceCatalog(workspace, 0))
  await waitFor(() =>
    expect(result.current.agents.map(({ id }) => id)).toEqual([
      "first",
      "second",
      "unplaced",
    ])
  )
  act(() => result.current.setAgents([agent("b", 3), agent("a", 2)]))
  expect(result.current.agents.map(({ id }) => id)).toEqual(["a", "b"])
})

it("reads an archived Agent into the roster as hidden, whatever its visibility", async () => {
  const entry = (id: string, archived?: true) => ({
    summary: { kind: "ready" as const, id, name: id },
    visibility: "visible" as const,
    selectable: true,
    editable: true,
    avatarEditable: false,
    muteEditable: false,
    positionEditable: false,
    displayNameEditable: false,
    descriptionEditable: false,
    archiveEditable: true,
    ...(archived ? { archived } : {}),
  })
  const workspace: WorkspaceAdapter = {
    listAgents: vi.fn(async () => []),
    refreshAgents: vi.fn(async () => []),
    listAgentCatalog: async () => [
      entry("kept"),
      entry("unarchived"),
      entry("archived", true),
    ],
    getSessionMetadata: async () => [],
    createSession: async () => ({ sessionId: "unused" }),
  }
  const { result } = renderHook(() => useWorkspaceCatalog(workspace, 0))
  await waitFor(() => expect(result.current.agentsLoading).toBe(false))
  expect(
    result.current.agents.map(({ id, visibility }) => [id, visibility])
  ).toEqual([
    ["kept", "visible"],
    ["unarchived", "visible"],
    ["archived", "hidden"],
  ])
})
