import type { SessionMetadata } from "@/runtime-adapters/contracts"
import { buildAgentSessionView } from "@/lib/workspace-view-model"
import type { WorkspaceSession } from "./workspace-shell"

export type AgentSessionNavigation = {
  agentId: string
  openSessions: readonly WorkspaceSession[]
  historySessions: readonly WorkspaceSession[]
  archivedSessions: readonly WorkspaceSession[]
  lastSelectedThreadId: string | null
}

export function buildWorkspaceNavigationCatalog({
  agentIds,
  sessions,
  manuallyOpened,
  dismissedTabs,
  lastSelected,
  titles,
  now,
  untitledLabel,
  visibleThreadId,
  unsentDraftIds,
}: {
  agentIds: readonly string[]
  sessions: readonly SessionMetadata[]
  manuallyOpened: Readonly<Record<string, readonly string[]>>
  dismissedTabs: Readonly<Record<string, readonly string[]>>
  lastSelected: ReadonlyMap<string, string | null>
  titles: ReadonlyMap<string, string>
  now: Date
  untitledLabel: string
  visibleThreadId: string | null
  /** Sessions a draft bound before any message was stored; none is a row. */
  unsentDraftIds?: ReadonlySet<string>
}) {
  return new Map<string, AgentSessionNavigation>(
    agentIds.map((agentId) => {
      const dismissed = new Set(dismissedTabs[agentId] ?? [])
      const manual = new Set(manuallyOpened[agentId] ?? [])
      if (visibleThreadId) {
        const visible = sessions.find(
          (session) =>
            session.sessionId === visibleThreadId && session.agentId === agentId
        )
        if (visible) {
          manual.add(visibleThreadId)
          dismissed.delete(visibleThreadId)
        }
      }
      const view = buildAgentSessionView({
        agentId,
        sessions,
        manuallyOpenedThreadIds: manual,
        titles,
        now,
        untitledLabel,
        visibleThreadId,
        unsentDraftIds,
      })
      // Closing a pinned tab drops the tab, not the row: a pinned Session is
      // never in History, so this row is what keeps it reachable.
      const openSessions = view.openSessions
        .filter(
          (session) =>
            session.pinned === true || !dismissed.has(session.sessionId)
        )
        .map((session) => ({ ...session, canClose: true }))
      const openIds = new Set(openSessions.map((session) => session.sessionId))
      return [
        agentId,
        {
          agentId,
          openSessions,
          historySessions: view.allSessions.filter(
            (session) => !openIds.has(session.sessionId)
          ),
          archivedSessions: view.archivedSessions,
          lastSelectedThreadId: lastSelected.get(agentId) ?? null,
        },
      ]
    })
  )
}
