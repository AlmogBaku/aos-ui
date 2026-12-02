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

const EDITABLE = "input, textarea, select, [contenteditable]"

/**
 * Select All outside a field selects the conversation's turns and nothing
 * else: not the composer's draft, not another pane. Inside a field it stays
 * the field's own. Returns the remover.
 */
export function selectTurnsOnSelectAll(target: Document): () => void {
  const onKeyDown = (event: KeyboardEvent) => {
    if (
      event.key.toLowerCase() !== "a" ||
      !(event.metaKey || event.ctrlKey) ||
      event.altKey ||
      event.shiftKey
    )
      return
    const focused = target.activeElement
    if (focused instanceof Element && focused.matches(EDITABLE)) return
    event.preventDefault()
    const selection = target.getSelection()
    if (!selection) return
    selection.removeAllRanges()
    const turns = target.querySelectorAll(TURN)
    const first = turns[0]
    const last = turns[turns.length - 1]
    if (!first || !last) return
    const range = target.createRange()
    range.setStartBefore(first)
    range.setEndAfter(last)
    selection.addRange(range)
  }
  target.addEventListener("keydown", onKeyDown)
  return () => target.removeEventListener("keydown", onKeyDown)
}
