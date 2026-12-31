import { useEffect, useState } from "react"

import {
  AgentTile,
  type AgentTileProps,
  type AgentTileState,
} from "@/components/agent-icons/agent-tile"
import { feel } from "@/host"
import { isDraftAgentId } from "@/runtime-adapters/draft-agents"

type TileAgent = {
  id: string
  /** The token `resolveAgentIcons` chose; absent for an Agent not shown. */
  avatar?: string
  status?: string
  /** A muted Agent never hops: the hop is a motion alert. */
  muted?: true
}

type WatchedRun = { id: string; status?: string }

const isWorking = (status?: string) =>
  status === "running" || status === "active"

/**
 * Whether the run just watched came to its end: it was working and is idle
 * now. One that failed, waits, or gave way to another has not finished.
 */
export function useFinished(run: WatchedRun | undefined) {
  const [last, setLast] = useState({ ...run, finished: false })
  if (last.id !== run?.id || last.status !== run?.status)
    setLast({
      ...run,
      id: run?.id,
      status: run?.status,
      finished:
        last.id === run?.id && isWorking(last.status) && run?.status === "idle",
    })
  return last.finished
}

/**
 * The one way the workspace draws an Agent: a draft keeps its dashed tile, an
 * Agent without a resolved icon draws the hidden tile, running Agents blink,
 * and an Agent waiting on the person looks around and hops.
 */
export function WorkspaceAgentTile({
  agent,
  size,
  lookToward,
  greets,
  rests,
  watches,
  tells,
  className,
}: {
  agent: TileAgent
  size?: number
  lookToward?: AgentTileProps["lookToward"]
  /** Looks around and blinks once as it arrives, unless its state says more. */
  greets?: boolean
  /** Closes its eyes, unless its state says more. */
  rests?: boolean
  /** The run whose end it nods at. */
  watches?: WatchedRun
  /** Also taps the phone at that end: the one face a person is looking at. */
  tells?: boolean
  className?: string
}) {
  const finished = useFinished(watches)
  useEffect(() => {
    if (finished && tells && document.visibilityState === "visible")
      feel("done")
  }, [finished, tells])
  const shared = {
    size,
    state:
      tileState(agent.status, agent.muted) ??
      (finished
        ? "finished"
        : rests
          ? "resting"
          : greets
            ? "greeting"
            : undefined),
    lookToward,
    className: className ?? "shrink-0 text-muted-foreground",
  }
  if (isDraftAgentId(agent.id)) return <AgentTile variant="draft" {...shared} />
  if (!agent.avatar) return <AgentTile variant="hidden" {...shared} />
  return <AgentTile avatar={agent.avatar} {...shared} />
}

function tileState(status?: string, muted?: true): AgentTileState | undefined {
  if (status === "attention") return muted ? undefined : "attention"
  if (isWorking(status)) return "running"
  return undefined
}
