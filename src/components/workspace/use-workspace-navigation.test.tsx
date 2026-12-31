import { act, cleanup, renderHook, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import type { AssistantRuntime } from "@assistant-ui/react"

import { en } from "@/lib/i18n/dictionaries/en"
import type {
  AgentSummary,
  SessionMetadata,
  WorkspaceAdapter,
} from "@/runtime-adapters/contracts"
import { useWorkspaceNavigation } from "./use-workspace-navigation"

vi.mock("react-router", () => import("../test-utils/window-router"))

beforeEach(() => {
  window.history.replaceState({}, "", "/")
  window.localStorage.clear()
})
afterEach(cleanup)

const NOW = new Date("2026-09-08T10:00:00.000Z")
const agent: AgentSummary = { kind: "ready", id: "agent-a", name: "Aster" }
const recent: SessionMetadata = {
  sessionId: "s-recent",
  agentId: "agent-a",
  updatedAt: "2026-09-08T09:30:00.000Z",
  status: "idle",
}
const old: SessionMetadata = {
  sessionId: "s-old",
  agentId: "agent-a",
  updatedAt: "2026-09-01T09:00:00.000Z",
  status: "idle",
}

type FakeItem = {
  id: string
  remoteId?: string
  title?: string
  status: "new" | "regular" | "archived"
}

/**
 * The smallest thread list the hook can drive: mutations stay pending until the
 * test releases them, so what the hook does *before* a mutation settles is
 * observable.
 */
function createFakeThreadList(
  threadIds: readonly string[],
  /** Drafts that kept their local id once bound to a Session. */
  boundDrafts: readonly FakeItem[] = []
) {
  const log: string[] = []
  const pending = new Map<string, () => void>()
  const listeners = new Set<() => void>()
  const items = new Map<string, FakeItem>([
    ...threadIds.map((id): [string, FakeItem] => [
      id,
      { id, remoteId: id, title: id, status: "regular" },
    ]),
    ...boundDrafts.map((item): [string, FakeItem] => [item.id, item]),
  ])
  /** How many messages the thread on screen shows. */
  let shownMessages = 0
  const threadListeners = new Set<() => void>()
  let mainThreadId = "draft-0"
  let drafts = 0
  items.set(mainThreadId, { id: mainThreadId, status: "new" })

  const snapshot = () => ({
    mainThreadId,
    newThreadId: undefined,
    threadIds: [...items.values()]
      .filter((item) => item.status === "regular")
      .map((item) => item.id),
    archivedThreadIds: [...items.values()]
      .filter((item) => item.status === "archived")
      .map((item) => item.id),
    isLoading: false,
    isLoadingMore: false,
    hasMore: false,
    threadItems: Object.fromEntries(items),
  })
  let state = snapshot()
  const notify = () => {
    state = snapshot()
    for (const listener of listeners) listener()
  }
  const gate = (action: string, apply: () => void) => {
    log.push(action)
    return new Promise<void>((resolve) => {
      pending.set(action, () => {
        apply()
        notify()
        resolve()
      })
    })
  }

  const threads = {
    getState: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    switchToThread: async (sessionId: string) => {
      log.push(`switch:${sessionId}`)
      mainThreadId =
        [...items.values()].find(({ remoteId }) => remoteId === sessionId)
          ?.id ?? sessionId
      notify()
    },
    switchToNewThread: async () => {
      drafts += 1
      mainThreadId = `draft-${drafts}`
      items.set(mainThreadId, { id: mainThreadId, status: "new" })
      log.push("switch:new")
      notify()
    },
    reload: async () => {
      log.push("reload")
      notify()
    },
    getItemById: (sessionId: string) => ({
      rename: (title: string) =>
        gate(`rename:${sessionId}`, () => {
          const item = items.get(sessionId)
          if (item) item.title = title
        }),
      archive: () =>
        gate(`archive:${sessionId}`, () => {
          const item = items.get(sessionId)
          if (item) item.status = "archived"
        }),
      unarchive: () =>
        gate(`unarchive:${sessionId}`, () => {
          const item = items.get(sessionId)
          if (item) item.status = "regular"
        }),
      // Provider metadata can still list a deleted Session for a moment.
      delete: () => gate(`delete:${sessionId}`, () => {}),
    }),
  }

  return {
    log,
    release: (action: string) => {
      const resolve = pending.get(action)
      pending.delete(action)
      resolve?.()
    },
    showMessages: (count: number) => {
      shownMessages = count
      for (const listener of threadListeners) listener()
    },
    runtime: {
      threads,
      thread: {
        getState: () => ({
          isLoading: false,
          messages: Array.from({ length: shownMessages }, (_, at) => ({
            id: `m-${at}`,
          })),
        }),
        subscribe: (listener: () => void) => {
          threadListeners.add(listener)
          return () => threadListeners.delete(listener)
        },
      },
    } as unknown as AssistantRuntime,
  }
}

function createWorkspace(
  sessions: readonly SessionMetadata[],
  overrides: Partial<WorkspaceAdapter> = {}
): WorkspaceAdapter {
  return {
    listAgents: async () => [agent],
    refreshAgents: async () => [agent],
    getSessionMetadata: async (sessionIds) =>
      sessions.filter(({ sessionId }) => sessionIds.includes(sessionId)),
    createSession: async () => ({ sessionId: "unused" }),
    sessionActionCapabilities: async () => ({
      rename: true,
      archive: true,
      delete: true,
      pin: true,
      unread: true,
    }),
    ...overrides,
  }
}

async function mountNavigation(
  threadIds: readonly string[],
  sessions: readonly SessionMetadata[],
  overrides?: Partial<WorkspaceAdapter>
) {
  const threadList = createFakeThreadList(threadIds)
  const workspace = createWorkspace(sessions, overrides)
  window.history.replaceState({}, "", "/agent-a/s-recent")
  const { result } = renderHook(() =>
    useWorkspaceNavigation({
      bundle: { assistantRuntime: threadList.runtime, workspace },
      locale: "en",
      dictionary: en,
      now: NOW,
      readNow: () => NOW,
    })
  )
  await waitFor(() => expect(result.current.visibleThreadId).toBe("s-recent"))
  return { ...threadList, result, workspace }
}

it("lists no row for the Session a draft on screen is bound to until one of its messages is stored", async () => {
  const drafted: SessionMetadata = {
    sessionId: "s-drafted",
    agentId: "agent-a",
    updatedAt: "2026-09-08T09:50:00.000Z",
    status: "idle",
  }
  const threadList = createFakeThreadList(
    ["s-recent"],
    [{ id: "draft-local", remoteId: "s-drafted", status: "regular" }]
  )
  window.history.replaceState({}, "", "/agent-a/s-drafted")
  const { result } = renderHook(() =>
    useWorkspaceNavigation({
      bundle: {
        assistantRuntime: threadList.runtime,
        workspace: createWorkspace([recent, drafted]),
      },
      locale: "en",
      dictionary: en,
      now: NOW,
      readNow: () => NOW,
    })
  )
  const rows = () => {
    const catalog = result.current.navigationCatalog.get("agent-a")
    return {
      tabs: result.current.sessionView.openSessions.map((s) => s.sessionId),
      history: result.current.sessionView.allSessions.map((s) => s.sessionId),
      open: catalog?.openSessions.map((s) => s.sessionId),
      catalogHistory: catalog?.historySessions.map((s) => s.sessionId),
    }
  }

  // Still the conversation on screen, but no list names it.
  await waitFor(() => expect(result.current.visibleThreadId).toBe("s-drafted"))
  expect(rows()).toEqual({
    tabs: ["s-recent"],
    history: ["s-recent"],
    open: ["s-recent"],
    catalogHistory: [],
  })

  act(() => threadList.showMessages(1))

  expect(rows().tabs).toContain("s-drafted")
  expect(rows().history).toContain("s-drafted")
  expect(rows().open).toContain("s-drafted")
})

it("leaves an archived Session behind before the provider confirms", async () => {
  const { result, log, release } = await mountNavigation(
    ["s-recent", "s-old"],
    [recent, old]
  )
  await act(async () => {
    await result.current.openSession("s-old")
  })
  expect(result.current.visibleThreadId).toBe("s-old")

  let settled = false
  await act(async () => {
    void result.current.archiveSession("s-old").then(() => {
      settled = true
    })
  })

  // Selection reached the neighbour while the archive was still in flight.
  expect(settled).toBe(false)
  expect(log.indexOf("switch:s-recent")).toBeLessThan(
    log.indexOf("archive:s-old")
  )
  expect(result.current.visibleThreadId).toBe("s-recent")
  expect(window.location.pathname).toBe("/agent-a/s-recent")

  await act(async () => {
    release("archive:s-old")
  })
  await waitFor(() => expect(settled).toBe(true))
  await waitFor(() =>
    expect(
      result.current.sessionView.openSessions.map(({ sessionId }) => sessionId)
    ).toEqual(["s-recent"])
  )

  expect(result.current.tabUndo.pending).toMatchObject({
    kind: "archived",
    sessionId: "s-old",
  })
  act(() => void result.current.undoLastAction())
  expect(log).toContain("unarchive:s-old")
})

it("opens a new Session when an archived Session has no neighbour", async () => {
  const { result, log, release } = await mountNavigation(["s-recent"], [recent])

  let settled = false
  await act(async () => {
    void result.current.archiveSession("s-recent").then(() => {
      settled = true
    })
  })

  expect(settled).toBe(false)
  expect(log.indexOf("switch:new")).toBeLessThan(
    log.indexOf("archive:s-recent")
  )
  expect(result.current.visibleThreadId).toBeNull()
  expect(window.location.pathname).toBe("/agent-a")

  await act(async () => {
    release("archive:s-recent")
  })
  await waitFor(() => expect(settled).toBe(true))
  expect(result.current.sessionView.openSessions).toEqual([])
})

it("keeps no tab for a deleted Session provider metadata still lists", async () => {
  const { result, log, release } = await mountNavigation(
    ["s-recent", "s-old"],
    [recent, old]
  )
  await act(async () => {
    await result.current.openSession("s-old")
  })
  expect(
    result.current.sessionView.openSessions.map(({ sessionId }) => sessionId)
  ).toEqual(["s-recent", "s-old"])

  let settled = false
  await act(async () => {
    void result.current.deleteSession("s-old").then(() => {
      settled = true
    })
  })
  expect(settled).toBe(false)
  expect(log.indexOf("switch:s-recent")).toBeLessThan(
    log.indexOf("delete:s-old")
  )

  await act(async () => {
    release("delete:s-old")
  })
  await waitFor(() => expect(settled).toBe(true))
  await waitFor(() =>
    expect(
      result.current.sessionView.openSessions.map(({ sessionId }) => sessionId)
    ).toEqual(["s-recent"])
  )
})

it("returns a closed pinned tab once its Session is active again", async () => {
  const pinned: SessionMetadata = {
    sessionId: "s-pinned",
    agentId: "agent-a",
    updatedAt: "2026-09-01T09:00:00.000Z",
    status: "idle",
    pinned: true,
  }
  let publishSessions: (metadata: SessionMetadata[]) => void = () => {}
  const { result } = await mountNavigation(
    ["s-recent", "s-pinned"],
    [recent, pinned],
    {
      subscribeSessionMetadata: (_sessionIds, listener) => {
        publishSessions = listener
        return () => {}
      },
    }
  )
  const openTabs = () =>
    result.current.shellOpenSessions.map(({ sessionId }) => sessionId)
  // The pin keeps a week-old Session open, and leading.
  await waitFor(() => expect(openTabs()).toEqual(["s-pinned", "s-recent"]))

  await act(async () => {
    await result.current.closeSession("s-pinned")
  })
  expect(openTabs()).toEqual(["s-recent"])

  await act(() => {
    publishSessions([
      recent,
      { ...pinned, updatedAt: "2026-09-08T09:45:00.000Z" },
    ])
  })
  await waitFor(() => expect(openTabs()).toEqual(["s-pinned", "s-recent"]))
})

it("reports the Session actions the runtime declares, and none otherwise", async () => {
  const declared = await mountNavigation(["s-recent"], [recent])
  await waitFor(() =>
    expect(declared.result.current.sessionActions).toEqual({
      rename: true,
      archive: true,
      delete: true,
      pin: true,
      unread: true,
    })
  )

  const silent = await mountNavigation(["s-recent"], [recent], {
    sessionActionCapabilities: undefined,
  })
  expect(silent.result.current.sessionActions).toEqual({
    rename: false,
    archive: false,
    delete: false,
    pin: false,
    unread: false,
  })
})

it("renames through the thread list, pins through the provider, and routes read-state changes to the right method", async () => {
  const setSessionPinned = vi.fn(async () => {})
  const markSessionRead = vi.fn(async () => {})
  const markSessionUnread = vi.fn(async () => {})
  const { result, log, release } = await mountNavigation(
    ["s-recent"],
    [recent],
    { setSessionPinned, markSessionRead, markSessionUnread }
  )

  await act(async () => {
    const renamed = result.current.renameSession("s-recent", "Weekly brief")
    release("rename:s-recent")
    await renamed
  })
  expect(log).toContain("rename:s-recent")

  await act(async () => {
    await result.current.setSessionPinned("s-recent", true)
  })
  expect(setSessionPinned).toHaveBeenCalledWith("s-recent", true)

  // unread=true → markSessionUnread only; markSessionRead must not be called
  await act(async () => {
    await result.current.setSessionUnread("s-recent", true)
  })
  expect(markSessionUnread).toHaveBeenCalledExactlyOnceWith("s-recent")
  expect(markSessionRead).not.toHaveBeenCalled()

  // unread=false → markSessionRead only; markSessionUnread must not be called again
  await act(async () => {
    await result.current.setSessionUnread("s-recent", false)
  })
  expect(markSessionRead).toHaveBeenCalledExactlyOnceWith("s-recent")
  expect(markSessionUnread).toHaveBeenCalledTimes(1)
})

it("scopes History's catalog to the selected Agent and reloads once per Agent", async () => {
  const willow: AgentSummary = { kind: "ready", id: "agent-b", name: "Willow" }
  const scopeSessionCatalog = vi.fn()
  const { result, log } = await mountNavigation(["s-recent"], [recent], {
    listAgents: async () => [agent, willow],
    refreshAgents: async () => [agent, willow],
    scopeSessionCatalog,
  })
  const reloads = () => log.filter((entry) => entry === "reload").length
  expect(scopeSessionCatalog.mock.calls).toEqual([["agent-a"]])
  expect(reloads()).toBe(1)

  await act(async () => {
    await result.current.selectAgent("agent-b")
  })
  await act(async () => {
    await result.current.selectAgent("agent-b")
  })

  expect(scopeSessionCatalog.mock.calls).toEqual([["agent-a"], ["agent-b"]])
  expect(reloads()).toBe(2)
})

it("scopes a deep link's own Agent first, never the default one", async () => {
  const willow: AgentSummary = { kind: "ready", id: "agent-b", name: "Willow" }
  const willowSession: SessionMetadata = {
    ...recent,
    sessionId: "s-willow",
    agentId: "agent-b",
  }
  window.history.replaceState({}, "", "/agent-b/s-willow")
  const scopeSessionCatalog = vi.fn()
  const threadList = createFakeThreadList(["s-recent", "s-willow"])
  const workspace = createWorkspace([recent, willowSession], {
    listAgents: async () => [agent, willow],
    refreshAgents: async () => [agent, willow],
    scopeSessionCatalog,
  })
  const { result } = renderHook(() =>
    useWorkspaceNavigation({
      bundle: { assistantRuntime: threadList.runtime, workspace },
      locale: "en",
      dictionary: en,
      now: NOW,
      readNow: () => NOW,
    })
  )
  await waitFor(() => expect(result.current.visibleThreadId).toBe("s-willow"))
  expect(scopeSessionCatalog.mock.calls).toEqual([["agent-b"]])
  expect(threadList.log.filter((entry) => entry === "reload")).toHaveLength(1)
})

it("names no creator and raises no workspace error when two are configured", async () => {
  const creator = (id: string): AgentSummary => ({
    kind: "ready",
    id,
    name: id,
    role: "creator",
    visibility: "hidden",
  })
  const agents = [agent, creator("builder-a"), creator("builder-b")]
  const { result } = await mountNavigation(["s-recent"], [recent], {
    listAgents: async () => agents,
    refreshAgents: async () => agents,
  })

  expect(result.current.agentError).toBeNull()
  expect(result.current.agentCreator).toBeUndefined()
})

it("reports a failed selection repair as the workspace's, never as an action", async () => {
  const { result, runtime } = await mountNavigation(["s-recent"], [recent])
  runtime.threads.switchToThread = vi
    .fn(runtime.threads.switchToThread)
    .mockRejectedValueOnce(new Error("Thread switch failed"))

  // Assistant UI leaves the Session on its own; the repair selects it again.
  await act(async () => {
    await runtime.threads.switchToNewThread()
  })

  await waitFor(() =>
    expect(result.current.threadListError?.message).toBe("Thread switch failed")
  )
  expect(result.current.actionError).toBeNull()
})
