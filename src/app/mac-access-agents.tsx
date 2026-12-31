import { ChevronsUpDown } from "lucide-react"
import { useEffect, useId, useState } from "react"

import { Button } from "@/components/ui/button"
import {
  announceAgentChat,
  type AppMacAccess,
  type ShellMacAgent,
} from "@/host"
import type { Locale } from "@/lib/i18n/config"
import type { Dictionary } from "@/lib/i18n/dictionary"
import { relativeTime } from "@/lib/relative-time"
import { isRosterAgent } from "@/runtime-adapters/agent-identity"
import type { WorkspaceAdapter } from "@/runtime-adapters/contracts"

type Copy = Dictionary["nativeApp"]["macAccess"]["agents"]
type Choice = { id: string; name: string }

// The two messages are for the agent to act on, so they are in English
// whatever language the person reads.
const SETUP_MESSAGE = `Connect to my Mac over MCP, or fix the connection if you have it.

- Server: \`{name}\`, \`{url}\`
- Code: \`{code}\`

POST the code to \`{connect}\` to get your key. Keep it secret, and send it as \`Authorization: Bearer <key>\`. Use a 120-second tool timeout.`

// Without the last line an agent can wait for a card no chat here shows.
const REMOVAL_MESSAGE = `I disconnected you from my Mac. Remove the MCP server \`{name}\` and its key.

Edit your config directly: this chat can't show confirmation cards.`

const messageOf = (template: string, facts: Record<string, string | null>) =>
  template.replace(/\{(\w+)\}/g, (whole, name: string) => facts[name] ?? whole)

function stateOf(agent: ShellMacAgent, copy: Copy, locale: Locale) {
  if (agent.state === "connecting" || agent.state === "disconnected")
    return copy[agent.state]
  const text =
    agent.state === "using"
      ? copy.using
      : agent.usedAt === null
        ? copy.unused
        : copy.used
  const used = new Date((agent.usedAt ?? 0) * 1000).toISOString()
  return text
    .replace("{time}", () => relativeTime(used, new Date(), locale, "long"))
    .replace("{machine}", () => `\u2068${agent.machine ?? ""}\u2069`)
}

/** Whether its row already offers what connecting it again would. */
const unfinished = ({ state }: ShellMacAgent) =>
  state === "connecting" || state === "disconnected"

/** The agents the workspace shows; undefined until they are read. */
function useAgents(workspace: WorkspaceAdapter | undefined) {
  const [agents, setAgents] = useState<Choice[]>()
  useEffect(() => {
    if (!workspace) return
    let active = true
    const read = () =>
      void workspace.listAgents().then(
        (all) => {
          if (active) setAgents(all.filter(isRosterAgent))
        },
        () => undefined
      )
    read()
    const stop = workspace.subscribeAgentCatalog?.(read)
    return () => {
      active = false
      stop?.()
    }
  }, [workspace])
  return agents
}

/**
 * The agents that connected to this Mac, each with where from, when it last
 * used it and Disconnect, and a row that connects another or repairs one of
 * these. An agent that has its key and never came back with it has Fix too.
 * Connect and Fix open the same chat in the workspace window, in which the
 * agent sets this Mac up among its MCP servers or repairs what is there;
 * Disconnect cancels its key, then opens one in which it removes this Mac.
 */
export function MacAgents({
  agents,
  server,
  access,
  workspace,
  busy,
  onInvited,
  disconnect,
  locale,
  dictionary,
  rowClassName,
}: {
  agents: ShellMacAgent[]
  /** This Mac as agents know it; `url` is null while none can reach it. */
  server: { name: string; url: string | null }
  access: AppMacAccess
  workspace: WorkspaceAdapter | undefined
  busy: boolean
  onInvited: () => Promise<void>
  disconnect: (id: string, chat: boolean) => Promise<boolean>
  locale: Locale
  dictionary: Dictionary
  rowClassName: string
}) {
  const { agents: copy, noTailscale } = dictionary.nativeApp.macAccess
  const known = useAgents(workspace)
  // A connected agent stays: only it can tell that its setup needs repair.
  const choices = (known ?? []).filter(({ id }) =>
    agents.every((a) => a.id !== id || !unfinished(a))
  )
  const [chosen, setChosen] = useState("")
  const [inviting, setInviting] = useState(false)
  const [failed, setFailed] = useState(false)
  /** The agent whose Disconnect waits for a yes. */
  const [leaving, setLeaving] = useState<string>()
  /** The agent whose Disconnect was just called off. */
  const [kept, setKept] = useState<string>()
  const id = useId()
  const choice = choices.find((agent) => agent.id === chosen)

  const connect = async ({ id: agentId, name }: Choice) => {
    setInviting(true)
    setFailed(false)
    try {
      const invite = await access.invite({ id: agentId, name })
      announceAgentChat({
        agentId,
        text: messageOf(SETUP_MESSAGE, { ...server, ...invite }),
      })
      setChosen("")
      await onInvited()
    } catch {
      setFailed(true)
    }
    setInviting(false)
  }

  // The key goes first, so it does not depend on what the agent then does.
  const leave = async (agent: ShellMacAgent) => {
    setLeaving(undefined)
    const chat =
      agent.machine !== null &&
      (known?.some(({ id }) => id === agent.id) ?? true)
    if ((await disconnect(agent.id, chat)) && chat)
      announceAgentChat({
        agentId: agent.id,
        text: messageOf(REMOVAL_MESSAGE, server),
      })
  }

  return (
    <>
      {agents.length === 0 && server.url !== null ? (
        <div className={rowClassName}>
          <div>
            <p className="font-medium">{copy.none}</p>
            <p className="text-[0.6875rem] text-muted-foreground">
              {copy.noneHint}
            </p>
          </div>
        </div>
      ) : null}
      {agents.map((agent) => (
        <div key={agent.id} className={rowClassName}>
          <div className="min-w-0">
            <p id={`${id}-${agent.id}`} className="truncate">
              <bdi>
                {known?.find((each) => each.id === agent.id)?.name ??
                  agent.name}
              </bdi>
            </p>
            <p role="status" className="text-[0.6875rem] text-muted-foreground">
              {leaving === agent.id
                ? copy.disconnectConfirm
                : stateOf(agent, copy, locale)}
            </p>
          </div>
          {leaving === agent.id ? (
            <div key="confirm" className="flex flex-none gap-2">
              <Button
                autoFocus
                size="sm"
                variant="outline"
                aria-describedby={`${id}-${agent.id}`}
                onClick={() => {
                  setKept(agent.id)
                  setLeaving(undefined)
                }}
              >
                {copy.cancel}
              </Button>
              <Button
                size="sm"
                variant="destructive"
                disabled={busy}
                aria-describedby={`${id}-${agent.id}`}
                onClick={() => void leave(agent)}
              >
                {copy.disconnect}
              </Button>
            </div>
          ) : (
            <div key="actions" className="flex flex-none gap-2">
              {agent.state !== "disconnected" || server.url === null ? null : (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy || inviting}
                  aria-describedby={`${id}-${agent.id}`}
                  onClick={() => void connect(agent)}
                >
                  {copy.fix}
                </Button>
              )}
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                aria-describedby={`${id}-${agent.id}`}
                // Back where the keyboard was, after Cancel.
                autoFocus={kept === agent.id}
                onClick={() =>
                  agent.machine === null
                    ? void leave(agent)
                    : setLeaving(agent.id)
                }
              >
                {agent.machine === null ? copy.cancel : copy.disconnect}
              </Button>
            </div>
          )}
        </div>
      ))}
      {server.url === null ? (
        <p className="px-3 py-2">{noTailscale}</p>
      ) : (
        <div className={rowClassName}>
          <div>
            <label htmlFor={id}>{copy.add}</label>
            <p className="text-[0.6875rem] text-muted-foreground">
              {copy.addHint}
            </p>
          </div>
          <div className="flex min-w-0 items-center gap-2">
            <span className="relative inline-flex min-w-0 items-center">
              <select
                id={id}
                value={choice ? chosen : ""}
                disabled={choices.length === 0 || inviting}
                onChange={(event) => setChosen(event.target.value)}
                className="h-7 max-w-44 min-w-0 cursor-default appearance-none truncate rounded-md border border-border bg-background ps-2.5 pe-7 text-[0.8125rem] shadow-xs outline-none hover:bg-muted focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/30 disabled:opacity-50 dark:border-input dark:bg-input/30 dark:hover:bg-input/50"
              >
                <option value="">{copy.choose}</option>
                {choices.map((agent) => (
                  <option key={agent.id} value={agent.id}>
                    {agent.name}
                  </option>
                ))}
              </select>
              <ChevronsUpDown
                aria-hidden="true"
                className="pointer-events-none absolute end-2 size-3 text-muted-foreground"
              />
            </span>
            <Button
              size="sm"
              variant="outline"
              disabled={!choice || inviting}
              onClick={() => choice && void connect(choice)}
            >
              {copy.connect}
            </Button>
          </div>
        </div>
      )}
      {failed ? (
        <p role="alert" className="px-3 py-2 text-destructive">
          {copy.failed}
        </p>
      ) : null}
    </>
  )
}
