import type {
  AgentApp,
  AnyMessage,
} from "@agentclientprotocol/sdk/experimental/v2/unstable"

import type {
  ConnectError,
  ConnectResult,
  ShellSocketEvent,
  ShellStatus,
  MacAccessHours,
  MacPermission,
  ShellMacAccess,
  ShellMacQuestion,
  ShellUpdate,
  ShellUpdateStatus,
  ShellUpdateEvent,
  ConnectionMode,
  TailscaleNodeName,
  TailscaleStatus,
} from "./shell-contract"
import {
  NOTIFICATION_COMMANDS,
  NOTIFICATION_EVENTS,
  NOTIFICATION_PLUGIN,
  SHELL_COMMANDS,
} from "./shell-contract"
import type { ShellArgs, ShellBridge } from "./shell-bridge"

export const DEPLOYMENT = "https://gateway.example"

type FakeChannel = { deliver: (event: ShellSocketEvent) => void }

/** One socket the fake shell opened, piped to its own in-process agent. */
export type FakeShellSocket = {
  url: string
  /** The text frames the page sent, in order. */
  sent: string[]
  /** The peer closes with `code`, as the shell reports a close frame. */
  closeFromServer(code: number | null, reason?: string | null): void
}

export function shellStatus(status: Partial<ShellStatus> = {}): ShellStatus {
  return {
    storedOrigin: DEPLOYMENT,
    runtimeConfig: JSON.stringify({ mode: "aos" }),
    launchError: null,
    os: "macos",
    appVersion: "0.0.1",
    mode: "address",
    signIn: "off",
    login: null,
    deviceTailscale: false,
    proxyUrl: null,
    apnsEnvironment: "sandbox",
    ...status,
  }
}

/**
 * A stand-in for the native shell (`src-tauri`), as `ShellBridge` sees it:
 * it records every command and plugin call, answers `connect` with
 * `connect`, and pipes each `socket_open` to a fresh `agent()` app, writing
 * what the agent sends to the socket's channel as text events.
 */
export function fakeShell({
  status = shellStatus(),
  agent,
  connect = async () => {
    throw { code: "unreachable", detail: "synthetic" } satisfies ConnectError
  },
  forget = async () => "restarting" as const,
  saved = true,
  fetch = async () => new Response("synthetic file"),
  update = null,
  automatic = true,
  macAccess = {},
  macQuestions = [],
  macRefuses,
  macAllows = true,
  checks = [],
  signInSheet = true,
  tailscale = {
    signIn: "off",
    signInUrl: null,
    login: null,
    servers: [],
  },
  notifications = {
    granted: null,
    requested: "granted",
    token: "ab".repeat(32),
  },
}: {
  /** What `shell_status` answers; a function answers each read afresh. */
  status?: ShellStatus | (() => ShellStatus)
  agent?: () => AgentApp
  connect?: (address: string, mode: ConnectionMode) => Promise<ConnectResult>
  forget?: () => Promise<"restarting" | "forgotten">
  saved?: boolean
  fetch?: (input: string, init?: RequestInit) => Promise<Response>
  /**
   * The release `update_check` answers; `update_install` reports a 3-byte
   * download.
   */
  update?: ShellUpdate | null
  /** Whether updates start automatic; `update_set_automatic` changes it. */
  automatic?: boolean
  /** What `mac_access_status` answers; `mac_access_set` changes `enabled`. */
  macAccess?: Partial<ShellMacAccess>
  /** iOS: what agents ask of the paired Macs. */
  macQuestions?: ShellMacQuestion[]
  /** iOS: why pairing with a Mac fails. */
  macRefuses?: string
  /** Whether the person allows what macOS asks, as soon as it asks. */
  macAllows?: boolean
  /** Releases later checks answer in turn, after `update`; the last repeats. */
  checks?: Array<ShellUpdate | null>
  /** What `tailscale_sign_in_open` answers: whether the sheet showed. */
  signInSheet?: boolean
  /**
   * What every `tailscale_*` command answers, or the answer to each command
   * by name; a thrown error rejects it.
   */
  tailscale?:
    | TailscaleStatus
    | ((command: string) => TailscaleStatus | Promise<TailscaleStatus>)
  /**
   * The notifications plugin: what `is_permission_granted` answers (null
   * while the OS has not asked), what `request_permission` answers, and the
   * device token `register_for_push_notifications` answers.
   */
  notifications?: {
    granted: boolean | null
    requested: string
    token: string
  }
} = {}) {
  let isAutomatic = automatic
  let mac: ShellMacAccess = {
    enabled: false,
    name: "danas-mac",
    url: "http://100.64.0.7:4180/mcp",
    agents: [],
    phones: [],
    permissions: { control: true, screen: true },
    hours: 4,
    ...macAccess,
  }
  let nodeName: TailscaleNodeName = {
    name: "dana-mac-aos-app",
    defaultName: "dana-mac-aos-app",
    custom: false,
  }
  const answers = [update, ...checks]
  const updateStatus = (): ShellUpdateStatus => ({
    automatic: isAutomatic,
    update: (answers.length > 1 ? answers.shift() : answers[0]) ?? null,
  })
  const calls: Array<{
    command: string
    args?: ShellArgs
    headers?: Record<string, string>
  }> = []
  const fetches: Array<{ url: string; init?: RequestInit }> = []
  const opened: string[] = []
  const openedUrls: string[] = []
  const sockets: FakeShellSocket[] = []
  const pluginListeners = new Map<string, Set<(payload: unknown) => void>>()
  const pipes = new Map<
    number,
    { writer: WritableStreamDefaultWriter<AnyMessage>; channel: FakeChannel }
  >()
  const links: {
    current: string[] | null
    reads: Promise<string[] | null>[]
    listeners: Set<(urls: string[]) => void>
  } = {
    current: null,
    reads: [],
    listeners: new Set(),
  }

  function openSocket(url: string, channel: FakeChannel) {
    const id = sockets.length + 1
    const socket: FakeShellSocket = {
      url,
      sent: [],
      closeFromServer: (code, reason = "") =>
        channel.deliver({ kind: "close", code, reason }),
    }
    sockets.push(socket)
    const app = agent?.()
    if (app) {
      const inbound = new TransformStream<AnyMessage, AnyMessage>()
      const outbound = new TransformStream<AnyMessage, AnyMessage>()
      app.connect({ readable: inbound.readable, writable: outbound.writable })
      pipes.set(id, { writer: inbound.writable.getWriter(), channel })
      void (async () => {
        const reader = outbound.readable.getReader()
        for (;;) {
          const next = await reader.read().catch(() => undefined)
          if (!next || next.done) return
          channel.deliver({ kind: "text", data: JSON.stringify(next.value) })
        }
      })()
    }
    return id
  }

  const bridge: ShellBridge = {
    async invoke<T>(
      command: string,
      args?: ShellArgs,
      options?: { headers: Record<string, string> }
    ): Promise<T> {
      calls.push({ command, args, headers: options?.headers })
      const named = (args ?? {}) as Record<string, unknown>
      switch (command) {
        case SHELL_COMMANDS.status:
          return (typeof status === "function" ? status() : status) as T
        case SHELL_COMMANDS.connect:
          return (await connect(
            String(named.address),
            named.mode as ConnectionMode
          )) as T
        case SHELL_COMMANDS.forget:
          return (await forget()) as T
        case SHELL_COMMANDS.socketOpen:
          opened.push(String(named.url))
          return openSocket(
            String(named.url),
            named.onEvent as FakeChannel
          ) as T
        case SHELL_COMMANDS.socketSend: {
          const id = Number(named.id)
          const text = String(named.text)
          sockets[id - 1]?.sent.push(text)
          await pipes.get(id)?.writer.write(JSON.parse(text) as AnyMessage)
          return undefined as T
        }
        case SHELL_COMMANDS.socketClose: {
          const pipe = pipes.get(Number(named.id))
          pipe?.channel.deliver({
            kind: "close",
            code: (named.code as number | null) ?? null,
            reason: (named.reason as string | null) ?? null,
          })
          return undefined as T
        }
        case SHELL_COMMANDS.saveFile:
          return saved as T
        case SHELL_COMMANDS.updateCheck:
          return updateStatus() as T
        case SHELL_COMMANDS.updateSetAutomatic:
          isAutomatic = named.automatic as boolean
          return { automatic: isAutomatic, update: answers[0] ?? null } as T
        case SHELL_COMMANDS.macAccessSet:
          mac = { ...mac, enabled: named.enabled as boolean }
          return mac as T
        case SHELL_COMMANDS.macAccessSetHours:
          mac = { ...mac, hours: named.hours as MacAccessHours }
          return mac as T
        case SHELL_COMMANDS.macAccessPermit:
          if (!macAllows) return undefined as T
          mac = {
            ...mac,
            permissions: {
              ...mac.permissions,
              [named.permission as MacPermission]: true,
            },
          }
          return undefined as T
        case SHELL_COMMANDS.macAccessInvite:
          mac = {
            ...mac,
            agents: [
              ...mac.agents.filter(({ id }) => id !== named.id),
              {
                id: named.id as string,
                name: named.name as string,
                state: "connecting",
                machine: null,
                usedAt: null,
              },
            ],
          }
          return {
            connect: "http://100.64.0.7:4180/connect",
            code: "one-time-code",
          } as T
        case SHELL_COMMANDS.macAccessDisconnect:
          mac = {
            ...mac,
            agents: mac.agents.filter(({ id }) => id !== named.id),
          }
          return mac as T
        case SHELL_COMMANDS.macAccessPair:
          // The iPhone scans it at once.
          mac = {
            ...mac,
            phones: [
              ...mac.phones,
              { id: "phone-1", name: "Dana's iPhone", paired: 1_798_000_000 },
            ],
          }
          return "aos://pair-mac/?code=one-time-code" as T
        case SHELL_COMMANDS.macAccessUnpair:
          mac = {
            ...mac,
            phones: mac.phones.filter(({ id }) => id !== named.id),
          }
          return mac as T
        case SHELL_COMMANDS.macAccessStatus:
          return mac as T
        case SHELL_COMMANDS.approvalsQuestions:
          return macQuestions as T
        case SHELL_COMMANDS.approvalsAnswer:
          macQuestions = macQuestions.filter(({ id }) => id !== named.question)
          return undefined as T
        case SHELL_COMMANDS.approvalsPair:
          if (macRefuses) throw macRefuses
          return [{ id: "mac-1", name: "Studio", state: "ready" }] as T
        case SHELL_COMMANDS.tailscaleStart:
        case SHELL_COMMANDS.tailscaleStatus:
        case SHELL_COMMANDS.tailscaleDeviceServers:
        case SHELL_COMMANDS.tailscaleSignOut:
          return (
            typeof tailscale === "function"
              ? await tailscale(command)
              : tailscale
          ) as T
        case SHELL_COMMANDS.tailscaleSignInOpen:
          return signInSheet as T
        case SHELL_COMMANDS.tailscaleSignInClose:
          return undefined as T
        case SHELL_COMMANDS.tailscaleNodeName:
          return nodeName as T
        case SHELL_COMMANDS.tailscaleSetNodeName: {
          const name = (named.name as string | null) || null
          nodeName = {
            name: name ?? nodeName.defaultName,
            defaultName: nodeName.defaultName,
            custom: name !== null,
          }
          return { ...nodeName, applied: "now" } as T
        }
        case NOTIFICATION_COMMANDS.permission:
          return notifications.granted as T
        case NOTIFICATION_COMMANDS.requestPermission:
          return notifications.requested as T
        case NOTIFICATION_COMMANDS.deviceToken:
          return notifications.token as T
        case NOTIFICATION_COMMANDS.tapListenerActive:
        case SHELL_COMMANDS.settingsOpen:
        case SHELL_COMMANDS.settingsClose:
          return undefined as T
        case SHELL_COMMANDS.updateInstall: {
          const channel = named.onEvent as {
            deliver: (event: ShellUpdateEvent) => void
          }
          channel.deliver({ kind: "started", contentLength: 3 })
          channel.deliver({ kind: "progress", chunkLength: 3 })
          channel.deliver({ kind: "finished" })
          return undefined as T
        }
      }
      throw new Error(`The fake shell has no command ${command}`)
    },
    channel: async <T>(onEvent: (message: T) => void) =>
      ({ deliver: onEvent as FakeChannel["deliver"] }) satisfies FakeChannel,
    async httpFetch(input, init) {
      fetches.push({ url: input, init })
      return fetch(input, init)
    },
    openUrl: async (url) => {
      openedUrls.push(url)
    },
    async pluginListener(plugin, event, handler) {
      const key = `${plugin}|${event}`
      const set = pluginListeners.get(key) ?? new Set()
      set.add(handler)
      pluginListeners.set(key, set)
      return () => set.delete(handler)
    },
    deepLinks: {
      current: () => {
        const read = Promise.resolve(links.current)
        links.reads.push(read)
        return read
      },
      listen: async (handler) => {
        links.listeners.add(handler)
        return () => links.listeners.delete(handler)
      },
    },
  }
  return {
    bridge,
    calls,
    fetches,
    opened,
    openedUrls,
    sockets,
    /** The links the app was launched with, read by `getCurrent`. */
    launchedWith(urls: string[] | null) {
      links.current = urls
    },
    /**
     * Settles once every read of the launch links so far has been answered
     * and whatever the host chained to it has run; resolves with the number
     * of reads.
     */
    async launchLinksRead() {
      return (await Promise.all(links.reads)).length
    },
    /**
     * The notifications plugin reports a tapped notification; returns how
     * many listeners heard it.
     */
    tapNotification(payload: unknown) {
      const set =
        pluginListeners.get(
          `${NOTIFICATION_PLUGIN}|${NOTIFICATION_EVENTS.tapped}`
        ) ?? new Set()
      for (const listener of set) listener(payload)
      return set.size
    },
    /** A link opened while the app runs; returns how many listeners heard it. */
    openLink(...urls: string[]) {
      for (const listener of links.listeners) listener(urls)
      return links.listeners.size
    },
  }
}
