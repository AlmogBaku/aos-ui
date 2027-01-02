import type { CompleteAttachment } from "@assistant-ui/core"
import { createRuntimeExtras } from "@assistant-ui/core/react"

/** Waiting messages taken back as one draft, a blank line between their texts. */
export type QueueDraft = {
  readonly text: string
  readonly attachments: readonly CompleteAttachment[]
}

/** What the runtime lets the thread do to the messages it holds waiting. */
export type QueueControls = {
  /** The waiting messages the runtime gives back. */
  readonly removable: ReadonlySet<string>
  /** The waiting messages the runtime can hand to the running turn. */
  readonly steerable: ReadonlySet<string>
  readonly steer: (id: string) => Promise<void>
  /** The messages sent here that wait for the connection to come back. */
  readonly offline?: ReadonlySet<string>
  /**
   * Takes every removable message back and gives what came back to `place`,
   * which answers `false` when its composer is no longer the one shown; the
   * runtime then puts it in the thread's own. Absent when nothing can be taken.
   */
  readonly takeAll?: (place: (draft: QueueDraft) => boolean) => Promise<void>
  /** Why the latest message sent behind a running turn, or Stop, was refused. */
  readonly refusal?: { readonly text: string }
}

export type QueueControlsExtras = {
  /** Absent on a runtime that keeps its own local queue. */
  readonly queueControls?: QueueControls
}

/**
 * The provider-neutral channel a runtime reports its waiting messages'
 * controls through, stamped on the same extras object as its own channel.
 */
export const queueControlsExtras =
  createRuntimeExtras<QueueControlsExtras>("queueControls")

/**
 * `queueControlsExtras.use` under a hook name: React Compiler takes only a
 * `use`-prefixed call for a hook, and would cache a member `.use` call as a
 * plain value.
 */
export const useQueueControlsExtras = queueControlsExtras.use
