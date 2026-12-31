import { afterEach, beforeEach, expect, it, vi } from "vitest"

import type { AppHost } from "@/host"
import { feel } from "@/host"
import { setHostForTesting } from "@/host/host"

import { answerTouches } from "./touch-press"

const felt = vi.fn<(kind: string) => void>()
let stop: () => void

beforeEach(() => {
  felt.mockClear()
  setHostForTesting({ kind: "app", feel: felt } as unknown as AppHost)
  document.body.innerHTML = `
    <button>Send</button>
    <p>Said</p>`
  stop = answerTouches()
})

afterEach(() => {
  stop()
  setHostForTesting(undefined)
  document.body.innerHTML = ""
})

function press(element: Element, pointerType: string) {
  const down = new MouseEvent("pointerdown", { bubbles: true })
  Object.defineProperty(down, "pointerType", { value: pointerType })
  element.dispatchEvent(down)
  element.dispatchEvent(new MouseEvent("click", { bubbles: true }))
}

it("is felt once for a tapped button, and not for plain text or a mouse", () => {
  const button = document.querySelector("button")
  button!.addEventListener("click", () => feel("send"))

  press(document.querySelector("p")!, "touch")
  expect(felt).not.toHaveBeenCalled()

  press(button!, "touch")
  expect(felt.mock.calls).toEqual([["tick"]])

  stop()
  felt.mockClear()
  stop = answerTouches()
  button!.replaceWith(button!.cloneNode(true))
  press(document.querySelector("button")!, "mouse")
  expect(felt).not.toHaveBeenCalled()
})
