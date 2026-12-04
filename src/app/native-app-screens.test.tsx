import {
  act,
  cleanup,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it, vi } from "vitest"

import { createAppHost, setHostForTesting } from "@/host/host"
import { fakeShell, shellStatus } from "@/host/fake-shell.test-helpers"
import type { ConnectErrorCode } from "@/host"
import { en } from "@/lib/i18n/dictionaries/en"

import { useFakeClock } from "../../test/support/fake-clock"

import { AppUpdateSettings, useAppUpdate } from "./app-update"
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
  connect: (
    address: string
  ) => Promise<never | { origin: string; runtimeConfig: string }>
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
    const result = { origin: "https://gateway.example", runtimeConfig: "{}" }
    const { onConnected, field } = addressScreen(async () => result)

    await user.type(field, "https://gateway.example")
    await user.click(screen.getByRole("button", { name: copy.address.submit }))

    await vi.waitFor(() => expect(onConnected).toHaveBeenCalledWith(result))
    expect(screen.queryByRole("alert")).toBeNull()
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
