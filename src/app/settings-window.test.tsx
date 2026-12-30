import { Popover } from "@base-ui/react/popover"
import { act, cleanup, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

import { createAppHost } from "@/host/host"
import { fakeShell, shellStatus } from "@/host/fake-shell.test-helpers"
import {
  NOTIFICATION_SETTINGS_URLS,
  SHELL_COMMANDS,
  type SettingsTab,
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
  initialTab,
}: {
  status?: Partial<ShellStatus>
  shell?: ReturnType<typeof fakeShell>
  initialTab?: SettingsTab
} = {}) {
  const workspace = new FixtureWorkspace()
  const close = vi.fn()
  const connect = vi.fn(() => ({ workspace, start: vi.fn(), close }))
  const host = createAppHost(shell.bridge, shellStatus(status))
  let requestTab: ((tab: SettingsTab) => void) | undefined
  const view = render(
    <SettingsWindow
      locale="en"
      dictionary={en}
      startHost={async () => host}
      connectWorkspace={connect}
      initialTab={initialTab}
      subscribeTab={(handler) => {
        requestTab = handler
        return () => {
          requestTab = undefined
        }
      }}
    />
  )
  return {
    shell,
    workspace,
    connect,
    close,
    unmount: view.unmount,
    requestTab: (tab: SettingsTab) => requestTab?.(tab),
  }
}

const closeCalls = (shell: ReturnType<typeof fakeShell>) =>
  shell.calls.filter(({ command }) => command === SHELL_COMMANDS.settingsClose)

it("closes on Esc through the shell", async () => {
  const user = userEvent.setup()
  const { shell } = settingsWindow()
  await screen.findByText(/App version/u)
  expect(closeCalls(shell)).toEqual([])

  await user.keyboard("{Escape}")
  expect(closeCalls(shell)).toHaveLength(1)
})

it("leaves Esc to an open popup, and stays open", async () => {
  const user = userEvent.setup()
  const { shell } = settingsWindow()
  await screen.findByText(/App version/u)
  render(
    <Popover.Root defaultOpen>
      <Popover.Trigger>More</Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner>
          <Popover.Popup>Popup content</Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  )
  expect(await screen.findByText("Popup content")).toBeVisible()

  await user.keyboard("{Escape}")
  await waitFor(() => expect(screen.queryByText("Popup content")).toBeNull())
  expect(closeCalls(shell)).toEqual([])
})

it("opens at the tab the shell names, and moves to a tab asked for later", async () => {
  const user = userEvent.setup()
  const { connect, requestTab } = settingsWindow({ initialTab: "agents" })
  expect(screen.getByRole("tab", { name: copy.agents })).toHaveAttribute(
    "aria-selected",
    "true"
  )
  expect(
    await screen.findByRole("switch", { name: "Show in workspace: Aster" })
  ).toBeVisible()
  expect(connect).toHaveBeenCalledOnce()

  await user.click(screen.getByRole("tab", { name: copy.general }))
  act(() => requestTab("agents"))
  expect(screen.getByRole("tab", { name: copy.agents })).toHaveAttribute(
    "aria-selected",
    "true"
  )
})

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

it("lets agents ask to use this Mac, and gives one what it needs", async () => {
  const user = userEvent.setup()
  const { shell } = settingsWindow()
  const words = en.nativeApp.macAccess
  const allow = await screen.findByRole("switch", { name: words.allow })
  await waitFor(() => expect(allow).toBeEnabled())
  expect(allow).not.toBeChecked()
  expect(screen.queryByText(words.connect)).toBeNull()

  await user.click(allow)
  await user.click(
    await screen.findByRole("button", { description: words.connect })
  )
  expect(JSON.parse(await navigator.clipboard.readText())).toEqual({
    mcpServers: {
      mac: {
        type: "http",
        url: "http://100.64.0.7:4180/mcp",
        headers: { Authorization: "Bearer test-key" },
      },
    },
  })

  await user.click(allow)
  await waitFor(() => expect(screen.queryByText(words.connect)).toBeNull())
  expect(
    shell.calls
      .filter(({ command }) => command === SHELL_COMMANDS.macAccessSet)
      .map(({ args }) => args)
  ).toEqual([{ enabled: true }, { enabled: false }])
})

it("gets AOS what macOS must allow before it offers the connection", async () => {
  const user = userEvent.setup()
  const { shell } = settingsWindow({
    shell: fakeShell({
      macAccess: {
        enabled: true,
        permissions: { control: false, screen: true },
      },
    }),
  })
  const words = en.nativeApp.macAccess
  const allow = await screen.findByRole("button", {
    description: words.control,
  })
  expect(screen.queryByRole("button", { description: words.screen })).toBeNull()
  expect(screen.queryByText(words.connect)).toBeNull()

  // The answer is given in System Settings, so nothing here takes the focus.
  await user.click(allow)
  expect(
    await screen.findByText(words.connect, {}, { timeout: 3000 })
  ).toBeVisible()
  expect(
    shell.calls
      .filter(({ command }) => command === SHELL_COMMANDS.macAccessPermit)
      .map(({ args }) => args)
  ).toEqual([{ permission: "control", settings: false }])
})

it("leads to System Settings while macOS has not allowed it", async () => {
  const user = userEvent.setup()
  const { shell } = settingsWindow({
    shell: fakeShell({
      macAccess: {
        enabled: true,
        permissions: { control: false, screen: false },
      },
      macAllows: false,
    }),
  })
  const description = en.nativeApp.macAccess.control
  await user.click(await screen.findByRole("button", { description }))
  await user.click(
    await screen.findByRole("button", {
      name: en.nativeApp.settings.openSystemSettings.macos,
      description,
    })
  )
  expect(
    shell.calls
      .filter(({ command }) => command === SHELL_COMMANDS.macAccessPermit)
      .map(({ args }) => args)
  ).toEqual([
    { permission: "control", settings: false },
    { permission: "control", settings: true },
  ])
})

it("sets how long one yes can last", async () => {
  const user = userEvent.setup()
  const { shell } = settingsWindow({
    shell: fakeShell({ macAccess: { enabled: true } }),
  })
  const words = en.nativeApp.macAccess
  const limit = await screen.findByRole("combobox", { name: words.limit })
  expect(limit).toHaveDisplayValue(words.hours[4])
  await user.selectOptions(limit, words.hours[1])
  await waitFor(() => expect(limit).toHaveDisplayValue(words.hours[1]))
  expect(
    shell.calls.find(
      ({ command }) => command === SHELL_COMMANDS.macAccessSetHours
    )?.args
  ).toEqual({ hours: 1 })
})

it("says when agents cannot reach this Mac", async () => {
  settingsWindow({
    shell: fakeShell({ macAccess: { enabled: true, url: null } }),
  })
  const words = en.nativeApp.macAccess
  expect(await screen.findByText(words.noTailscale)).toBeVisible()
  expect(screen.queryByText(words.connect)).toBeNull()
})
