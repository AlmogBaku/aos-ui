/**
 * The order Agents are listed in: by the provider-owned `position`, lower
 * first, then in catalog order. Agents without a position follow every
 * positioned Agent, in catalog order. The roster and the Agents settings list
 * both read it.
 */
export function orderAgents<T extends { position?: number }>(
  agents: readonly T[]
): T[] {
  return agents
    .map((agent, index) => ({ agent, index }))
    .sort(
      (a, b) =>
        (a.agent.position ?? Infinity) - (b.agent.position ?? Infinity) ||
        a.index - b.index
    )
    .map(({ agent }) => agent)
}

type ListedAgent = { id: string; position?: number; hidden: boolean }

/**
 * The Agents settings list's order, as ids. Opening the list (`previous`
 * null) takes `orderAgents` with hidden Agents after visible ones. While it
 * stays open the order it showed holds, so a visibility change does not move
 * a row: Agents it already lists keep their places, a newly listed one joins
 * the end in `orderAgents` order, and one the catalog no longer lists leaves.
 */
export function listOrder(
  agents: readonly ListedAgent[],
  previous: readonly string[] | null
): string[] {
  const ordered = orderAgents(agents)
  if (previous === null)
    return [
      ...ordered.filter((agent) => !agent.hidden),
      ...ordered.filter((agent) => agent.hidden),
    ].map(({ id }) => id)
  const listed = new Set(agents.map(({ id }) => id))
  const kept = previous.filter((id) => listed.has(id))
  const known = new Set(kept)
  return [
    ...kept,
    ...ordered.filter(({ id }) => !known.has(id)).map(({ id }) => id),
  ]
}

/** `order` with the id at `from` moved to `to`. */
export function moveInOrder(
  order: readonly string[],
  from: number,
  to: number
): string[] {
  const next = [...order]
  const [moved] = next.splice(from, 1)
  if (moved !== undefined) next.splice(to, 0, moved)
  return next
}

/**
 * The position writes that store `order`: each Agent's index in it, written
 * only where the provider holds a different position.
 */
export function positionWrites(
  order: readonly string[],
  positionOf: (id: string) => number | undefined
): { agentId: string; position: number }[] {
  return order.flatMap((agentId, position) =>
    positionOf(agentId) === position ? [] : [{ agentId, position }]
  )
}
