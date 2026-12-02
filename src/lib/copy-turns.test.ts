import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { labelCopiedTurns, selectTurnsOnSelectAll } from "./copy-turns"

const labels = { user: "Me", assistant: "Agent" }

/**
 * A conversation as the thread renders it, between a header and the
 * composer. Only the first of two consecutive Agent turns names its Agent,
 * and that name is an empty mark here: jsdom copies text a browser leaves
 * out as unselectable.
 */
const turn = (role: "user" | "assistant", id: string, text: string) =>
  `<div data-slot="aui_${role}-message-root" data-role="${role}">${
    id === "a1" ? '<div data-speaker="Atlas"></div>' : ""
  }<p id="${id}">${text}</p></div>`

beforeEach(() => {
  document.body.innerHTML = [
    '<header><p id="title">Q1 planning</p></header>',
    turn("user", "u1", "Draft the plan"),
    turn("assistant", "a1", "Here is the plan"),
    turn("assistant", "a2", "And the budget"),
    turn("user", "u2", "Thanks"),
    turn("assistant", "a3", "Anything else?"),
    '<footer><p id="after">Composer hint</p></footer>',
    '<textarea id="composer">Draft reply</textarea>',
  ].join("")
})

afterEach(() => {
  document.getSelection()?.removeAllRanges()
  document.body.replaceChildren()
})

/** A point in the text of the element `id`: an offset, or its end. */
type Point = [id: string, offset: number | "end"]

function select(start: Point, end: Point) {
  const at = ([id, offset]: Point) => {
    const text = document.getElementById(id)!.firstChild as Text
    return [text, offset === "end" ? text.length : offset] as const
  }
  const range = document.createRange()
  range.setStart(...at(start))
  range.setEnd(...at(end))
  const selection = document.getSelection()!
  selection.removeAllRanges()
  selection.addRange(range)
  return selection
}

describe("copying conversation turns", () => {
  let stop: () => void
  beforeEach(() => {
    stop = labelCopiedTurns(document, () => labels)
  })
  afterEach(() => stop())

  /** A copy as the browser starts it: what the handler put on the clipboard. */
  function copy() {
    const clipboard = new Map<string, string>()
    const event = new Event("copy", { cancelable: true })
    Object.defineProperty(event, "clipboardData", {
      value: {
        setData: (type: string, value: string) => clipboard.set(type, value),
      },
    })
    document.dispatchEvent(event)
    return {
      prevented: event.defaultPrevented,
      text: clipboard.get("text/plain"),
    }
  }

  it.each<[string, Point, Point, string | undefined]>([
    [
      "a selection inside one turn is left to the browser",
      ["u1", 6],
      ["u1", "end"],
      undefined,
    ],
    [
      "so is one that reaches into one turn from outside it",
      ["title", 0],
      ["u1", 5],
      undefined,
    ],
    [
      "turns with nothing selected in them are left to the browser",
      ["u1", "end"],
      ["a1", 0],
      undefined,
    ],
    [
      "two turns are copied under who said each",
      ["u1", 0],
      ["a1", "end"],
      "Me:\nDraft the plan\n\nAtlas:\nHere is the plan",
    ],
    [
      "each turn gives only its selected part",
      ["u1", 6],
      ["a1", 7],
      "Me:\nthe plan\n\nAtlas:\nHere is",
    ],
    [
      "a selection past both ends gives the turns alone, the Agent's name carried to its later turns",
      ["title", 0],
      ["after", "end"],
      "Me:\nDraft the plan\n\nAtlas:\nHere is the plan\n\nAnd the budget\n\nMe:\nThanks\n\nAtlas:\nAnything else?",
    ],
    [
      "an Agent's name carries only from turns in the selection",
      ["u2", 0],
      ["a3", "end"],
      "Me:\nThanks\n\nAgent:\nAnything else?",
    ],
    [
      "a turn with nothing selected still names its Agent for the next",
      ["a1", "end"],
      ["a2", "end"],
      "Atlas:\nAnd the budget",
    ],
  ])("%s", (_, start, end, expected) => {
    const selection = select(start, end)
    const selected = selection.toString()

    expect(copy()).toEqual({
      prevented: expected !== undefined,
      text: expected,
    })
    // Reading each turn moved the selection; the operator's is back.
    expect(selection.toString()).toBe(selected)
  })
})

describe("Select All", () => {
  let stop: () => void
  beforeEach(() => {
    stop = selectTurnsOnSelectAll(document)
  })
  afterEach(() => stop())

  const TURNS =
    "Draft the planHere is the planAnd the budgetThanksAnything else?"
  const BEFORE = "Q1 planning"

  it.each<[string, string | null, KeyboardEventInit, string]>([
    [
      "Ctrl+A on the page selects the turns alone",
      null,
      { key: "a", ctrlKey: true },
      TURNS,
    ],
    ["Cmd+A does the same", null, { key: "a", metaKey: true }, TURNS],
    [
      "so does Ctrl+A with Caps Lock on",
      null,
      { key: "A", ctrlKey: true },
      TURNS,
    ],
    [
      "inside the composer it stays the field's own",
      "composer",
      { key: "a", ctrlKey: true },
      BEFORE,
    ],
    [
      "Ctrl+Shift+A is not Select All",
      null,
      { key: "a", ctrlKey: true, shiftKey: true },
      BEFORE,
    ],
    [
      "Ctrl+Alt+A is not Select All",
      null,
      { key: "a", ctrlKey: true, altKey: true },
      BEFORE,
    ],
    ["an A alone is typing", null, { key: "a" }, BEFORE],
  ])("%s", (_, focus, init, expected) => {
    // Focus first: jsdom clears the page's selection when a field takes focus.
    if (focus) document.getElementById(focus)!.focus()
    const selection = select(["title", 0], ["title", "end"])
    const event = new KeyboardEvent("keydown", {
      ...init,
      bubbles: true,
      cancelable: true,
    })
    ;(document.activeElement ?? document.body).dispatchEvent(event)

    expect(event.defaultPrevented).toBe(expected !== BEFORE)
    expect(selection.toString()).toBe(expected)
  })
})
