import { cleanup, render, screen } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"

import { en } from "@/lib/i18n/dictionaries/en"
import type { TailnetState } from "@/runtime-adapters/contracts"

import { TailnetNotice } from "./tailnet-notice"

afterEach(() => {
  cleanup()
})

const loginUrl = "https://login.tailscale.example.test/a/synthetic"

it.each<[TailnetState, boolean]>([
  [{ state: "needs_login", loginUrl }, true],
  [{ state: "off" }, false],
  [{ state: "starting" }, false],
  [{ state: "running", url: "https://gateway.example.test" }, false],
  [{ state: "failed", error: "synthetic failure" }, false],
])("for %o shows the sign-in notice: %s", (tailnet, shown) => {
  render(<TailnetNotice tailnet={tailnet} locale="en" dictionary={en} />)

  const notice = screen.queryByRole("status", {
    name: `AOS ${en.workspace.tailnetNotice}`,
  })
  const connect = screen.queryByRole("link", {
    name: en.workspace.tailnetConnect,
  })
  if (!shown) {
    expect(notice).toBeNull()
    expect(connect).toBeNull()
    return
  }
  expect(notice).toBeVisible()
  expect(connect).toHaveAttribute("href", loginUrl)
  expect(connect).toHaveAttribute("target", "_blank")
})
