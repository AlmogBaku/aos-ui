import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it, vi } from "vitest"

import { createAppHost, setHostForTesting } from "@/host/host"
import { fakeShell, shellStatus } from "@/host/fake-shell.test-helpers"
import type {
  ConnectErrorCode,
  ConnectResult,
  TailnetServer,
  TailscaleStatus,
} from "@/host"
import type { ShellStatus } from "@/host/shell-contract"
import { en } from "@/lib/i18n/dictionaries/en"

import { useFakeClock } from "../../test/support/fake-clock"

import { AppUpdateSettings, useAppUpdate } from "./app-update"
import { Onboarding } from "./onboarding"
import { ServerAddressScreen } from "./server-address-screen"
import { ServerAddressSettings } from "./server-address-settings"
import { UpdateAppScreen } from "./update-app-screen"

afterEach(() => {
  cleanup()
  setHostForTesting(undefined)
})

const copy = en.nativeApp
const CODES = Object.keys(copy.errors) as ConnectErrorCode[]

function addressScreen(
  connect: (address: string) => Promise<never | ConnectResult>
) {
  const onConnected = vi.fn()
  render(
    <ServerAddressScreen
      locale="en"
      dictionary={en}
      connect={connect}
      onConnected={onConnected}
    />
  )
  return { onConnected, field: screen.getByLabelText(copy.address.label) }
}

describe("the server address screen", () => {
  it("gives every refusal its own message", () => {
    expect(new Set(CODES.map((code) => copy.errors[code])).size).toBe(
      CODES.length
    )
  })

  // Every code reaches the screen the same way (`copy.errors[error.code]`);
  // `_EveryCode` in server-address-screen.tsx proves each has its message.
  it("says why the shell refused, keeps the address, and connects nothing", async () => {
    const user = userEvent.setup()
    const connect = vi.fn(async () => {
      throw { code: "wrong_host", detail: "synthetic detail" }
    })
    const { onConnected, field } = addressScreen(connect)

    await user.type(field, " https://gateway.example ")
    await user.click(screen.getByRole("button", { name: copy.address.submit }))

    expect(await screen.findByRole("alert")).toHaveTextContent(
      copy.errors.wrong_host
    )
    expect(screen.getByRole("alert")).toHaveTextContent("synthetic detail")
    expect(connect).toHaveBeenCalledWith("https://gateway.example")
    expect(onConnected).not.toHaveBeenCalled()
    expect(field).toHaveValue(" https://gateway.example ")
    expect(field).toHaveAttribute("aria-invalid", "true")
  })

  it("names the gateway setting to change when the gateway refuses the host", () => {
    expect(copy.errors.wrong_host).toContain("publicOrigin")
    expect(copy.errors.wrong_host).toContain("allowedOrigins")
  })

  it("hands on what the shell stored once it accepted the address", async () => {
    const user = userEvent.setup()
    const result: ConnectResult = {
      origin: "https://gateway.example",
      runtimeConfig: "{}",
      mode: "address",
      proxyUrl: null,
    }
    const { onConnected, field } = addressScreen(async () => result)

    await user.type(field, "https://gateway.example")
    await user.click(screen.getByRole("button", { name: copy.address.submit }))

    await vi.waitFor(() => expect(onConnected).toHaveBeenCalledWith(result))
    expect(screen.queryByRole("alert")).toBeNull()
  })
})

const onboardingCopy = copy.onboarding

const server = (name: string, tagged: boolean): TailnetServer => ({
  name: `${name}.tail1234.ts.net`,
  hostName: name,
  tagged,
  os: "linux",
})

const running = (servers: TailnetServer[]): TailscaleStatus => ({
  signIn: "running",
  signInUrl: null,
  login: "dana@example.com",
  servers,
})

const CONNECTED: ConnectResult = {
  origin: "https://aos.tail1234.ts.net",
  runtimeConfig: "{}",
  mode: "tailscale",
  proxyUrl: null,
}

/** Onboarding on a fresh app with no address stored. */
function onboarding(
  status: Partial<ShellStatus>,
  shellOptions: Parameters<typeof fakeShell>[0] = {}
) {
  const launch = shellStatus({ storedOrigin: null, mode: null, ...status })
  const shell = fakeShell({ status: launch, ...shellOptions })
  const onConnected = vi.fn()
  render(
    <Onboarding
      locale="en"
      dictionary={en}
      host={createAppHost(shell.bridge, launch)}
      onConnected={onConnected}
      pollInterval={100}
    />
  )
  const commands = () => shell.calls.map(({ command }) => command)
  return { shell, onConnected, commands }
}

const radios = () => screen.getAllByRole("radio")
const choose = (name: string) => {
  fireEvent.click(screen.getByRole("radio", { name }))
  fireEvent.click(screen.getByRole("button", { name: onboardingCopy.continue }))
}

describe("onboarding", () => {
  const ways = onboardingCopy.choices

  it.each([
    { deviceTailscale: false, names: [ways.tailscale, ways.address] },
    {
      deviceTailscale: true,
      names: [ways.device, ways.otherTailnet, ways.address],
    },
  ])(
    "offers $names.length ways in when the device's own Tailscale is $deviceTailscale",
    ({ deviceTailscale, names }) => {
      onboarding({ deviceTailscale })
      expect(radios()).toHaveLength(names.length)
      names.forEach((name, index) =>
        expect(radios()[index]).toHaveAccessibleName(name)
      )
      expect(radios()[0]).toBeChecked()
    }
  )

  it("follows the built-in node from starting through sign-in and approval to its servers", async () => {
    const clock = useFakeClock()
    const signInUrl = "https://login.tailscale.example/a/synthetic"
    let answer: TailscaleStatus = {
      signIn: "starting",
      signInUrl: null,
      login: null,
      servers: [],
    }
    const { shell, commands } = onboarding({}, { tailscale: () => answer })
    const heading = () => screen.getByRole("heading", { level: 1 })

    choose(ways.tailscale)
    await act(() => clock.advance(0))
    expect(heading()).toHaveTextContent(onboardingCopy.signIn.startingTitle)
    expect(screen.getByRole("status")).toHaveTextContent(
      onboardingCopy.signIn.starting
    )

    answer = { ...answer, signIn: "needs_login", signInUrl }
    await act(() => clock.advance(100))
    expect(heading()).toHaveTextContent(onboardingCopy.signIn.title)
    await act(() => clock.advance(100))
    expect(shell.openedUrls, "the sign-in page opens once").toEqual([signInUrl])

    answer = { ...answer, signIn: "needs_approval", signInUrl: null }
    await act(() => clock.advance(100))
    expect(heading()).toHaveTextContent(onboardingCopy.signIn.approvalTitle)

    answer = running([server("aos", true)])
    await act(() => clock.advance(100))
    expect(heading()).toHaveTextContent(onboardingCopy.servers.title)
    expect(screen.getByText(/Signed in to Tailscale as/u)).toHaveTextContent(
      "dana@example.com"
    )
    const reads = commands().length
    await act(() => clock.advance(1000))
    expect(commands(), "no reading once it runs").toHaveLength(reads)
  })

  it("says Tailscale could not start, and tries again on request", async () => {
    let fail = true
    const { commands } = onboarding(
      {},
      {
        tailscale: () => {
          if (fail) throw { code: "shell_error", detail: "synthetic detail" }
          return running([])
        },
      }
    )

    choose(ways.tailscale)
    const alert = await screen.findByRole("alert")
    expect(alert).toHaveTextContent(onboardingCopy.signIn.failedBody)
    expect(alert).toHaveTextContent("synthetic detail")

    fail = false
    fireEvent.click(
      screen.getByRole("button", { name: onboardingCopy.signIn.retry })
    )
    expect(
      await screen.findByRole("heading", { name: onboardingCopy.servers.title })
    ).toBeVisible()
    expect(commands()).toEqual(["tailscale_start", "tailscale_start"])
  })

  it("lists tagged gateways first, then the other nodes, then a typed address, and connects the pick", async () => {
    const user = userEvent.setup()
    const connect = vi.fn(async () => CONNECTED)
    const { onConnected } = onboarding(
      {},
      {
        connect,
        tailscale: running([
          server("build-box", false),
          server("aos", true),
          server("aos-staging", true),
        ]),
      }
    )

    choose(ways.tailscale)
    await screen.findByRole("heading", { name: onboardingCopy.servers.title })
    expect(radios().map((radio) => radio.textContent)).toEqual([
      expect.stringContaining("aos.tail1234.ts.net"),
      expect.stringContaining("aos-staging.tail1234.ts.net"),
    ])
    expect(radios()[0]).toBeChecked()

    await user.click(screen.getByRole("button", { name: /^Other devices/u }))
    await user.click(
      screen.getByRole("button", { name: onboardingCopy.servers.typeAddress })
    )
    const all = radios()
    expect(all.at(-1)).toHaveTextContent("build-box.tail1234.ts.net")
    expect(all).toHaveLength(3)
    const field = screen.getByLabelText(copy.address.label)
    expect(
      all.at(-1)!.compareDocumentPosition(field) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()

    await user.click(all[1]!)
    await user.click(
      screen.getByRole("button", { name: onboardingCopy.servers.connect })
    )
    expect(connect).toHaveBeenCalledWith(
      "https://aos-staging.tail1234.ts.net",
      "tailscale"
    )
    await vi.waitFor(() => expect(onConnected).toHaveBeenCalledWith(CONNECTED))
  })

  it.each([
    { code: "no_identity", device: false },
    { code: "not_operator", device: true },
  ] as const)(
    "says $code and what to do next, offering another tailnet only after the device's own connection failed",
    async ({ code, device }) => {
      const user = userEvent.setup()
      const connect = vi.fn(async () => {
        throw { code, detail: "synthetic detail" }
      })
      const { commands } = onboarding(
        { deviceTailscale: device },
        { connect, tailscale: running([server("aos", true)]) }
      )

      choose(device ? ways.device : ways.tailscale)
      await user.click(
        await screen.findByRole("button", {
          name: onboardingCopy.servers.connect,
        })
      )
      expect(await screen.findByRole("alert")).toHaveTextContent(
        copy.errors[code]
      )
      expect(connect).toHaveBeenCalledWith(
        "https://aos.tail1234.ts.net",
        device ? "device" : "tailscale"
      )
      const other = screen.queryByRole("button", { name: ways.otherTailnet })
      if (!device) {
        expect(other).toBeNull()
        return
      }
      await user.click(other!)
      await vi.waitFor(() => expect(commands()).toContain("tailscale_start"))
    }
  )

  it("asks for the gateway's name on iOS, where the device's servers cannot be listed", async () => {
    const user = userEvent.setup()
    const connect = vi.fn(async () => CONNECTED)
    const { commands } = onboarding(
      { os: "ios", deviceTailscale: true },
      { connect }
    )

    choose(ways.device)
    await user.type(
      screen.getByLabelText(onboardingCopy.servers.nameLabel),
      "aos.tail1234.ts.net"
    )
    await user.click(
      screen.getByRole("button", { name: onboardingCopy.servers.connect })
    )
    expect(connect).toHaveBeenCalledWith(
      "https://aos.tail1234.ts.net",
      "device"
    )
    expect(commands()).not.toContain("tailscale_device_servers")
  })
})

describe("the address in settings", () => {
  function settings(result: "restarting" | "restart_required") {
    const forget = vi.fn(async () => result)
    render(
      <ServerAddressSettings
        dictionary={en}
        origin="https://gateway.example"
        forget={forget}
      />
    )
    return forget
  }

  it("forgets the address only once confirmed", async () => {
    const user = userEvent.setup()
    const forget = settings("restarting")
    expect(screen.getByText(/https:\/\/gateway\.example/u)).toBeVisible()

    await user.click(screen.getByRole("button", { name: copy.settings.change }))
    await user.click(screen.getByRole("button", { name: copy.settings.cancel }))
    expect(forget).not.toHaveBeenCalled()

    await user.click(screen.getByRole("button", { name: copy.settings.change }))
    await user.click(
      screen.getByRole("button", { name: copy.settings.confirmAction })
    )
    expect(forget).toHaveBeenCalledOnce()
    expect(screen.queryByText(copy.settings.restartRequired)).toBeNull()
  })

  it("asks the operator to close and reopen the app where it cannot restart itself", async () => {
    const user = userEvent.setup()
    settings("restart_required")
    await user.click(screen.getByRole("button", { name: copy.settings.change }))
    await user.click(
      screen.getByRole("button", { name: copy.settings.confirmAction })
    )
    expect(await screen.findByRole("status")).toHaveTextContent(
      copy.settings.restartRequired
    )
    expect(
      screen.queryByRole("button", { name: copy.settings.change })
    ).toBeNull()
  })
})

describe("signing out of Tailscale in settings", () => {
  function signingOut(signOut = vi.fn(async () => undefined)) {
    const forget = vi.fn(async () => "restarting" as const)
    render(
      <ServerAddressSettings
        dictionary={en}
        origin="https://aos.tail1234.ts.net"
        forget={forget}
        mode="tailscale"
        login="dana@example.com"
        signOut={signOut}
      />
    )
    return { forget, signOut }
  }

  it("names the login, and signs out and forgets only once confirmed", async () => {
    const user = userEvent.setup()
    const { forget, signOut } = signingOut()
    expect(screen.getByText("Tailscale as dana@example.com")).toBeVisible()

    await user.click(
      screen.getByRole("button", { name: copy.settings.signOut })
    )
    expect(screen.getByText(copy.settings.signOutConfirm)).toBeVisible()
    await user.click(screen.getByRole("button", { name: copy.settings.cancel }))
    expect(signOut).not.toHaveBeenCalled()

    await user.click(
      screen.getByRole("button", { name: copy.settings.signOut })
    )
    await user.click(
      screen.getByRole("button", { name: copy.settings.signOutAction })
    )
    expect(signOut).toHaveBeenCalledOnce()
    expect(forget).toHaveBeenCalledOnce()
    expect(signOut.mock.invocationCallOrder[0]).toBeLessThan(
      forget.mock.invocationCallOrder[0]
    )
  })

  it("keeps the address when the sign-out fails", async () => {
    const user = userEvent.setup()
    const { forget } = signingOut(
      vi.fn(async () => {
        throw new Error("synthetic")
      })
    )
    await user.click(
      screen.getByRole("button", { name: copy.settings.signOut })
    )
    await user.click(
      screen.getByRole("button", { name: copy.settings.signOutAction })
    )
    expect(await screen.findByRole("alert")).toHaveTextContent(
      copy.settings.signOutFailed
    )
    expect(forget).not.toHaveBeenCalled()
  })

  it("offers no sign-out for an address reached without the built-in node", () => {
    render(
      <ServerAddressSettings
        dictionary={en}
        origin="https://agents.example.com"
        forget={vi.fn(async () => "restarting" as const)}
        mode="address"
        signOut={vi.fn(async () => undefined)}
      />
    )
    expect(
      screen.queryByRole("button", { name: copy.settings.signOut })
    ).toBeNull()
  })
})

describe("the version screen", () => {
  it("asks for an app update and names the app's version", () => {
    setHostForTesting(
      createAppHost(fakeShell().bridge, shellStatus({ appVersion: "1.2.3" }))
    )
    render(<UpdateAppScreen older="app" locale="en" dictionary={en} />)
    expect(
      screen.getByRole("heading", { name: copy.update.title })
    ).toBeVisible()
    expect(screen.getByRole("alert")).toHaveTextContent(copy.update.body)
    expect(screen.getByText("App version 1.2.3")).toBeVisible()
  })
})

describe("updating the app", () => {
  const available = { version: "0.2.0", state: "available" } as const

  it("offers the newer release on the Mac and installs it on a click", async () => {
    const shell = fakeShell({ update: available, automatic: false })
    setHostForTesting(createAppHost(shell.bridge, shellStatus()))
    render(<UpdateAppScreen older="app" locale="en" dictionary={en} />)

    await screen.findByText("Version 0.2.0 is available.")
    await userEvent.click(screen.getByRole("button", { name: "Update now" }))

    expect(shell.calls.map(({ command }) => command)).toEqual([
      "update_check",
      "update_install",
    ])
  })

  it("asks for the deployment to be updated, not the app, when the deployment is older", async () => {
    const shell = fakeShell({ update: available })
    setHostForTesting(createAppHost(shell.bridge, shellStatus()))
    render(<UpdateAppScreen older="deployment" locale="en" dictionary={en} />)

    expect(
      screen.getByRole("heading", { name: copy.update.deploymentTitle })
    ).toBeVisible()
    expect(screen.getByRole("alert")).toHaveTextContent(
      copy.update.deploymentBody
    )
    expect(screen.queryByRole("button", { name: "Update now" })).toBeNull()
    expect(shell.calls.map(({ command }) => command)).not.toContain(
      "update_check"
    )
  })

  it("says the app is the newest release when the shell found none", async () => {
    setHostForTesting(createAppHost(fakeShell().bridge, shellStatus()))
    render(<UpdateAppScreen older="app" locale="en" dictionary={en} />)

    await screen.findByText(copy.update.upToDate)
    expect(screen.queryByRole("button", { name: "Update now" })).toBeNull()
  })

  it("follows an install the shell runs by itself until it can restart into it", async () => {
    const clock = useFakeClock()
    const shell = fakeShell({
      update: { version: "0.2.0", state: "installing" },
      checks: [{ version: "0.2.0", state: "installed" }],
    })
    const updates = createAppHost(shell.bridge, shellStatus()).updates!
    const { result } = renderHook(() =>
      useAppUpdate(updates, { pollInterval: 100 })
    )
    const checks = () =>
      shell.calls.filter(({ command }) => command === "update_check").length

    await act(() => clock.advance(0))
    expect(result.current.state).toEqual({
      step: "installing",
      version: "0.2.0",
      percent: undefined,
    })
    await act(() => clock.advance(100))
    expect(result.current.state).toEqual({
      step: "installed",
      version: "0.2.0",
    })
    expect(checks()).toBe(2)
    await act(() => clock.advance(1000))
    expect(checks(), "no asking once installed").toBe(2)

    act(() => result.current.restart())
    await act(() => clock.advance(0))
    expect(shell.calls.at(-1)?.command).toBe("update_install")
  })

  it("updates automatically unless the switch in Settings is turned off", async () => {
    const shell = fakeShell({
      update: { version: "0.2.0", state: "installed" },
    })
    const updates = createAppHost(shell.bridge, shellStatus()).updates!
    render(
      <AppUpdateSettings updates={updates} dictionary={en} rowClassName="" />
    )

    const toggle = await screen.findByRole("switch", {
      name: copy.update.automatic,
    })
    await waitFor(() => expect(toggle).toBeChecked())
    expect(screen.getByRole("status")).toHaveTextContent(
      `Version 0.2.0 is installed. ${copy.update.restartsWhenIdle}`
    )

    await userEvent.click(toggle)
    expect(toggle).not.toBeChecked()
    expect(shell.calls.at(-1)).toMatchObject({
      command: "update_set_automatic",
      args: { automatic: false },
    })
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent(
        /^Version 0\.2\.0 is installed\.$/
      )
    )
    expect(
      screen.getByRole("button", { name: copy.update.restartNow })
    ).toBeVisible()
  })

  it("offers no update where the app cannot update itself", () => {
    const shell = fakeShell({ update: available })
    setHostForTesting(createAppHost(shell.bridge, shellStatus({ os: "ios" })))
    render(<UpdateAppScreen older="app" locale="en" dictionary={en} />)

    expect(screen.getByRole("alert")).toHaveTextContent(copy.update.body)
    expect(screen.queryByRole("button")).toBeNull()
    expect(shell.calls).toEqual([])
  })
})
