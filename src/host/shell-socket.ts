import type { WebSocketConstructor } from "@agentclientprotocol/sdk/experimental/ws-client"

import { SHELL_COMMANDS, type ShellSocketEvent } from "./shell-contract"
import type { ShellBridge } from "./shell-bridge"

const CONNECTING = 0
const OPEN = 1
const CLOSING = 2
const CLOSED = 3

/** No status code in the close frame, as a browser reports it. */
const NO_STATUS = 1005
/** The stream ended without a close frame, as a browser reports it. */
const ABNORMAL = 1006

/**
 * Whether `url` is a `wss:` address on the stored deployment's host and port.
 * A bug guard only: the shell's `socket_open` dials the stored address and
 * refuses any other, whatever the page asks.
 */
export function isDeploymentSocketUrl(url: string, origin: string): boolean {
  try {
    const socket = new URL(url)
    const deployment = new URL(origin)
    return (
      socket.protocol === "wss:" &&
      deployment.protocol === "https:" &&
      socket.host === deployment.host &&
      socket.username === "" &&
      socket.password === ""
    )
  } catch {
    return false
  }
}

function binaryData(base64: string) {
  const bytes = atob(base64)
  const data = new Uint8Array(bytes.length)
  for (let i = 0; i < bytes.length; i++) data[i] = bytes.charCodeAt(i)
  return data.buffer
}

/**
 * A `WebSocket`-shaped constructor whose sockets go through the shell's
 * `socket_open` / `socket_send` / `socket_close` commands, for the SDK's ACP
 * connection in the app. It behaves as a browser socket does where the SDK
 * looks: `open` once the upgrade completed, a `message` per text frame, and
 * one `close` whose `CloseEvent` carries the server's code unchanged (`1005`
 * when its close frame had none, `1006` when the stream ended without one or
 * the shell failed). Events the shell writes before `socket_open` resolves are
 * held and delivered right after `open`.
 */
export function shellSocketConstructor(
  bridge: ShellBridge,
  origin: string
): WebSocketConstructor {
  return class ShellSocket extends EventTarget {
    static readonly CONNECTING = CONNECTING
    static readonly OPEN = OPEN
    static readonly CLOSING = CLOSING
    static readonly CLOSED = CLOSED

    readonly url: string
    readyState = CONNECTING
    #id: number | undefined
    /** Events that arrived before the shell said the socket was open. */
    #early: ShellSocketEvent[] | undefined = []
    /** A close asked for before the socket opened. */
    #pendingClose: { code: number; reason: string } | undefined

    constructor(url: string) {
      super()
      if (!isDeploymentSocketUrl(url, origin))
        throw new DOMException(
          `Not a socket on the deployment: ${url}`,
          "SyntaxError"
        )
      this.url = url
      void this.#open()
    }

    async #open() {
      try {
        const channel = await bridge.channel<ShellSocketEvent>((event) =>
          this.#receive(event)
        )
        this.#id = await bridge.invoke<number>(SHELL_COMMANDS.socketOpen, {
          url: this.url,
          onEvent: channel,
        })
      } catch {
        this.#early = undefined
        this.#fail()
        return
      }
      if (this.readyState === CLOSED) return
      const early = this.#early ?? []
      this.#early = undefined
      this.readyState = OPEN
      this.dispatchEvent(new Event("open"))
      for (const event of early) this.#receive(event)
      if (this.#pendingClose) {
        const { code, reason } = this.#pendingClose
        this.#pendingClose = undefined
        this.close(code, reason)
      }
    }

    #receive(event: ShellSocketEvent) {
      if (this.#early) {
        this.#early.push(event)
        return
      }
      if (this.readyState === CLOSED) return
      switch (event.kind) {
        case "text":
          this.dispatchEvent(new MessageEvent("message", { data: event.data }))
          return
        case "binary":
          this.dispatchEvent(
            new MessageEvent("message", { data: binaryData(event.data) })
          )
          return
        case "close":
          this.#finish(event.code ?? NO_STATUS, event.reason ?? "", true)
          return
        case "error":
        case "ended":
          this.#fail()
      }
    }

    send(data: string) {
      if (this.readyState === CONNECTING)
        throw new DOMException(
          "The socket is not open yet",
          "InvalidStateError"
        )
      if (this.readyState !== OPEN || this.#id === undefined) return
      bridge
        .invoke(SHELL_COMMANDS.socketSend, { id: this.#id, text: data })
        .catch(() => this.#fail())
    }

    close(code = 1000, reason = "") {
      if (this.readyState === CLOSING || this.readyState === CLOSED) return
      if (this.readyState === CONNECTING || this.#id === undefined) {
        this.#pendingClose = { code, reason }
        return
      }
      this.readyState = CLOSING
      // The shell answers with the peer's close frame, or `ended`.
      bridge
        .invoke(SHELL_COMMANDS.socketClose, { id: this.#id, code, reason })
        .catch(() => this.#finish(code, reason, false))
    }

    #fail() {
      if (this.readyState === CLOSED) return
      this.dispatchEvent(new Event("error"))
      this.#finish(ABNORMAL, "", false)
    }

    #finish(code: number, reason: string, wasClean: boolean) {
      if (this.readyState === CLOSED) return
      this.readyState = CLOSED
      this.dispatchEvent(new CloseEvent("close", { code, reason, wasClean }))
    }
  }
}
