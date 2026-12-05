import { cleanup, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

import { createAppHost } from "@/host/host"
import { fakeShell, shellStatus } from "@/host/fake-shell.test-helpers"
import {
  NOTIFICATION_SETTINGS_URLS,
  type ShellStatus,
} from "@/host/shell-contract"
import { en } from "@/lib/i18n/dictionaries/en"
import { FixtureWorkspace } from "@/runtime-adapters/fixture/fixture-workspace"

import { SettingsWindow } from "./settings-window"

// The theme provider reads the system appearance.
beforeEach(() => {
  vi.stubGlobal("matchMedia", (media: string): MediaQueryList => ({
    media,
    matches: false,
    onchange: null,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent: () => true,
  }))
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const copy = en.nativeApp.settings

/** The settings window over a fake shell, with its own fake connection. */
function settingsWindow({
  status = {},
  shell = fakeShell(),
}: {
  status?: Partial<ShellStatus>
  shell?: ReturnType<typeof fakeShell>
} = {}) {
  const workspace = new FixtureWorkspace()
  const close = vi.fn()
  const connect = vi.fn(() => ({ workspace, start: vi.fn(), close }))
  const host = createAppHost(shell.bridge, shellStatus(status))
  const view = render(
    <SettingsWindow
      locale="en"
      dictionary={en}
      startHost={async () => host}
      connectWorkspace={connect}
    />
  )
  return { shell, workspace, connect, close, unmount: view.unmount }
}

it.each([
  ["macos", true],
  ["ios", false],
] as const)(
  "on %s, General shows the app's version, with Updates only on the Mac",
  async (os, updates) => {
    settingsWindow({ status: { os, appVersion: "1.2.3" } })
    expect(await screen.findByText("App version 1.2.3")).toBeVisible()
    expect(
      screen.queryByRole("heading", { name: en.nativeApp.update.heading })
    ).toEqual(updates ? expect.anything() : null)
  }
)

it("opens its own connection for the Agents tab and writes Agent changes through it", async () => {
  const user = userEvent.setup()
  const { workspace, connect, close, unmount } = settingsWindow()
  const updateAgent = vi.spyOn(workspace, "updateAgent")
  await screen.findByText(/App version/u)
  expect(connect).not.toHaveBeenCalled()

  await user.click(screen.getByRole("tab", { name: copy.agents }))
  await user.click(
    await screen.findByRole("switch", { name: "Show in workspace: Aster" })
  )
  await waitFor(() =>
    expect(updateAgent).toHaveBeenCalledWith(
      "agent-aster",
      expect.objectContaining({ visibility: "hidden" })
    )
  )
  expect(connect).toHaveBeenCalledOnce()

  unmount()
  await waitFor(() => expect(close).toHaveBeenCalledOnce())
})

it("sends a Mac whose notifications the OS blocked to System Settings, and changes nothing meanwhile", async () => {
  const user = userEvent.setup()
  const { shell } = settingsWindow({
    shell: fakeShell({
      notifications: { granted: false, requested: "denied", token: "" },
    }),
  })
  await user.click(await screen.findByRole("tab", { name: copy.notifications }))

  expect(await screen.findByText(copy.notificationsBlocked.macos)).toBeVisible()
  expect(
    screen.getByRole("switch", { name: copy.notifications })
  ).toBeDisabled()
  for (const category of ["input", "failure", "completion"] as const)
    expect(
      screen.getByRole("switch", { name: en.activity[category] })
    ).toBeDisabled()

  await user.click(
    screen.getByRole("button", { name: copy.openSystemSettings.macos })
  )
  expect(shell.openedUrls).toEqual([NOTIFICATION_SETTINGS_URLS.macos])
})
