import { afterEach, expect, it } from "vitest"

import { isWindowDragPress, WINDOW_DRAG_BAND } from "./window-chrome"

afterEach(() => document.body.replaceChildren())

it.each<[string, string | null, MouseEventInit, boolean]>([
  ["a primary press on the bare band drags", "#band", { clientY: 10 }, true],
  ["so does one on a heading's text", "#heading", { clientY: 10 }, true],
  [
    "so does one on the band's last row",
    "#band",
    { clientY: WINDOW_DRAG_BAND - 1 },
    true,
  ],
  [
    "one below the band does not",
    "#band",
    { clientY: WINDOW_DRAG_BAND },
    false,
  ],
  ["a secondary press does not", "#band", { button: 2, clientY: 10 }, false],
  ["a middle press does not", "#band", { button: 1, clientY: 10 }, false],
  [
    "a press on a button's icon is the button's",
    "#icon",
    { clientY: 10 },
    false,
  ],
  ["a press on a link is the link's", "#link", { clientY: 10 }, false],
  ["a press on a tab is the tab's", "#tab", { clientY: 10 }, false],
  ["a press on a field is the field's", "#field", { clientY: 10 }, false],
  [
    "a press on something draggable is its own",
    "#draggable",
    { clientY: 10 },
    false,
  ],
  ["a press on no element does not drag", null, { clientY: 10 }, false],
])("%s", (_, target, init, drags) => {
  document.body.innerHTML = [
    '<div id="band">',
    '<h2 id="heading">Agents</h2>',
    '<button type="button"><svg id="icon"></svg></button>',
    '<a id="link" href="/agent-1/session-1">Market brief</a>',
    '<div id="tab" role="tab">Launch review</div>',
    '<input id="field" />',
    '<div id="draggable" draggable="true">Pinned</div>',
    "</div>",
  ].join("")
  const pressed: boolean[] = []
  const listener = (event: MouseEvent) => pressed.push(isWindowDragPress(event))
  document.addEventListener("mousedown", listener)

  const event = new MouseEvent("mousedown", { ...init, bubbles: true })
  ;(target ? document.querySelector(target)! : document).dispatchEvent(event)
  document.removeEventListener("mousedown", listener)

  expect(pressed).toEqual([drags])
})
