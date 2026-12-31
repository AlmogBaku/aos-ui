import { Popover } from "@base-ui/react/popover"
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

import { announceAgentChat } from "@/host"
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

vi.mock("@/host", async (original) => ({
  ...(await original<typeof import("@/host")>()),
  announceAgentChat: vi.fn(),
}))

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
  vi.mocked(announceAgentChat).mockClear()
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

it("connects an agent in a chat of its own, and disconnects it", async () => {
  const user = userEvent.setup()
  const { shell } = settingsWindow({ initialTab: "computer" })
  const words = en.nativeApp.macAccess
  const allow = await screen.findByRole("switch", { name: words.allow })
  await waitFor(() => expect(allow).toBeEnabled())
  expect(allow).not.toBeChecked()
  expect(screen.queryByText(words.agents.add)).toBeNull()

  await user.click(allow)
  const choose = await screen.findByRole("combobox", { name: words.agents.add })
  const connect = screen.getByRole("button", { name: words.agents.connect })
  expect(connect).toBeDisabled()
  await waitFor(() => expect(choose).toBeEnabled())
  await user.selectOptions(choose, "Aster")
  await user.click(connect)

  expect(await screen.findByText(words.agents.connecting)).toBeVisible()
  const [chat] = vi.mocked(announceAgentChat).mock.lastCall!
  expect(chat.agentId).toBe("agent-aster")
  for (const part of [
    "danas-mac",
    "http://100.64.0.7:4180/mcp",
    "http://100.64.0.7:4180/connect",
    "one-time-code",
  ])
    expect(chat.text).toContain(`\`${part}\``)
  expect(within(choose).queryByRole("option", { name: "Aster" })).toBeNull()

  await user.click(screen.getByRole("button", { name: words.agents.cancel }))
  await waitFor(() =>
    expect(screen.queryByText(words.agents.connecting)).toBeNull()
  )
  expect(
    shell.calls.find(
      ({ command }) => command === SHELL_COMMANDS.macAccessDisconnect
    )?.args
  ).toEqual({ id: "agent-aster", chat: false })
  expect(announceAgentChat).toHaveBeenCalledOnce()
})

it("shows which agents connected, from where, and lets each go", async () => {
  const user = userEvent.setup()
  const agent = { machine: "anakin", usedAt: null }
  settingsWindow({
    initialTab: "computer",
    shell: fakeShell({
      macAccess: {
        enabled: true,
        agents: [
          { ...agent, id: "gone", name: "Old Agent", state: "connected" },
          { ...agent, id: "agent-aster", name: "Was Aster", state: "using" },
        ],
      },
    }),
  })
  const words = en.nativeApp.macAccess.agents
  expect(await screen.findByText(/^Connected from .*anakin/u)).toBeVisible()
  expect(screen.getByText(/^Can use this Mac now.*anakin/u)).toBeVisible()
  expect(screen.queryByText(words.none)).toBeNull()
  // A connected agent needs no Fix, and can still be sent the setup again.
  expect(screen.queryByRole("button", { name: words.fix })).toBeNull()
  // The name the workspace shows now, not the one it connected with.
  const choose = screen.getByRole("combobox", { name: words.add })
  await waitFor(() => expect(choose).toBeEnabled())
  await user.selectOptions(choose, "Aster")
  await user.click(screen.getByRole("button", { name: words.connect }))
  expect(vi.mocked(announceAgentChat).mock.lastCall![0]).toMatchObject({
    agentId: "agent-aster",
    text: expect.stringContaining("one-time-code"),
  })
  await user.click(
    screen.getByRole("button", {
      name: words.disconnect,
      description: "Old Agent",
    })
  )
  await user.click(
    screen.getByRole("button", {
      name: words.disconnect,
      description: "Old Agent",
    })
  )
  await waitFor(() => expect(screen.queryByText("Old Agent")).toBeNull())
  expect(screen.getByText("Aster", { selector: "bdi" })).toBeVisible()
})

it("offers Fix while an agent has its key and never connected", async () => {
  const user = userEvent.setup()
  settingsWindow({
    initialTab: "computer",
    shell: fakeShell({
      macAccess: {
        enabled: true,
        agents: [
          {
            id: "agent-aster",
            name: "Aster",
            state: "disconnected",
            machine: "anakin",
            usedAt: null,
          },
        ],
      },
    }),
  })
  const words = en.nativeApp.macAccess.agents
  expect(await screen.findByText(words.disconnected)).toBeVisible()
  await user.click(screen.getByRole("button", { name: words.fix }))
  await waitFor(() =>
    expect(vi.mocked(announceAgentChat).mock.lastCall?.[0]).toMatchObject({
      agentId: "agent-aster",
      text: expect.stringContaining("one-time-code"),
    })
  )
})

it("cancels an agent's key, then has it remove this Mac in a chat", async () => {
  const user = userEvent.setup()
  const { shell } = settingsWindow({
    initialTab: "computer",
    shell: fakeShell({
      macAccess: {
        enabled: true,
        url: null,
        agents: [
          {
            id: "agent-aster",
            name: "Aster",
            state: "connected",
            machine: "anakin",
            usedAt: null,
          },
        ],
      },
    }),
  })
  await user.click(
    await screen.findByRole("button", {
      name: en.nativeApp.macAccess.agents.disconnect,
    })
  )
  const words = en.nativeApp.macAccess.agents
  const cancelled = () =>
    shell.calls.filter(
      ({ command }) => command === SHELL_COMMANDS.macAccessDisconnect
    )
  // It asks first, and Cancel keeps the agent.
  expect(screen.getByText(words.disconnectConfirm)).toBeVisible()
  await user.click(screen.getByRole("button", { name: words.cancel }))
  expect(cancelled()).toEqual([])
  const disconnect = screen.getByRole("button", { name: words.disconnect })
  expect(disconnect).toHaveFocus()
  await user.click(disconnect)
  await user.click(screen.getByRole("button", { name: words.disconnect }))
  await waitFor(() => expect(announceAgentChat).toHaveBeenCalled())
  expect(
    shell.calls.find(
      ({ command }) => command === SHELL_COMMANDS.macAccessDisconnect
    )?.args
  ).toEqual({ id: "agent-aster", chat: true })
  const [chat] = vi.mocked(announceAgentChat).mock.lastCall!
  expect(chat.agentId).toBe("agent-aster")
  expect(chat.text).toContain("`danas-mac`")
  // Without Tailscale there is no address to name.
  expect(chat.text).not.toMatch(/Address|\{/u)
})

it("gets AOS what macOS must allow before it connects agents", async () => {
  const user = userEvent.setup()
  const { shell } = settingsWindow({
    initialTab: "computer",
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
  expect(screen.queryByText(words.agents.add)).toBeNull()

  // The answer is given in System Settings, so nothing here takes the focus.
  await user.click(allow)
  expect(
    await screen.findByText(words.agents.add, {}, { timeout: 3000 })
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
    initialTab: "computer",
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
    initialTab: "computer",
    shell: fakeShell({ macAccess: { enabled: true } }),
  })
  const words = en.nativeApp.macAccess
  // On with no agent connected is not ready yet, and says so.
  expect(await screen.findByText(words.agents.none)).toBeVisible()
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
    initialTab: "computer",
    shell: fakeShell({ macAccess: { enabled: true, url: null } }),
  })
  const words = en.nativeApp.macAccess
  expect(await screen.findByText(words.noTailscale)).toBeVisible()
  expect(screen.queryByText(words.agents.add)).toBeNull()
})

it("pairs no iPhone while an agent may use this Mac, and says why", async () => {
  settingsWindow({
    initialTab: "computer",
    shell: fakeShell({
      macAccess: {
        enabled: true,
        agents: [
          {
            id: "agent-aster",
            name: "Aster",
            state: "using",
            machine: "anakin",
            usedAt: null,
          },
        ],
      },
    }),
  })
  const words = en.nativeApp.macAccess.phones
  expect(await screen.findByText(words.inUse)).toBeVisible()
  expect(screen.getByRole("button", { name: words.start })).toBeDisabled()
})

it("pairs an iPhone with a code that goes once it was used, and removes it", async () => {
  const user = userEvent.setup()
  const { shell } = settingsWindow({
    initialTab: "computer",
    shell: fakeShell({ macAccess: { enabled: true } }),
  })
  const words = en.nativeApp.macAccess.phones
  await user.click(await screen.findByRole("button", { name: words.start }))
  expect(await screen.findByRole("img", { name: words.code })).toBeVisible()
  expect(
    await screen.findByText("Dana's iPhone", {}, { timeout: 2500 })
  ).toBeVisible()
  expect(screen.queryByRole("img", { name: words.code })).toBeNull()
  expect(
    screen.getByText("Dana's iPhone is paired with this Mac")
  ).toBeVisible()
  await user.click(screen.getByRole("button", { name: words.remove }))
  await waitFor(() => expect(screen.queryByText("Dana's iPhone")).toBeNull())
  expect(shell.calls.at(-1)).toEqual({
    command: SHELL_COMMANDS.macAccessUnpair,
    args: { id: "phone-1" },
  })
})

it("still removes an iPhone while agents may not ask for the Mac", async () => {
  const user = userEvent.setup()
  const phone = { id: "phone-1", name: "Dana's iPhone", paired: 1_798_000_000 }
  const { shell } = settingsWindow({
    initialTab: "computer",
    shell: fakeShell({ macAccess: { enabled: false, phones: [phone] } }),
  })
  const words = en.nativeApp.macAccess.phones
  await user.click(await screen.findByRole("button", { name: words.remove }))
  await waitFor(() => expect(screen.queryByText("Dana's iPhone")).toBeNull())
  expect(screen.queryByRole("button", { name: words.start })).toBeNull()
  expect(shell.calls.at(-1)?.command).toBe(SHELL_COMMANDS.macAccessUnpair)
})
