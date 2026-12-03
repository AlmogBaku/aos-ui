import type { Attachment, CreateAttachment } from "@assistant-ui/react"

/** What the operator has written in a composer and not sent. */
export type ComposerDraft = {
  readonly text: string
  readonly attachments: readonly Attachment[]
}

/** A thread's composer, through either Assistant UI handle. */
type RefillableComposer = {
  getState(): { readonly attachments: readonly Attachment[] }
  setText(text: string): void
  addAttachment(attachment: File | CreateAttachment): Promise<void>
}

/**
 * Writes a draft back into a composer: its text, and each of its attachments
 * the composer does not already hold, a finished one as it was and one still
 * being added from its file again.
 */
export function refillComposer(
  composer: RefillableComposer,
  draft: ComposerDraft
) {
  composer.setText(draft.text)
  const held = new Set(composer.getState().attachments.map(({ id }) => id))
  for (const attachment of draft.attachments) {
    if (held.has(attachment.id)) continue
    if (attachment.status.type === "complete" && attachment.content) {
      void composer.addAttachment({
        id: attachment.id,
        type: attachment.type,
        name: attachment.name,
        contentType: attachment.contentType,
        content: attachment.content,
      })
    } else if (attachment.status.type !== "complete" && attachment.file) {
      void composer.addAttachment(attachment.file)
    }
  }
}
