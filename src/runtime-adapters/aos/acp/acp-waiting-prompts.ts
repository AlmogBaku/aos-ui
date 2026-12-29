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
   * The request goes out now, its attachments uploaded. Throws, as the
   * request would, when the message was taken back meanwhile.
   */
  readonly leaves: () => void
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
  phase: "uploading" | "sent" | "taken"
  listed: boolean
}

/** A waiting message whose text comes back here if the runtime drops it. */
type Claim = {
  readonly draft: QueueDraft
  readonly settle: (taken: boolean) => void
  readonly taken: Promise<boolean>
  /** A Stop drops it, so its leaving the list says it was taken back. */
  stopped: boolean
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
  const sent = new Map<string, Sent>()
  const claims = new Map<string, Claim>()

  // A row keeps the id it was sent under, so it is the same row before and
  // after the runtime lists it.
  const idOf = (row: HgwWaitingPrompt) => row.clientId ?? row.id
  const rowOf = (id: string) => rows.find((row) => idOf(row) === id)

  const claim = (id: string, draft: QueueDraft) => {
    const { promise, resolve } = Promise.withResolvers<boolean>()
    const made: Claim = {
      draft,
      taken: promise,
      settle: (taken) => {
        claims.delete(id)
        resolve(taken)
      },
      stopped: false,
    }
    claims.set(id, made)
    return made
  }
  /** Returns the claimed words the runtime gives back, in the claims' order. */
  const returnAll = async (
    claimed: ReturnType<typeof claimAll>,
    place?: (draft: QueueDraft) => boolean
  ) => {
    const taken = await Promise.all(claimed.map(({ made }) => made.taken))
    const drafts = claimed.flatMap(({ made }, at) =>
      taken[at] ? [made.draft] : []
    )
    if (drafts.length === 0) return
    const draft = joinedDraft(drafts)
    if (!place?.(draft)) handBack(draft)
  }

  /** Takes back a message whose upload has not finished, so it never leaves. */
  const keep = (id: string) => {
    const own = sent.get(id)
    if (own?.phase !== "uploading") return false
    own.phase = "taken"
    claims.get(id)?.settle(true)
    return true
  }

  /** Claims those messages nothing claims yet, in the order they show. */
  const claimAll = (wanted: (id: string) => boolean) =>
    view.items.flatMap(({ id }) => {
      const row = rowOf(id)
      const own = sent.get(id)
      const draft = own
        ? draftOf([own.message])
        : row && { text: row.text, attachments: [] }
      return draft && !claims.has(id) && wanted(id)
        ? [{ id, made: claim(id, draft) }]
        : []
    })

  const withdraw = async (id: string) => {
    const row = rowOf(id)
    const from = session()
    if (!row || from === undefined) return false
    const { status } = await connection.withdrawWaiting(from, row.id)
    return status === "withdrawn"
  }

  const takeAll: NonNullable<QueueControls["takeAll"]> = async (place) => {
    const claimed = claimAll((id) => view.controls.removable.has(id))
    for (const { id, made } of claimed) {
      if (keep(id)) continue
      // Refused, it stays in the list, or a Stop took it back first.
      withdraw(id).then(made.settle, () => made.settle(false))
    }
    update()
    await returnAll(claimed, place)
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
      ...leaving
        .filter(({ own }) => own.phase === "uploading")
        .map(({ id }) => id),
    ])
    return {
      items: [
        ...listed,
        ...leaving.map(({ id, own }) => itemOf(id, own.message)),
      ],
      controls: {
        removable,
        steerable: new Set(rows.filter(({ steerable }) => steerable).map(idOf)),
        steer: async (id) => {
          const row = rowOf(id)
          const from = session()
          if (row && from !== undefined)
            await connection.steerWaiting(from, row.id)
        },
        ...(removable.size > 0 && { takeAll }),
        ...(refusal && { refusal }),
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
    /** Whether a message sent now goes behind another. */
    any: () => rows.length > 0 || sent.size > 0,
    /** The runtime's list, whole; empty as a Session is bound. */
    list: (next: readonly HgwWaitingPrompt[]) => {
      const left = rows.filter(
        (row) => !next.some((other) => idOf(other) === idOf(row))
      )
      rows = next
      for (const row of next) {
        const own = sent.get(idOf(row))
        if (!own || own.listed) continue
        own.listed = true
        own.onListed?.()
      }
      // A message sent elsewhere has no request here to say it was dropped.
      for (const row of left) {
        const id = idOf(row)
        if (!sent.has(id) && claims.get(id)?.stopped)
          claims.get(id)?.settle(true)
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
        phase: "uploading",
        listed: false,
      }
      sent.set(clientId, own)
      refusal = undefined
      update()
      return {
        clientId,
        leaves: () => {
          if (own.phase === "taken") throw RequestError.requestCancelled()
          own.phase = "sent"
          update()
        },
        waits: () => rowOf(clientId) !== undefined,
        settle: (outcome) => {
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
    remove: (id: string) => {
      if (keep(id)) return update()
      // Refused, it stays in the list the runtime keeps.
      withdraw(id).catch(() => undefined)
    },
    /**
     * A Stop drops every waiting message along with the turn, so the words of
     * each that can come back return to the composer once it has.
     */
    stopped: () => {
      const claimed = claimAll((id) => rowOf(id)?.withdrawable ?? sent.has(id))
      for (const made of claims.values()) made.stopped = true
      for (const { id } of claimed) keep(id)
      if (claimed.length === 0) return
      update()
      // A claim only ever settles, so there is no failure to hear of.
      returnAll(claimed).catch(() => undefined)
    },
  }
}
