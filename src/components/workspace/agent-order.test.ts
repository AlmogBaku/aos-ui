import { describe, expect, it } from "vitest"
import {
  listOrder,
  moveInOrder,
  orderAgents,
  positionWrites,
} from "./agent-order"

type Row = { id: string; position?: number; hidden: boolean }
const row = (id: string, position?: number, hidden = false): Row => ({
  id,
  hidden,
  ...(position === undefined ? {} : { position }),
})

describe("orderAgents", () => {
  it.each([
    ["catalog order with no positions", [row("a"), row("b"), row("c")], "abc"],
    ["position, lower first", [row("a", 2), row("b", 0), row("c", 1)], "bca"],
    [
      "unplaced Agents after placed ones, in catalog order",
      [row("a"), row("b", 5), row("c"), row("d", 0)],
      "dbac",
    ],
    ["catalog order between equal positions", [row("a", 1), row("b", 1)], "ab"],
  ])("lists %s", (_, agents, expected) => {
    expect(
      orderAgents(agents)
        .map(({ id }) => id)
        .join("")
    ).toBe(expected)
  })
})

describe("listOrder", () => {
  it.each([
    [
      "opening puts hidden Agents after visible ones, each in position order",
      [row("a", 0, true), row("b", 2), row("c", 1), row("d", undefined, true)],
      null,
      "cbad",
    ],
    [
      "a visibility change while open moves no row",
      [row("a", 0), row("b", 1, true), row("c", 2)],
      ["a", "b", "c"],
      "abc",
    ],
    [
      "a position change elsewhere while open moves no row",
      [row("a", 2), row("b", 1), row("c", 0)],
      ["a", "b", "c"],
      "abc",
    ],
    [
      "a newly listed Agent joins the end and a gone one leaves",
      [row("a", 0), row("c", 2), row("d", 1, true)],
      ["a", "b", "c"],
      "acd",
    ],
  ])("%s", (_, agents, previous, expected) => {
    expect(listOrder(agents, previous).join("")).toBe(expected)
  })
})

it("moves an id forwards and backwards", () => {
  expect(moveInOrder(["a", "b", "c", "d"], 0, 2).join("")).toBe("bcad")
  expect(moveInOrder(["a", "b", "c", "d"], 3, 1).join("")).toBe("adbc")
})

it("writes each Agent's new index only where its stored position differs", () => {
  const stored = new Map([
    ["a", 0],
    ["b", 1],
    ["c", 7],
  ])
  expect(positionWrites(["b", "a", "c", "d"], (id) => stored.get(id))).toEqual([
    { agentId: "b", position: 0 },
    { agentId: "a", position: 1 },
    { agentId: "c", position: 2 },
    { agentId: "d", position: 3 },
  ])
  expect(positionWrites(["a", "b"], (id) => stored.get(id))).toEqual([])
})
