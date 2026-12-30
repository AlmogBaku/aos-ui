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
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest"

import { createAppHost, setHostForTesting, startAppHost } from "@/host/host"
import {
  DEPLOYMENT,
  fakeShell,
  shellStatus,
} from "@/host/fake-shell.test-helpers"
import type {
  ConnectErrorCode,
  ConnectResult,
  TailnetServer,
  TailscaleStatus,
} from "@/host"
import { SHELL_COMMANDS, type ShellStatus } from "@/host/shell-contract"
import { en } from "@/lib/i18n/dictionaries/en"

import { useFakeClock } from "../../test/support/fake-clock"

import { AppUpdateSettings, useAppUpdate } from "./app-update"
import { AppSignInWatch, NativeAppStart } from "./native-app"
import { Onboarding } from "./onboarding"
import { PhoneOnboarding } from "./onboarding-phone"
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

const server = (name: string, gateway: boolean): TailnetServer => ({
  name: `${name}.tail1234.ts.net`,
  hostName: name,
  gateway,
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
  const props = {
    locale: "en",
    dictionary: en,
    host: createAppHost(shell.bridge, launch),
    onConnected,
    pollInterval: 100,
  } as const
  render(
    launch.os === "ios" ? (
      <PhoneOnboarding {...props} leaving={false} onLeft={vi.fn()} />
    ) : (
      <Onboarding {...props} />
    )
  )
  const commands = () => shell.calls.map(({ command }) => command)
  return { shell, onConnected, commands }
}

const phone = onboardingCopy.phone
const tap = (name: string | RegExp) =>
  userEvent.setup().click(screen.getByRole("button", { name }))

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

  it.each([
    { sheet: true, browser: [] },
    { sheet: false, browser: ["https://login.tailscale.example/a/synthetic"] },
  ])(
    "on iOS shows the sign-in page in the in-app sheet (shown: $sheet), and closes it once past it",
    async ({ sheet, browser }) => {
      const clock = useFakeClock()
      let answer: TailscaleStatus = {
        signIn: "needs_login",
        signInUrl: "https://login.tailscale.example/a/synthetic",
        login: null,
        servers: [],
      }
      const { shell, commands } = onboarding(
        { os: "ios" },
        { tailscale: () => answer, signInSheet: sheet }
      )
      const sheetCommands = () =>
        commands().filter((command) => command.startsWith("tailscale_sign_in"))

      fireEvent.click(screen.getByRole("button", { name: phone.tailscale }))
      await act(() => clock.advance(100))
      expect(sheetCommands()).toEqual(["tailscale_sign_in_open"])
      expect(shell.openedUrls, "Safari only when no sheet showed").toEqual(
        browser
      )

      answer = { ...answer, signIn: "needs_approval", signInUrl: null }
      await act(() => clock.advance(100))
      expect(sheetCommands()).toEqual([
        "tailscale_sign_in_open",
        "tailscale_sign_in_close",
      ])
    }
  )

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

  it("lists gateways first, then the other nodes, then a typed address, and connects the pick", async () => {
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

  it("on iOS connects the server that is tapped, and says why when it cannot", async () => {
    let refused = true
    const connect = vi.fn(async () => {
      if (refused) throw { code: "no_identity", detail: "synthetic" }
      return CONNECTED
    })
    const { onConnected } = onboarding(
      { os: "ios" },
      {
        connect,
        tailscale: running([server("build-box", false), server("aos", true)]),
      }
    )

    await tap(phone.tailscale)
    await screen.findByRole("heading", { name: phone.foundTitle })
    expect(screen.queryByRole("button", { name: /^build-box/u })).toBeNull()

    await tap(/^aos/u)
    expect(await screen.findByRole("alert")).toHaveTextContent(
      copy.errors.no_identity
    )
    expect(onConnected).not.toHaveBeenCalled()

    refused = false
    await tap(/^aos/u)
    expect(connect).toHaveBeenLastCalledWith(
      "https://aos.tail1234.ts.net",
      "tailscale"
    )
    await vi.waitFor(() => expect(onConnected).toHaveBeenCalledWith(CONNECTED))
  })

  it("on iOS finds a server that came online after the first look", async () => {
    let servers: TailnetServer[] = []
    onboarding({ os: "ios" }, { tailscale: () => running(servers) })

    await tap(phone.tailscale)
    await screen.findByRole("heading", { name: phone.noneTitle })
    servers = [server("aos", true), server("aos-staging", true)]
    await tap(phone.lookAgain)

    await screen.findByRole("heading", { name: phone.chooseTitle })
    expect(screen.getByRole("button", { name: /^aos-staging/u })).toBeVisible()
  })

  it.each([
    { typed: "aos.tail1234.ts.net", deviceTailscale: true, mode: "device" },
    { typed: "aos.tail1234.ts.net", deviceTailscale: false, mode: "address" },
    { typed: "aos.example", deviceTailscale: true, mode: "address" },
  ])(
    "on iOS connects the typed $typed as $mode when the device's own Tailscale is $deviceTailscale",
    async ({ typed, deviceTailscale, mode }) => {
      const connect = vi.fn(async () => CONNECTED)
      onboarding({ os: "ios", deviceTailscale }, { connect })

      await tap(phone.address)
      await userEvent.setup().type(screen.getByRole("textbox"), typed)
      await tap(copy.address.submit)

      expect(connect).toHaveBeenCalledWith(`https://${typed}`, mode)
    }
  )
})

/** The launch's theme provider reads the system appearance. */
function stubSystemAppearance() {
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: false,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
  }))
  onTestFinished(() => {
    vi.unstubAllGlobals()
  })
}

describe("letting agents use this Mac, at the end of onboarding", () => {
  const words = copy.macAccess

  async function connectFirst(os: ShellStatus["os"]) {
    stubSystemAppearance()
    const shell = fakeShell({
      status: shellStatus({ os, storedOrigin: null, mode: null }),
      connect: async () => CONNECTED,
      macAccess: { permissions: { control: false, screen: false } },
    })
    const onReady = vi.fn()
    render(
      <NativeAppStart
        locale="en"
        dictionary={en}
        onReady={onReady}
        startHost={() => startAppHost(shell.bridge)}
      />
    )
    const user = userEvent.setup()
    if (os === "ios") {
      await screen.findByRole("heading", { name: phone.title })
      await tap(phone.address)
    } else {
      await user.click(
        await screen.findByRole("radio", {
          name: onboardingCopy.choices.address,
        })
      )
      await tap(onboardingCopy.continue)
    }
    await user.type(screen.getByRole("textbox"), CONNECTED.origin)
    await tap(copy.address.submit)
    return { user, onReady, shell }
  }

  it("gets both permissions, one after the other, then opens the workspace", async () => {
    const { user, onReady } = await connectFirst("macos")
    await user.click(
      await screen.findByRole("button", { name: words.onboarding.start })
    )
    const button = (description: string) =>
      screen.findByRole("button", { name: words.permit, description })
    expect(await button(words.screen)).toBeDisabled()
    await user.click(await button(words.control))
    await waitFor(
      async () => expect(await button(words.screen)).toBeEnabled(),
      { timeout: 3000 }
    )
    await user.click(await button(words.screen))
    const open = await screen.findByRole(
      "button",
      { name: words.onboarding.open },
      { timeout: 3000 }
    )
    expect(onReady).not.toHaveBeenCalled()
    await user.click(open)
    await waitFor(() => expect(onReady).toHaveBeenCalledOnce())
  })

  it("leaves it off when passed over", async () => {
    const { user, onReady, shell } = await connectFirst("macos")
    await user.click(
      await screen.findByRole("button", { name: words.onboarding.skip })
    )
    await waitFor(() => expect(onReady).toHaveBeenCalledOnce())
    expect(shell.calls.map(({ command }) => command)).not.toContain(
      SHELL_COMMANDS.macAccessSet
    )
  })

  it("opens the workspace though the window never runs the opening animation", async () => {
    const prototype = HTMLElement.prototype
    prototype.animate = () =>
      ({ finished: new Promise(() => undefined) }) as unknown as Animation
    onTestFinished(() => {
      Reflect.deleteProperty(prototype, "animate")
    })
    const { user, onReady } = await connectFirst("macos")
    await user.click(
      await screen.findByRole("button", { name: words.onboarding.skip })
    )
    expect(onReady).not.toHaveBeenCalled()
    await waitFor(() => expect(onReady).toHaveBeenCalledOnce(), {
      timeout: 2000,
    })
  })

  it("is not offered on iOS", async () => {
    const { onReady } = await connectFirst("ios")
    await waitFor(() => expect(onReady).toHaveBeenCalledOnce())
  })
})

describe("changing an unreachable address at launch", () => {
  /** The launch failure screen for the stored address, on `os`. */
  async function changeAtLaunch(
    os: ShellStatus["os"],
    shellOptions: Parameters<typeof fakeShell>[0] = {}
  ) {
    stubSystemAppearance()
    const forget = vi.fn(async () =>
      os === "ios" ? ("forgotten" as const) : ("restarting" as const)
    )
    const shell = fakeShell({
      status: shellStatus({
        os,
        runtimeConfig: null,
        launchError: { code: "unreachable", detail: "synthetic" },
      }),
      forget,
      ...shellOptions,
    })
    const onReady = vi.fn()
    render(
      <NativeAppStart
        locale="en"
        dictionary={en}
        onReady={onReady}
        startHost={() => startAppHost(shell.bridge)}
      />
    )
    fireEvent.click(
      await screen.findByRole("button", { name: copy.launch.change })
    )
    return { forget, onReady }
  }

  /** iOS onboarding's typed address, submitted. */
  async function connectTo(address: string) {
    await screen.findByRole("heading", { name: phone.title })
    await tap(phone.address)
    await userEvent.setup().type(screen.getByRole("textbox"), address)
    await tap(copy.address.submit)
  }

  it("on the Mac, forgets the address, which restarts the app", async () => {
    const { forget } = await changeAtLaunch("macos")
    await waitFor(() => expect(forget).toHaveBeenCalledOnce())
    expect(screen.getByRole("status")).toHaveTextContent(copy.launch.waiting)
  })

  it("on iOS, keeps the address, so the same server connects again in this run", async () => {
    const connect = vi.fn(async () => ({
      ...CONNECTED,
      origin: DEPLOYMENT,
      mode: "address" as const,
    }))
    const { forget, onReady } = await changeAtLaunch("ios", { connect })

    await connectTo(DEPLOYMENT)

    await waitFor(() => expect(onReady).toHaveBeenCalledOnce())
    expect(connect).toHaveBeenCalledWith(DEPLOYMENT, "address")
    expect(forget).not.toHaveBeenCalled()
  })

  it("on iOS, forgets the address once only a restart lets a pick connect", async () => {
    const connect = vi.fn(async () => {
      throw { code: "restart_required", detail: "synthetic" }
    })
    const { forget, onReady } = await changeAtLaunch("ios", { connect })

    await connectTo("https://other.example")

    expect(await screen.findByRole("alert")).toHaveTextContent(
      copy.errors.restart_required
    )
    expect(forget).toHaveBeenCalledOnce()
    expect(onReady).not.toHaveBeenCalled()
  })
})

describe("signing in to Tailscale again", () => {
  const again = copy.signInAgain
  const STORED = "https://aos.tail1234.ts.net"
  const signedOut: TailscaleStatus = {
    signIn: "needs_login",
    signInUrl: null,
    login: null,
    servers: [],
  }
  const heading = () => screen.getByRole("heading", { level: 1 })

  it("at launch, signs the removed device in again and continues with the stored server", async () => {
    stubSystemAppearance()
    const clock = useFakeClock()
    const signInUrl = "https://login.tailscale.example/a/synthetic"
    let answer = signedOut
    const connect = vi.fn(async () => ({ ...CONNECTED, origin: STORED }))
    const shell = fakeShell({
      status: shellStatus({
        storedOrigin: STORED,
        mode: "tailscale",
        runtimeConfig: null,
        launchError: { code: "tailscale_sign_in", detail: "synthetic" },
        signIn: "needs_login",
      }),
      tailscale: () => answer,
      connect,
    })
    const onReady = vi.fn()
    render(
      <NativeAppStart
        locale="en"
        dictionary={en}
        onReady={onReady}
        startHost={() => startAppHost(shell.bridge)}
      />
    )
    await act(() => clock.advance(0))
    expect(heading()).toHaveTextContent(again.title)
    expect(screen.getByText(STORED)).toBeVisible()
    expect(screen.getByRole("status")).toHaveTextContent(again.starting)

    answer = { ...signedOut, signInUrl }
    await act(() => clock.advance(2000))
    expect(shell.openedUrls, "nothing opens unasked").toEqual([])
    fireEvent.click(
      screen.getByRole("button", { name: onboardingCopy.signIn.open })
    )
    expect(shell.openedUrls).toEqual([signInUrl])

    answer = { ...signedOut, signIn: "needs_approval" }
    await act(() => clock.advance(2000))
    expect(heading()).toHaveTextContent(onboardingCopy.signIn.approvalTitle)
    expect(screen.getByRole("status")).toHaveTextContent(
      onboardingCopy.signIn.approvalWaiting
    )
    expect(connect).not.toHaveBeenCalled()

    answer = running([server("aos", true)])
    await act(() => clock.advance(2000))
    expect(connect).toHaveBeenCalledOnce()
    expect(connect).toHaveBeenCalledWith(STORED, "tailscale")
    // The configuration's parser loads on demand.
    await act(() => vi.dynamicImportSettled())
    expect(onReady).toHaveBeenCalledOnce()
    expect(
      screen.queryByRole("button", { name: copy.launch.change }),
      "no address change was needed"
    ).toBeNull()
  })

  it("covers the open workspace once the built-in node needs sign-in", async () => {
    const clock = useFakeClock()
    let signIn: ShellStatus["signIn"] = "running"
    const shell = fakeShell({
      status: () => shellStatus({ mode: "tailscale", signIn }),
      tailscale: signedOut,
    })
    setHostForTesting(
      createAppHost(shell.bridge, shellStatus({ mode: "tailscale" }))
    )
    render(<AppSignInWatch locale="en" dictionary={en} interval={100} />)

    await act(() => clock.advance(300))
    expect(screen.queryByRole("heading")).toBeNull()

    signIn = "needs_login"
    await act(() => clock.advance(100))
    expect(heading()).toHaveTextContent(again.title)
    expect(screen.getByRole("button", { name: again.useOther })).toBeVisible()
  })
})

describe("the address in settings", () => {
  function settings(result: "restarting" | "forgotten") {
    const forget = vi.fn(async () => result)
    const onForgotten = vi.fn()
    render(
      <ServerAddressSettings
        dictionary={en}
        origin="https://gateway.example"
        forget={forget}
        onForgotten={onForgotten}
      />
    )
    return { forget, onForgotten }
  }

  it("forgets the address only once confirmed", async () => {
    const user = userEvent.setup()
    const { forget, onForgotten } = settings("restarting")
    expect(screen.getByText(/https:\/\/gateway\.example/u)).toBeVisible()

    await user.click(screen.getByRole("button", { name: copy.settings.change }))
    await user.click(screen.getByRole("button", { name: copy.settings.cancel }))
    expect(forget).not.toHaveBeenCalled()

    await user.click(screen.getByRole("button", { name: copy.settings.change }))
    await user.click(
      screen.getByRole("button", { name: copy.settings.confirmAction })
    )
    expect(forget).toHaveBeenCalledOnce()
    // The app is restarting; the page is left to it.
    expect(onForgotten).not.toHaveBeenCalled()
  })

  it("goes to the address entry once the address is forgotten in this run", async () => {
    const user = userEvent.setup()
    const { onForgotten } = settings("forgotten")
    await user.click(screen.getByRole("button", { name: copy.settings.change }))
    await user.click(
      screen.getByRole("button", { name: copy.settings.confirmAction })
    )
    await waitFor(() => expect(onForgotten).toHaveBeenCalledOnce())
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

  it.each(["address", "device"] as const)(
    "offers no sign-out and no device name for an address reached through %s",
    (mode) => {
      render(
        <ServerAddressSettings
          dictionary={en}
          origin="https://agents.example.com"
          forget={vi.fn(async () => "restarting" as const)}
          mode={mode}
          signOut={vi.fn(async () => undefined)}
          tailscale={namingTailscale()}
        />
      )
      expect(
        screen.queryByRole("button", { name: copy.settings.signOut })
      ).toBeNull()
      expect(
        screen.queryByRole("textbox", { name: copy.settings.nodeName.label })
      ).toBeNull()
    }
  )
})

/** The built-in node's name: the default until set; `applied` as given. */
function namingTailscale(applied: "now" | "after_restart" = "now") {
  const defaultName = "danas-macbook-pro-aos-app"
  return {
    nodeName: vi.fn(async () => ({
      name: defaultName,
      defaultName,
      custom: false,
    })),
    setNodeName: vi.fn(async (name: string | null) => ({
      name: name ?? defaultName,
      defaultName,
      custom: name !== null,
      applied,
    })),
  }
}

describe("naming the device on Tailscale in settings", () => {
  function naming(tailscale = namingTailscale()) {
    render(
      <ServerAddressSettings
        dictionary={en}
        origin="https://aos.tail1234.ts.net"
        forget={vi.fn(async () => "restarting" as const)}
        mode="tailscale"
        tailscale={tailscale}
      />
    )
    return tailscale
  }
  const field = () =>
    screen.getByRole("textbox", { name: copy.settings.nodeName.label })

  it("refuses a name that is not one DNS label, and saves a valid one", async () => {
    const user = userEvent.setup()
    const tailscale = naming()
    await waitFor(() =>
      expect(field()).toHaveAttribute(
        "placeholder",
        "danas-macbook-pro-aos-app"
      )
    )

    for (const bad of ["dana mac", "-dana", "dana_mac", "a".repeat(64)]) {
      await user.clear(field())
      await user.type(field(), bad)
      expect(field()).toHaveAccessibleDescription(
        copy.settings.nodeName.invalid
      )
      expect(
        screen.getByRole("button", { name: copy.settings.nodeName.save })
      ).toBeDisabled()
    }
    expect(tailscale.setNodeName).not.toHaveBeenCalled()

    await user.clear(field())
    await user.type(field(), "Dana-Laptop{Enter}")
    expect(tailscale.setNodeName).toHaveBeenCalledWith("dana-laptop")
    expect(await screen.findByRole("status")).toHaveTextContent(
      copy.settings.nodeName.saved
    )
    expect(field()).toHaveAccessibleDescription(copy.settings.nodeName.hint)

    await user.click(
      screen.getByRole("button", { name: copy.settings.nodeName.reset })
    )
    expect(tailscale.setNodeName).toHaveBeenLastCalledWith(null)
    await waitFor(() => expect(field()).toHaveValue(""))
  })

  it("says the name applies after a restart when the running node could not take it", async () => {
    const user = userEvent.setup()
    naming(namingTailscale("after_restart"))
    await waitFor(() => expect(field()).toBeEnabled())
    await user.type(field(), "dana-laptop")
    await user.click(
      screen.getByRole("button", { name: copy.settings.nodeName.save })
    )
    expect(await screen.findByRole("status")).toHaveTextContent(
      copy.settings.nodeName.afterRestart
    )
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
