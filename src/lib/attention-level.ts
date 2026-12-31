import { isRosterAgent } from "@/runtime-adapters/agent-identity"
import type {
  AgentSummary,
  SessionMetadata,
} from "@/runtime-adapters/contracts"
import { isSessionUnread } from "@/lib/workspace-view-model"

/** The state that colors a count, in the status dots' priority. */
export type AttentionTop = "waiting" | "failed" | "unread" | "running"

/**
 * What a set of Sessions holds for the operator: how many need them, and the
 * most urgent of their states. A running Session is never counted; it only
 * names an Agent that has nothing counted.
 */
export type AttentionLevel = {
  count: number
  waiting: number
  failed: number
  top: AttentionTop | null
}

/**
 * `running` defaults to whether a Session runs; an Agent passes its own
 * status, which also knows its native activity.
 */
export function attentionLevel(
  sessions: readonly Pick<SessionMetadata, "status" | "unread">[],
  running = sessions.some(({ status }) => status === "running")
): AttentionLevel {
  const counted = sessions.filter(isSessionUnread)
  const waiting = counted.filter(
    ({ status }) => status === "waiting-for-input"
  ).length
  const failed = counted.filter(({ status }) => status === "failed").length
  const top = waiting
    ? "waiting"
    : failed
      ? "failed"
      : counted.length
        ? "unread"
        : running
          ? "running"
          : null
  return { count: counted.length, waiting, failed, top }
}

const PRIORITY: readonly AttentionTop[] = ["waiting", "failed", "unread"]

/** Several Agents as one count. A run needs nobody, so it is left out. */
export function combineAttention(
  levels: readonly AttentionLevel[]
): AttentionLevel {
  const sum = (of: "count" | "waiting" | "failed") =>
    levels.reduce((total, level) => total + level[of], 0)
  return {
    count: sum("count"),
    waiting: sum("waiting"),
    failed: sum("failed"),
    top:
      PRIORITY.find((top) => levels.some((each) => each.top === top)) ?? null,
  }
}

type SetAgent = Pick<AgentSummary, "id" | "role" | "visibility" | "muted">

function sessionsOf<Session extends Pick<SessionMetadata, "agentId">>(
  agents: readonly SetAgent[],
  sessions: readonly Session[]
) {
  const ids = new Set(agents.map(({ id }) => id))
  return sessions.filter(({ agentId }) => ids.has(agentId))
}

/**
 * The inbox's Sessions: only one the rail can open is listed, so a hidden
 * Agent's are nowhere. A muted Agent's are listed, in their own group.
 */
export const railSessions = <Session extends Pick<SessionMetadata, "agentId">>(
  agents: readonly SetAgent[],
  sessions: readonly Session[]
) => sessionsOf(agents.filter(isRosterAgent), sessions)

/** The bell's Sessions: the inbox's, less a muted Agent's. */
export const bellSessions = <Session extends Pick<SessionMetadata, "agentId">>(
  agents: readonly SetAgent[],
  sessions: readonly Session[]
) =>
  sessionsOf(
    agents.filter((agent) => isRosterAgent(agent) && !agent.muted),
    sessions
  )

/** "4 unread, 1 waiting for you, 1 failed": a level as a name reads it. */
export function attentionLabels(
  level: AttentionLevel,
  copy: { unreadCount: string; waitingCount: string; failedCount: string }
) {
  const parts: [string, number][] = [
    [copy.unreadCount, level.count],
    [copy.waitingCount, level.waiting],
    [copy.failedCount, level.failed],
  ]
  // The total is always stated; its breakdown only when there is one.
  return parts
    .filter(([, value], index) => index === 0 || value > 0)
    .map(([template, value]) => template.replace("{count}", String(value)))
}

/** The number a badge can fit; the accessible name keeps the real one. */
export const badgeCount = (count: number) => (count > 9 ? "9+" : String(count))
