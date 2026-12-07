import {
  agent,
  methods,
} from "@agentclientprotocol/sdk/experimental/v2/unstable"
import { createAcpConnection, acpSocketUrl } from "@harness-gw/sdk"
import {
  HGW_ACP_PATH,
  HGW_VERSION,
  HGW_META_KEY,
} from "@harness-gw/sdk/protocol"
import { afterEach, describe, expect, it, vi } from "vitest"

import { DEPLOYMENT, fakeShell, shellStatus } from "./fake-shell.test-helpers"
import {
  createAppHost,
  currentHost,
  isAppPage,
  saveFileHeaders,
  setHostForTesting,
  startAppHost,
} from "./host"
import { NOTIFICATION_COMMANDS } from "./shell-contract"
import { subscribeWireVersionMismatch } from "./wire-version"

afterEach(() => setHostForTesting(undefined))

/**
 * A gateway that answers the ACP handshake, and nothing else, speaking
 * `version` of the hgw extension (this build's, unless a test says otherwise).
 */
const PROXY = "http://127.0.0.1:49152"

const gatewayAgent = (version: string = HGW_VERSION) =>
  agent({ name: "fake-gateway" }).onRequest(methods.agent.initialize, () => ({
    protocolVersion: 2,
    info: { name: "harness-gw", version: "1" },
    _meta: {
      [HGW_META_KEY]: {
        version,
        role: "operator",
        extensions: {
          steer: true,
          rewind: true,
          composerPrefill: true,
          agents: true,
          invalidation: true,
          activity: true,
          readState: true,
          focus: true,
          guestProjection: false,
        },
      },
    },
  }))

describe("outside the app", () => {
  it("answers as the browser, for a page that is not the app's", () => {
    expect(isAppPage()).toBe(false)
    const host = currentHost()
    expect(host.kind).toBe("browser")
    expect(host.deploymentOrigin()).toBe(window.location.origin)
  })

  it.each([
    ["https://docs.example/page", true],
    ["http://docs.example/page", true],
    [`${window.location.origin}/agent/session`, false],
    ["/agent/session", false],
    ["mailto:someone@example.com", false],
    [undefined, false],
  ])(
    "treats %s as external: %s, as the browser always did",
    (href, external) => {
      expect(currentHost().isExternalLink(href)).toBe(external)
    }
  )

  it.each([
    [{ origin: "tauri://localhost" }, {}, true],
    [{ origin: "tauri://localhost" }, undefined, false],
    [{ origin: "https://gateway.example" }, {}, false],
    [{ origin: "tauri://evil" }, {}, false],
  ])(
    "knows the app's page only by its origin and the Tauri bridge (%o, %o)",
    (location, internals, app) => {
      const scope = {
        location,
        ...(internals ? { __TAURI_INTERNALS__: internals } : {}),
      } as unknown as typeof globalThis
      expect(isAppPage(scope)).toBe(app)
    }
  )
})

describe("the app host", () => {
  it("is what every caller gets once started", async () => {
    const shell = fakeShell()
    const host = await startAppHost(shell.bridge)
    expect(currentHost()).toBe(host)
    expect(host.deploymentOrigin()).toBe(DEPLOYMENT)
    expect(host.launch().runtimeConfig).toBe('{"mode":"aos"}')
  })

  it("sends every deployment request through the http plugin, on the stored origin, with no Origin", async () => {
    const shell = fakeShell()
    const host = createAppHost(shell.bridge, shellStatus())

    await host.fetcher()("/api/v1/runtime", {
      headers: { accept: "application/json" },
    })
    expect(shell.fetches).toHaveLength(1)
    const [{ url, init }] = shell.fetches
    expect(url).toBe(`${DEPLOYMENT}/api/v1/runtime`)
    const headers = new Headers(init?.headers)
    expect(headers.get("origin")).toBe("")
    expect(headers.get("accept")).toBe("application/json")
    expect(init).not.toHaveProperty("proxy")
  })

  it("sends deployment requests through the local proxy in the tailscale mode only", async () => {
    const shell = fakeShell()
    const tailnet = createAppHost(
      shell.bridge,
      shellStatus({ mode: "tailscale", proxyUrl: PROXY })
    )
    await tailnet.fetcher()("/api/v1/runtime")
    await tailnet.readDeploymentFile(`${DEPLOYMENT}/api/v1/files/a.txt`)
    expect(shell.fetches.map(({ init }) => init)).toEqual([
      expect.objectContaining({ proxy: { all: PROXY } }),
      expect.objectContaining({ proxy: { all: PROXY } }),
    ])
  })

  it.each(["no_identity", "not_operator"] as const)(
    "passes the gateway's %s refusal on as the shell gave it",
    async (code) => {
      const shell = fakeShell({
        connect: async () => {
          throw { code, detail: "synthetic" }
        },
      })
      const host = createAppHost(shell.bridge, shellStatus())
      await expect(host.connect(DEPLOYMENT, "tailscale")).rejects.toEqual({
        code,
        detail: "synthetic",
      })
    }
  )

  it("runs the built-in Tailscale node through the shell, and asks the device's Tailscale app on macOS only", async () => {
    const shell = fakeShell()
    const mac = createAppHost(shell.bridge, shellStatus())
    await mac.tailscale.start()
    await mac.tailscale.status()
    await mac.tailscale.deviceServers?.()
    await mac.tailscale.signOut()
    await mac.tailscale.nodeName()
    await expect(mac.tailscale.setNodeName("dana-laptop")).resolves.toEqual({
      name: "dana-laptop",
      defaultName: "dana-mac-aos-app",
      custom: true,
      applied: "now",
    })
    await mac.tailscale.setNodeName(null)
    expect(shell.calls.map(({ command, args }) => [command, args])).toEqual([
      ["tailscale_start", undefined],
      ["tailscale_status", undefined],
      ["tailscale_device_servers", undefined],
      ["tailscale_sign_out", undefined],
      ["tailscale_node_name", undefined],
      ["tailscale_set_node_name", { name: "dana-laptop" }],
      ["tailscale_set_node_name", { name: null }],
    ])
    const ios = createAppHost(shell.bridge, shellStatus({ os: "ios" }))
    expect(ios.tailscale.deviceServers).toBeUndefined()
  })

  it.each([
    "https://other.example/api/v1/runtime",
    "http://gateway.example/api/v1/runtime",
    "https://user@gateway.example/api/v1/runtime",
  ])("refuses a request to %s before it reaches the plugin", async (url) => {
    const shell = fakeShell()
    const host = createAppHost(shell.bridge, shellStatus())
    await expect(host.fetcher()(url)).rejects.toThrow(TypeError)
    expect(shell.fetches).toEqual([])
  })

  it("stores the address the shell accepted, and nothing when it refuses", async () => {
    const refusing = fakeShell({
      status: shellStatus({ storedOrigin: null, runtimeConfig: null }),
      connect: async () => {
        throw { code: "wrong_host", detail: "421" }
      },
    })
    const refused = createAppHost(
      refusing.bridge,
      shellStatus({ storedOrigin: null, runtimeConfig: null })
    )
    await expect(
      refused.connect("https://gateway.example", "address")
    ).rejects.toEqual({
      code: "wrong_host",
      detail: "421",
    })
    expect(refused.deploymentOrigin()).toBeNull()

    const accepting = fakeShell({
      connect: async (address) => ({
        origin: address,
        runtimeConfig: '{"mode":"aos"}',
        mode: "tailscale",
        proxyUrl: PROXY,
      }),
    })
    const host = createAppHost(
      accepting.bridge,
      shellStatus({ storedOrigin: null, runtimeConfig: null })
    )
    await host.connect(DEPLOYMENT, "tailscale")
    expect(host.deploymentOrigin()).toBe(DEPLOYMENT)
    expect(host.mode()).toBe("tailscale")
    expect(accepting.calls.at(-1)).toMatchObject({
      command: "connect",
      args: { address: DEPLOYMENT, mode: "tailscale" },
    })
    // A connect in the tailscale mode sends later requests through the proxy.
    await host.fetcher()("/api/v1/runtime")
    expect(accepting.fetches.at(-1)?.init).toMatchObject({
      proxy: { all: PROXY },
    })
  })

  it("reads a rejection that is no refusal of the shell's as shell_error", async () => {
    const shell = fakeShell({
      connect: async () => {
        throw "command connect not found"
      },
    })
    const host = createAppHost(shell.bridge, shellStatus())
    await expect(host.connect(DEPLOYMENT, "address")).rejects.toEqual({
      code: "shell_error",
      detail: "command connect not found",
    })
  })

  it("holds no address once forgotten, and connects a new one in the same run", async () => {
    const other = "https://other.example"
    const shell = fakeShell({
      forget: async () => "forgotten",
      connect: async (address) => ({
        origin: address,
        runtimeConfig: '{"mode":"aos"}',
        mode: "address",
        proxyUrl: null,
      }),
    })
    const host = createAppHost(shell.bridge, shellStatus())
    await expect(host.forget()).resolves.toBe("forgotten")
    expect(host.deploymentOrigin()).toBeNull()
    expect(host.launch()).toEqual({ runtimeConfig: null, launchError: null })
    expect(() => host.fetcher()).toThrow()

    await host.connect(other, "address")
    expect(host.deploymentOrigin()).toBe(other)
    expect(shell.calls.map(({ command }) => command)).toEqual([
      "forget_address",
      "connect",
    ])
  })
})

describe("the shell socket", () => {
  function connectionThroughShell(shell: ReturnType<typeof fakeShell>) {
    const host = createAppHost(shell.bridge, shellStatus())
    return createAcpConnection({
      url: acpSocketUrl(HGW_ACP_PATH, DEPLOYMENT),
      socketConstructor: host.socketConstructor(),
      clientInfo: { name: "aos-ui", version: "1" },
    })
  }

  it("carries the SDK's connection: it opens, and the handshake round-trips", async () => {
    const shell = fakeShell({ agent: gatewayAgent })
    const connection = connectionThroughShell(shell)
    connection.start()

    await vi.waitFor(() => expect(connection.status).toBe("ready"))
    expect(shell.opened).toEqual([`wss://gateway.example${HGW_ACP_PATH}`])
    // The page's initialize went out as text, and the agent's answer came
    // back as text: the status is ready only once both crossed the shell.
    expect(JSON.parse(shell.sockets[0]!.sent[0]!)).toMatchObject({
      method: "initialize",
    })
    connection.close()
  })

  it.each([
    [1008, "closed"],
    [1013, "capacity"],
    [1001, "reconnecting"],
  ] as const)(
    "hands the SDK the server's close code %i unchanged, which it answers with %s",
    async (code, status) => {
      const shell = fakeShell({ agent: gatewayAgent })
      const connection = connectionThroughShell(shell)
      connection.start()
      await vi.waitFor(() => expect(connection.status).toBe("ready"))

      // The first status the close leads to: a reconnect may pass quickly.
      const after: string[] = []
      connection.subscribeStatus((next) => after.push(next))
      shell.sockets[0]!.closeFromServer(code)
      await vi.waitFor(() => expect(after[0]).toBe(status))
      connection.close()
    }
  )

  it("reports a gateway on another hgw version as the mismatch, once", async () => {
    const shell = fakeShell({
      agent: () => gatewayAgent("2.0.0"),
    })
    const connection = connectionThroughShell(shell)
    const mismatch = vi.fn()
    subscribeWireVersionMismatch(connection, mismatch)
    connection.start()
    await expect(connection.initialized).rejects.toThrow()
    await vi.waitFor(() => expect(connection.status).toBe("closed"))
    expect(mismatch).toHaveBeenCalledTimes(1)
    expect(mismatch).toHaveBeenCalledWith("app")
    // Subscribing after the refusal still hears it.
    const late = vi.fn()
    subscribeWireVersionMismatch(connection, late)
    expect(late).toHaveBeenCalledTimes(1)
  })

  it("does not report an ordinary refusal as a mismatch", async () => {
    const shell = fakeShell({ agent: gatewayAgent })
    const connection = connectionThroughShell(shell)
    const mismatch = vi.fn()
    subscribeWireVersionMismatch(connection, mismatch)
    connection.start()
    await vi.waitFor(() => expect(connection.status).toBe("ready"))
    shell.sockets[0]!.closeFromServer(1008)
    await vi.waitFor(() => expect(connection.status).toBe("closed"))
    expect(mismatch).not.toHaveBeenCalled()
  })

  it("refuses to open a socket anywhere but the stored deployment", () => {
    const shell = fakeShell()
    const Socket = createAppHost(
      shell.bridge,
      shellStatus()
    ).socketConstructor()
    for (const url of [
      "wss://other.example/api/v1/acp",
      "ws://gateway.example/api/v1/acp",
      "wss://gateway.example:8443/api/v1/acp",
    ])
      expect(() => new Socket(url)).toThrow(/Not a socket on the deployment/u)
    expect(shell.opened).toEqual([])
  })
})

describe("native links and saves", () => {
  it("opens only https links in the system browser", () => {
    const shell = fakeShell()
    const host = createAppHost(shell.bridge, shellStatus())
    expect(host.openExternal("https://docs.example/page")).toBe(true)
    for (const url of [
      "http://docs.example/page",
      "javascript:alert(1)",
      "file:///etc/hosts",
      "aos:///agent/session",
      "not a url",
    ])
      expect(host.openExternal(url)).toBe(false)
    expect(shell.openedUrls).toEqual(["https://docs.example/page"])
  })

  it("checks and installs an update through the shell on macOS, with no arguments, and offers none on iOS", async () => {
    const shell = fakeShell({
      update: { version: "0.2.0", state: "available" },
    })
    const host = createAppHost(shell.bridge, shellStatus())

    await expect(host.updates?.check()).resolves.toEqual({
      automatic: true,
      update: { version: "0.2.0", state: "available" },
    })
    const events: unknown[] = []
    await host.updates?.install((event) => events.push(event))
    expect(events).toEqual([
      { kind: "started", contentLength: 3 },
      { kind: "progress", chunkLength: 3 },
      { kind: "finished" },
    ])
    await expect(host.updates?.setAutomatic(false)).resolves.toMatchObject({
      automatic: false,
    })
    expect(shell.calls.map(({ command }) => command)).toEqual([
      "update_check",
      "update_install",
      "update_set_automatic",
    ])
    expect(shell.calls[0]?.args).toBeUndefined()
    expect(Object.keys(shell.calls[1]?.args ?? {})).toEqual(["onEvent"])
    expect(shell.calls[2]?.args).toEqual({ automatic: false })

    expect(
      createAppHost(fakeShell().bridge, shellStatus({ os: "ios" })).updates
    ).toBeUndefined()
  })

  it("opens the settings window at a tab and closes it through the shell on macOS, and has none on iOS", async () => {
    const shell = fakeShell()
    const host = createAppHost(shell.bridge, shellStatus())

    await host.settingsWindow?.open("agents")
    await host.settingsWindow?.close()
    expect(shell.calls).toEqual([
      { command: "settings_open", args: { tab: "agents" } },
      { command: "settings_close" },
    ])

    expect(
      createAppHost(fakeShell().bridge, shellStatus({ os: "ios" }))
        .settingsWindow
    ).toBeUndefined()
  })

  it("saves a file only from the stored deployment, through the shell, under its encoded name", async () => {
    const shell = fakeShell()
    const host = createAppHost(shell.bridge, shellStatus())

    for (const address of [
      "https://other.example/api/v1/file",
      "http://gateway.example/api/v1/file",
      "data:text/plain,synthetic",
    ])
      await expect(host.saveDeploymentFile(address, "notes.txt")).resolves.toBe(
        false
      )
    expect(shell.fetches).toEqual([])
    expect(shell.calls).toEqual([])

    await expect(
      host.saveDeploymentFile(
        `${DEPLOYMENT}/api/v1/file?token=synthetic`,
        "סיכום.txt"
      )
    ).resolves.toBe(true)
    expect(shell.fetches.map(({ url }) => url)).toEqual([
      `${DEPLOYMENT}/api/v1/file?token=synthetic`,
    ])
    const [save] = shell.calls
    expect(save?.command).toBe("save_file")
    expect(new TextDecoder().decode(save?.args as Uint8Array)).toBe(
      "synthetic file"
    )
    expect(save?.headers).toEqual(saveFileHeaders("סיכום.txt"))
    expect(decodeURIComponent(save!.headers!["file-name"]!)).toBe("סיכום.txt")
  })

  it.each([
    [
      "while an address is stored",
      shellStatus(),
      [["/agent-1/session-1"], ["/agent-2/session-2"]],
    ],
    [
      "not at all while none is",
      shellStatus({ storedOrigin: null, runtimeConfig: null }),
      [],
    ],
  ])("follows custom-scheme links %s", async (_, status, followed) => {
    const shell = fakeShell({ status })
    shell.launchedWith(["aos:///agent-1/session-1"])
    const navigate = vi.fn()
    const stop = createAppHost(shell.bridge, status).listenForLinks(navigate)

    // Both links reach the host's handler in both rows; only what it does
    // with them differs.
    expect(await shell.launchLinksRead()).toBe(1)
    expect(
      shell.openLink(
        "aos://evil.example/agent-1/session-1",
        "aos:///agent-2/session-2"
      )
    ).toBe(1)
    expect(navigate.mock.calls).toEqual(followed)
    stop()
  })

  it("opens a tapped notification's Session as a link, and nothing a tap cannot name", async () => {
    const shell = fakeShell()
    const navigate = vi.fn()
    const stop = createAppHost(shell.bridge, shellStatus()).listenForLinks(
      navigate
    )
    await vi.waitFor(() =>
      expect(shell.calls.map(({ command }) => command)).toContain(
        NOTIFICATION_COMMANDS.tapListenerActive
      )
    )

    shell.tapNotification({
      id: -1,
      data: { category: "input", agentId: "agent-3", sessionId: "session-3" },
    })
    shell.tapNotification({ id: -1, data: { agentId: "agent-3" } })
    shell.tapNotification({ id: 7 })
    shell.tapNotification("not-a-tap")

    expect(navigate.mock.calls).toEqual([["/agent-3/session-3"]])
    stop()
    expect(
      shell.tapNotification({
        id: -1,
        data: { agentId: "agent-4", sessionId: "session-4" },
      })
    ).toBe(0)
  })

  it.each([
    [true, "granted"],
    [false, "denied"],
    [null, "default"],
  ] as const)(
    "reads the OS's notification permission %s as %s, without asking",
    async (granted, permission) => {
      const shell = fakeShell({
        notifications: { granted, requested: "prompt", token: "ab" },
      })
      const { notifications } = createAppHost(
        shell.bridge,
        shellStatus({ apnsEnvironment: "production" })
      )

      expect(await notifications.permission()).toBe(permission)
      expect(await notifications.requestPermission()).toBe("default")
      expect(notifications.environment).toBe("production")
    }
  )

  it("keeps link clicks in the app: https ones open outside, every other external one goes nowhere", () => {
    const shell = fakeShell()
    const stop = createAppHost(shell.bridge, shellStatus()).guardLinks(document)
    const click = (href: string, download = false) => {
      const anchor = document.createElement("a")
      anchor.href = href
      if (download) anchor.download = "file.txt"
      document.body.append(anchor)
      let prevented = false
      // Last in line: reads what the guard did, then stops jsdom navigating.
      window.addEventListener(
        "click",
        (event) => {
          prevented = event.defaultPrevented
          event.preventDefault()
        },
        { once: true }
      )
      anchor.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true })
      )
      anchor.remove()
      return prevented
    }

    expect(click("https://docs.example/page")).toBe(true)
    expect(click("http://docs.example/page")).toBe(true)
    expect(click("/agent-1/session-1")).toBe(false)
    expect(click("https://docs.example/file.txt", true)).toBe(false)
    expect(shell.openedUrls).toEqual(["https://docs.example/page"])
    stop()
    expect(click("https://docs.example/page")).toBe(false)
  })
})
