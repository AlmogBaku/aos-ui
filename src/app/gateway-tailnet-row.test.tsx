import { cleanup, render, screen } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"

import { en } from "@/lib/i18n/dictionaries/en"
import type { TailnetState } from "@/runtime-adapters/contracts"

import { GatewayTailnetRow } from "./gateway-tailnet-row"

afterEach(() => {
  cleanup()
})

const node = "https://aos.tail1234.ts.net"

it.each<[string, TailnetState, string, boolean]>([
  [
    "the app connects to the node",
    { state: "running", url: node },
    `${node}/`,
    false,
  ],
  [
    "the app connects elsewhere",
    { state: "running", url: node },
    "https://agents.example.com",
    true,
  ],
  ["the node waits for a sign-in", { state: "needs_login" }, node, true],
])(
  "shows the gateway's Tailscale row when %s: %s",
  (_case, tailnet, origin, shown) => {
    render(
      <GatewayTailnetRow tailnet={tailnet} origin={origin} dictionary={en} />
    )

    expect(screen.queryByText(en.nativeApp.settings.tailnet) !== null).toBe(
      shown
    )
  }
)
