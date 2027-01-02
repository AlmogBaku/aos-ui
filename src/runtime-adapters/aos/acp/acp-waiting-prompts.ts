import { RequestError } from "@agentclientprotocol/sdk/experimental/v2/unstable"
import type {
  AppendMessage,
  ExternalThreadQueueAdapter,
} from "@assistant-ui/core"

import type { AcpConnection } from "@harness-gw/sdk"
import type { HgwWaitingPrompt } from "@harness-gw/sdk/protocol"

import type {
  QueueControls,
  QueueDraft,
} from "@/runtime-adapters/queue-controls"

const { code: REQUEST_CANCELLED_CODE } = RequestError.requestCancelled()

/** Whether a prompt was taken back before the runtime inserted it. */
export const isTakenBack = (error: unknown) =>
  typeof error === "object" &&
  error !== null &&
  "code" in error &&
  error.code === REQUEST_CANCELLED_CODE

/** The messages' texts in order, one paragraph each. */
export const joinedText = (messages: readonly AppendMessage[]) =>
  messages
    .flatMap(({ content }) =>
      content.flatMap((part) =>
        part.type === "text" && part.text ? [part.text] : []
      )
    )
    .join("\n\n")

/** A message this thread sent and the runtime has not yet inserted. */
export type SentPrompt = {
  readonly clientId: string
  /**
   * The request goes out next, its attachments uploaded, every message sent
   * before it gone, and the Session joined: until then it has not left the
   * browser and can be taken back. Throws, as the request would, when the
   * message was taken back meanwhile.
   */
  readonly leaves: () => Promise<void>
  /** Whether it was taken back before it left. */
  readonly taken: () => boolean
  /** Whether the runtime lists it now. */
  readonly waits: () => boolean
  /** The request was answered: inserted, or taken back. */
  readonly settle: (outcome: "inserted" | "taken-back" | "refused") => void
}

type Sent = {
  readonly message: AppendMessage
  /** Drops the message's own bubble once the runtime lists it instead. */
  readonly onListed: (() => void) | undefined
  /** Whether it shows among the waiting before the runtime lists it. */
  readonly behind: boolean
  phase: "held" | "sent" | "taken"
  listed: boolean
}

/** A waiting message whose text comes back here if the runtime drops it. */
type Claim = {
  readonly draft: QueueDraft
  readonly settle: (taken: boolean) => void
  readonly taken: Promise<boolean>
}

type Item = ExternalThreadQueueAdapter["items"][number]

const itemOf = (id: string, message: AppendMessage): Item => ({
  id,
  prompt: joinedText([message]),
  parts: [
    { type: "text", text: joinedText([message]) },
    ...(message.attachments ?? []).map(({ name, contentType }) => ({
      type: "file" as const,
      data: "",
      filename: name,
      mimeType: contentType ?? "application/octet-stream",
    })),
  ],
})

export const draftOf = (messages: readonly AppendMessage[]): QueueDraft => ({
  text: joinedText(messages),
  attachments: messages.flatMap(({ attachments }) => attachments ?? []),
})

const joinedDraft = (drafts: readonly QueueDraft[]): QueueDraft => ({
  text: drafts
    .map(({ text }) => text)
    .filter(Boolean)
    .join("\n\n"),
  attachments: drafts.flatMap(({ attachments }) => attachments),
})

/** What the thread shows of the waiting messages; replaced on every change. */
export type WaitingView = {
  readonly items: readonly Item[]
  readonly controls: QueueControls
}

/**
 * The messages the runtime holds behind its running turn, as the gateway
 * relays them. Nothing waits in the browser: every message is sent at once,
 * and the runtime alone orders, joins, and runs them. This keeps only what the
 * list cannot carry of the messages sent here, their attachments, so taking one
 * back returns it whole, and a message still on its way to the runtime shows
 * before the list names it.
 */
export function createWaitingPrompts({
  connection,
  session,
  changed,
  handBack,
}: {
  connection: AcpConnection
  session: () => string | undefined
  changed: () => void
  /** Puts taken-back words in the thread's own composer. */
  handBack: (draft: QueueDraft) => void
}) {
  let rows: readonly HgwWaitingPrompt[] = []
  let refusal: { readonly text: string } | undefined
  /** Why a Stop did not go out; it clears once the Session is joined again. */
  let stopRefusal: { readonly text: string } | undefined
  const sent = new Map<string, Sent>()
  const claims = new Map<string, Claim>()
  /** The latest message's leaving, which the next one waits for. */
  let departure = Promise.resolve()

  // A row keeps the id it was sent under, so it is the same row before and
  // after the runtime lists it.
  const idOf = (row: HgwWaitingPrompt) => row.clientId ?? row.id
  const rowOf = (id: string) => rows.find((row) => idOf(row) === id)
  /** Whether what is sent now reaches the gateway now. */
  const online = () => {
    const from = session()
    return (
      from !== undefined &&
      connection.outage === undefined &&
      connection.sessionState(from) === "joined"
    )
  }

  const claim = (id: string, draft: QueueDraft) => {
    const { promise, resolve } = Promise.withResolvers<boolean>()
    const made: Claim = {
      draft,
      taken: promise,
      settle: (taken) => {
        claims.delete(id)
        resolve(taken)
      },
    }
    claims.set(id, made)
    return made
  }
  /** Returns the claimed words the runtime gives back, in the claims' order. */
  const returnAll = async (
    claimed: readonly Claim[],
    place?: (draft: QueueDraft) => boolean
  ) => {
    const taken = await Promise.all(claimed.map((made) => made.taken))
    const drafts = claimed.flatMap((made, at) =>
      taken[at] ? [made.draft] : []
    )
    if (drafts.length === 0) return
    const draft = joinedDraft(drafts)
    if (!place?.(draft)) handBack(draft)
  }

  /** Takes back a message that has not left the browser, so it never does. */
  const keep = (id: string) => {
    const own = sent.get(id)
    if (own?.phase !== "held") return false
    own.phase = "taken"
    claims.get(id)?.settle(true)
    return true
  }

  const withdraw = async (row: HgwWaitingPrompt) => {
    const from = session()
    if (from === undefined) return false
    const { status } = await connection.withdrawWaiting(from, row.id)
    return status === "withdrawn"
  }

  /**
   * Takes back every message `wanted` names that nothing claims yet, and
   * returns the words of those that came back, in the order they show.
   */
  const take = (
    wanted: (id: string) => boolean,
    place?: (draft: QueueDraft) => boolean
  ) => {
    const ids = new Set([...view.items.map(({ id }) => id), ...sent.keys()])
    const claimed = [...ids].flatMap((id) => {
      if (claims.has(id) || !wanted(id)) return []
      const row = rowOf(id)
      const own = sent.get(id)
      const made = claim(
        id,
        own ? draftOf([own.message]) : { text: row!.text, attachments: [] }
      )
      // Of one the runtime has yet to list, its own request tells the end. A
      // refused one stays in the list.
      if (!keep(id) && row)
        withdraw(row).then(made.settle, () => made.settle(false))
      return [made]
    })
    update()
    return returnAll(claimed, place)
  }

  const look = (): WaitingView => {
    const listed = rows.map((row) => {
      const own = sent.get(idOf(row))
      return own
        ? itemOf(idOf(row), own.message)
        : {
            id: idOf(row),
            prompt: row.text,
            parts: [{ type: "text" as const, text: row.text }],
          }
    })
    const leaving = [...sent].flatMap(([id, own]) =>
      own.behind && !own.listed && own.phase !== "taken" ? [{ id, own }] : []
    )
    const removable = new Set([
      ...rows.filter(({ withdrawable }) => withdrawable).map(idOf),
      ...leaving.filter(({ own }) => own.phase === "held").map(({ id }) => id),
    ])
    return {
      items: [
        ...listed,
        ...leaving.map(({ id, own }) => itemOf(id, own.message)),
      ],
      controls: {
        removable,
        offline: new Set(online() ? [] : leaving.map(({ id }) => id)),
        steerable: new Set(rows.filter(({ steerable }) => steerable).map(idOf)),
        steer: async (id) => {
          const row = rowOf(id)
          const from = session()
          if (row && from !== undefined)
            await connection.steerWaiting(from, row.id)
        },
        ...(removable.size > 0 && {
          takeAll: (place) => take((id) => removable.has(id), place),
        }),
        ...((stopRefusal ?? refusal) && { refusal: stopRefusal ?? refusal }),
      },
    }
  }
  let view = look()
  const update = () => {
    view = look()
    changed()
  }

  return {
    view: () => view,
    online,
    /** The Session joined, or stopped being joined. */
    connectionChanged: () => {
      if (online()) stopRefusal = undefined
      update()
    },
    /** Whether a message sent now goes behind another. */
    any: () => rows.length > 0 || sent.size > 0,
    /** Whether a message sent here is still unanswered. */
    sending: () => sent.size > 0,
    /** The runtime's list, whole; empty as a Session is bound. */
    list: (next: readonly HgwWaitingPrompt[]) => {
      rows = next
      for (const row of next) {
        // The runtime keeps this one, so nobody waits for its words.
        if (!row.withdrawable) claims.get(idOf(row))?.settle(false)
        const own = sent.get(idOf(row))
        if (!own || own.listed) continue
        own.listed = true
        own.onListed?.()
      }
      update()
    },
    send: (
      message: AppendMessage,
      { behind, onListed }: { behind: boolean; onListed?: () => void }
    ): SentPrompt => {
      const clientId = crypto.randomUUID()
      const own: Sent = {
        message,
        onListed,
        behind,
        phase: "held",
        listed: false,
      }
      const before = departure
      const departed = Promise.withResolvers<void>()
      departure = departed.promise
      sent.set(clientId, own)
      refusal = undefined
      update()
      return {
        clientId,
        taken: () => own.phase === "taken",
        leaves: async () => {
          await before
          const to = session()
          if (to !== undefined && !online()) await connection.joined(to)
          if (own.phase === "taken") throw RequestError.requestCancelled()
          own.phase = "sent"
          update()
          departed.resolve()
        },
        waits: () => rowOf(clientId) !== undefined,
        settle: (outcome) => {
          departed.resolve()
          sent.delete(clientId)
          claims.get(clientId)?.settle(outcome === "taken-back")
          update()
        },
      }
    },
    refuse: (text: string) => {
      refusal = { text }
      update()
    },
    refuseStop: (text: string) => {
      stopRefusal = { text }
      update()
    },
    remove: (id: string) => {
      if (keep(id)) return update()
      // Refused, it stays in the list the runtime keeps.
      const row = rowOf(id)
      if (row) withdraw(row).catch(() => undefined)
    },
    /**
     * A Stop drops every waiting message along with the turn, so the words of
     * each that can come back return to the composer once it has.
     */
    stopped: () => {
      const ended = take((id) => {
        const row = rowOf(id)
        return row ? row.withdrawable === true : true
      })
      // A claim only ever settles, so there is no failure to hear of.
      ended.catch(() => undefined)
    },
  }
}
