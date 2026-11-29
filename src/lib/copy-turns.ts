/**
 * What a copy of several conversation turns puts on the clipboard: each
 * turn's selected text under the name of who said it. A selection inside one
 * turn is left to the browser.
 */

export type TurnLabels = {
  /** The operator's own turns. */
  user: string
  /** An Agent's turn when the page does not show its name. */
  assistant: string
}

const TURN = '[data-slot$="message-root"][data-role]'

function clamp(range: Range, turn: Element): Range {
  const within = range.cloneRange()
  const whole = turn.ownerDocument.createRange()
  whole.selectNodeContents(turn)
  if (within.compareBoundaryPoints(Range.START_TO_START, whole) < 0)
    within.setStart(whole.startContainer, whole.startOffset)
  if (within.compareBoundaryPoints(Range.END_TO_END, whole) > 0)
    within.setEnd(whole.endContainer, whole.endOffset)
  return within
}

/**
 * The selection as labelled turns, or undefined when it covers fewer than
 * two turns. Each turn's text is read through the selection itself, so it is
 * exactly what the browser would have copied for that turn: line breaks kept,
 * unselectable labels left out.
 */
export function selectedTurnsText(
  selection: Selection,
  labels: TurnLabels
): string | undefined {
  if (selection.rangeCount !== 1 || selection.isCollapsed) return undefined
  const range = selection.getRangeAt(0)
  const root =
    range.commonAncestorContainer instanceof Element
      ? range.commonAncestorContainer
      : range.commonAncestorContainer.parentElement
  if (!root) return undefined
  const turns = [...root.querySelectorAll(TURN)].filter((turn) =>
    range.intersectsNode(turn)
  )
  if (turns.length < 2) return undefined

  const original = range.cloneRange()
  const blocks: { speaker: string; text: string }[] = []
  let agent = labels.assistant
  try {
    for (const turn of turns) {
      selection.removeAllRanges()
      selection.addRange(clamp(original, turn))
      const text = selection.toString().trim()
      const role = turn.getAttribute("data-role")
      if (role !== "user")
        agent =
          turn.querySelector("[data-speaker]")?.getAttribute("data-speaker") ??
          agent
      if (!text) continue
      const speaker = role === "user" ? labels.user : agent
      const last = blocks.at(-1)
      if (last?.speaker === speaker) last.text += `\n\n${text}`
      else blocks.push({ speaker, text })
    }
  } finally {
    selection.removeAllRanges()
    selection.addRange(original)
  }
  if (blocks.length === 0) return undefined
  return blocks.map(({ speaker, text }) => `${speaker}:\n${text}`).join("\n\n")
}

/** Copies of several turns carry who said each. Returns the remover. */
export function labelCopiedTurns(
  target: Document,
  labels: () => TurnLabels
): () => void {
  const onCopy = (event: ClipboardEvent) => {
    const selection = target.getSelection()
    if (!selection || !event.clipboardData) return
    const text = selectedTurnsText(selection, labels())
    if (text === undefined) return
    event.clipboardData.setData("text/plain", text)
    event.preventDefault()
  }
  target.addEventListener("copy", onCopy)
  return () => target.removeEventListener("copy", onCopy)
}
