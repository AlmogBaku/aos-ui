import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"

import { createAppHost, setHostForTesting } from "@/host/host"
import { fakeShell, shellStatus } from "@/host/fake-shell.test-helpers"

import { useFakeClock } from "../../../test/support/fake-clock"

import { WorkspaceStatusNotice } from "./workspace-status-notice"

afterEach(() => {
  cleanup()
  setHostForTesting(undefined)
})

it.each([
  ["en", { connectionStatus: "reconnecting" }, "Reconnecting to AOS…"],
  ["he", { connectionStatus: "reconnecting" }, "מתחברים מחדש ל-AOS…"],
  ["en", { connectionStatus: "reconnected" }, "Reconnected"],
  ["he", { connectionStatus: "reconnected" }, "החיבור חזר"],
  [
    "en",
    { connectionStatus: "capacity" },
    "The AOS server is full. Reconnecting shortly.",
  ],
  [
    "he",
    { connectionStatus: "capacity" },
    "שרת AOS מלא כרגע. מתחברים מחדש בקרוב.",
  ],
  [
    "en",
    { sessionStatus: "unavailable" },
    "This Session is no longer available.",
  ],
  ["he", { sessionStatus: "unavailable" }, "השיחה הזו כבר אינה זמינה."],
  ["en", { sessionStatus: "reconnecting" }, "Reconnecting this Session…"],
  ["he", { sessionStatus: "reconnecting" }, "השיחה מתחברת מחדש…"],
] as const)(
  "tells the %s reader %o until it clears",
  (locale, status, statusText) => {
    const { rerender } = render(
      <WorkspaceStatusNotice locale={locale} {...status}>
        {null}
      </WorkspaceStatusNotice>
    )
    expect(screen.getByRole("status")).toHaveTextContent(statusText)
    rerender(
      <WorkspaceStatusNotice locale={locale}>{null}</WorkspaceStatusNotice>
    )
    expect(screen.queryByText(statusText)).toBeNull()
  }
)

const LIMIT = 100
const notice = (
  connectionStatus?: "reconnecting" | "capacity" | "reconnected"
) => (
  <WorkspaceStatusNotice
    locale="en"
    connectionStatus={connectionStatus}
    stillUnreachableAfter={LIMIT}
  >
    {null}
  </WorkspaceStatusNotice>
)
const serverSettings = () =>
  screen.queryByRole("button", { name: "Server settings" })

it("offers no server settings in the browser, which has no server to change", async () => {
  const clock = useFakeClock()
  render(notice("reconnecting"))
  await act(() => clock.advance(LIMIT * 2))
  expect(serverSettings()).toBeNull()
  expect(screen.getByRole("status")).toHaveTextContent("Reconnecting to AOS…")
})

it("offers the app's server settings once reconnecting has lasted its limit, and opens the Server tab", async () => {
  const clock = useFakeClock()
  const shell = fakeShell()
  setHostForTesting(createAppHost(shell.bridge, shellStatus({ os: "macos" })))
  render(notice("reconnecting"))
  await act(() => clock.advance(LIMIT - 1))
  expect(serverSettings(), "not before the limit").toBeNull()
  await act(() => clock.advance(1))
  expect(screen.getByRole("status")).toHaveTextContent(
    "Still can't reach your server"
  )
  fireEvent.click(serverSettings()!)
  expect(shell.calls).toContainEqual({
    command: "settings_open",
    args: { tab: "server" },
    headers: undefined,
  })
})

it("drops the server settings when the connection returns, counts the next outage afresh, and ignores a full server", async () => {
  const clock = useFakeClock()
  setHostForTesting(createAppHost(fakeShell().bridge, shellStatus()))
  const { rerender } = render(notice("reconnecting"))
  await act(() => clock.advance(LIMIT))
  expect(serverSettings()).not.toBeNull()

  rerender(notice("reconnected"))
  expect(serverSettings()).toBeNull()
  rerender(notice("reconnecting"))
  await act(() => clock.advance(LIMIT - 1))
  expect(serverSettings(), "the next outage counts from zero").toBeNull()

  rerender(notice("capacity"))
  await act(() => clock.advance(LIMIT * 2))
  expect(serverSettings()).toBeNull()
})
