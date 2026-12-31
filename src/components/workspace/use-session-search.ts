import { useEffect, useEffectEvent, useState } from "react"

import type { SessionSearchResult } from "@/runtime-adapters/contracts"

import type { WorkspaceSession } from "./workspace-shell"

/** The provider's Session search; without an Agent it covers them all. */
export type SessionSearch = (
  query: string,
  agentId?: string
) => Promise<readonly SessionSearchResult[]>

/** How long typing pauses before the provider is searched. */
export const SESSION_SEARCH_DEBOUNCE_MS = 300

type ProviderMatches = {
  agentId: string | undefined
  query: string
  results: readonly SessionSearchResult[]
}

/**
 * Searches the provider once typing pauses. Matches belong to the query and
 * Agent they answered, so an answer for an older query never stands for the
 * current one, and the search is pending until the current one is answered.
 */
export function useProviderSessionSearch(
  onSearch: SessionSearch | undefined,
  query: string,
  agentId?: string
) {
  const search = useEffectEvent((query: string, agentId?: string) =>
    onSearch ? onSearch(query, agentId) : Promise.resolve([])
  )
  const enabled = Boolean(onSearch)
  const [matches, setMatches] = useState<ProviderMatches | null>(null)

  useEffect(() => {
    if (!enabled || !query) return
    let current = true
    const settle = (results: readonly SessionSearchResult[]) => {
      if (current) setMatches({ agentId, query, results })
    }
    const timer = setTimeout(() => {
      search(query, agentId).then(
        settle,
        // A failed search leaves the loaded titles to answer alone.
        () => settle([])
      )
    }, SESSION_SEARCH_DEBOUNCE_MS)
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [agentId, enabled, query])

  const answered =
    matches && matches.agentId === agentId && matches.query === query
      ? matches.results
      : null
  return {
    matches: answered,
    searching: enabled && Boolean(query) && !answered,
  }
}

/** A match the thread list has not loaded, as a row of its own. */
export function matchedSession({
  sessionId,
  title,
  updatedAt,
}: SessionSearchResult): WorkspaceSession {
  return { sessionId, title, updatedAt, status: "idle" }
}
