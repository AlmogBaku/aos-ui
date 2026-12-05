import { z } from "zod"

import {
  PushRegistrationSchema,
  type PushInfo,
  type PushLocale,
  type PushRegistration,
  type PushUnregistration,
} from "@harness-gw/sdk/protocol"
import { OPEN_ACK_MESSAGE_TYPE, OPEN_MESSAGE_TYPE } from "@/sw/open-messages"

import type { BrowserPermission, BrowserPreferences } from "./policy"

/**
 * This device's push subscription: what the deployment offers, what the
 * operator granted, and what the gateway currently holds. A browser registers
 * through Web Push; the native app registers its APNs device token. While the
 * gateway holds a working registration, push owns the OS alerts and no tab
 * raises its own.
 */

export type PushStatus =
  | "unsupported"
  | "insecure-context"
  | "not-configured"
  | "available"

/** The gateway REST surface push needs; the provider adapter implements it. */
export type PushClient = {
  pushInfo(): Promise<PushInfo>
  putPushSubscription(registration: PushRegistration): Promise<void>
  deletePushSubscription(device: PushUnregistration): Promise<void>
}

export type PushSubscriptionLike = {
  endpoint: string
  toJSON(): unknown
  unsubscribe(): Promise<boolean>
}

/** Injected by the browser boundary; the manager never touches the DOM. */
export type PushPlatform = {
  secureContext: boolean
  supported: boolean
  register(): Promise<void>
  getSubscription(): Promise<PushSubscriptionLike | null>
  /** Null until a registration is ready; called straight from the gesture. */
  subscribe(applicationServerKey: string): Promise<PushSubscriptionLike> | null
  /**
   * Bridges worker messages. `reply` answers the port the worker handed this
   * window, which is how a notification click learns a window took it.
   */
  subscribeMessages(
    listener: (data: unknown, reply?: (answer: unknown) => void) => void
  ): () => void
}

export type PushOpenTarget = { agentId: string; sessionId: string }

/**
 * The native app's push: its APNs device token and the APNs environment that
 * issued it. Injected by the app's composition, which reads it from the host
 * module; the manager never touches the shell. A tapped notification opens
 * its Session through the host's link handling, not through the manager.
 */
export type ApnsPushPlatform = {
  transport: "apns"
  environment: "sandbox" | "production"
  /**
   * The device token, once the OS granted notifications; rejects when it did
   * not or when no token arrives.
   */
  deviceToken(): Promise<string>
}

export type PushSyncInput = {
  permission: BrowserPermission
  preferences: BrowserPreferences
  locale: PushLocale
}

export type PushListeners = {
  onChange?(): void
  /** A notification click; without ids the workspace itself is the target. */
  onOpen?(target?: PushOpenTarget): void
}

export type PushSubscriptionManager = {
  status(): PushStatus
  active(): boolean
  prepare(permission: BrowserPermission): Promise<void>
  subscribeFromGesture(): Promise<BrowserPermission>
  sync(input: PushSyncInput): Promise<void>
  listen(listeners: PushListeners): () => void
  stop(): void
}

/** How long a browser that refused to subscribe is left alone. */
const SUBSCRIBE_RETRY_MS = 60_000

/**
 * A page kept open re-sends its registration this often, so the gateway keeps
 * counting the device fresh enough to be shown names and what is asked.
 */
const REGISTRATION_REFRESH_MS = 24 * 60 * 60 * 1000

const openMessageSchema = z.object({
  type: z.string().max(64),
  agentId: z.string().min(1).max(512).optional(),
  sessionId: z.string().min(1).max(512).optional(),
})

function errorName(error: unknown) {
  return typeof error === "object" && error !== null && "name" in error
    ? String((error as { name: unknown }).name)
    : ""
}

export function createPushSubscriptionManager({
  client,
  platform,
  now = () => Date.now(),
}: {
  client: PushClient
  platform: PushPlatform | ApnsPushPlatform
  now?: () => number
}): PushSubscriptionManager {
  return "transport" in platform
    ? createApnsSubscriptionManager({ client, platform, now })
    : createWebPushSubscriptionManager({ client, platform, now })
}

/** Runs each observer; a failing one never stops the subscription. */
function notify(
  listeners: ReadonlySet<PushListeners>,
  call: (listener: PushListeners) => void
) {
  for (const listener of [...listeners]) {
    try {
      call(listener)
    } catch {
      /* A failing observer never stops the subscription. */
    }
  }
}

/**
 * The app's APNs registration. A deployment that does not send through APNs
 * leaves it quiet: no token is asked for and nothing is registered. The token
 * is asked for once per launch, as Apple recommends, and only once the OS has
 * granted notifications, so asking never raises the prompt itself.
 */
function createApnsSubscriptionManager({
  client,
  platform,
  now,
}: {
  client: PushClient
  platform: ApnsPushPlatform
  now: () => number
}): PushSubscriptionManager {
  let info: PushInfo | undefined
  let described: Promise<void> | undefined
  let token: string | undefined
  /** Token and body the gateway accepted; holding them is what makes push active. */
  let heldToken: string | undefined
  let heldBody: string | undefined
  let heldAt: number | undefined
  /** When asking for a token last failed, so a sync per arrival cannot become a storm. */
  let refusedAt: number | undefined
  const listeners = new Set<PushListeners>()
  const changed = () => notify(listeners, (listener) => listener.onChange?.())
  const status = (): PushStatus =>
    info?.apns === true ? "available" : "not-configured"
  const release = () => {
    heldToken = undefined
    heldBody = undefined
    heldAt = undefined
  }
  const retire = async (stale: string | undefined) => {
    if (stale)
      await client.deletePushSubscription({ transport: "apns", token: stale })
  }
  const deviceToken = async () => {
    if (token) return token
    if (refusedAt !== undefined && now() - refusedAt < SUBSCRIBE_RETRY_MS)
      return undefined
    try {
      token = await platform.deviceToken()
      refusedAt = undefined
      return token
    } catch {
      refusedAt = now()
      return undefined
    }
  }
  return {
    status,
    active: () => heldToken !== undefined,
    async prepare() {
      described ??= (async () => {
        try {
          info = await client.pushInfo()
        } catch {
          info = { status: "not-configured" }
        }
        changed()
      })()
      await described
    },
    // The OS prompt is the notification port's to raise, from the switch.
    subscribeFromGesture: () => Promise.resolve("default"),
    async sync({ permission, preferences, locale }) {
      if (status() !== "available") return
      try {
        if (!preferences.enabled || permission !== "granted") {
          const stale = heldToken
          release()
          await retire(stale)
          changed()
          return
        }
        const current = await deviceToken()
        if (!current) {
          changed()
          return
        }
        const registration = PushRegistrationSchema.safeParse({
          transport: "apns",
          token: current,
          environment: platform.environment,
          locale,
          categories: {
            input: preferences.input,
            failure: preferences.failure,
            completion: preferences.completion,
          },
        })
        if (!registration.success || registration.data.transport !== "apns")
          throw new Error("Invalid push subscription")
        const body = JSON.stringify(registration.data)
        // APNs may issue a new token; the old one is then a device the gateway
        // would keep pushing to.
        const rotated =
          heldToken && heldToken !== registration.data.token
            ? heldToken
            : undefined
        if (
          body !== heldBody ||
          heldAt === undefined ||
          now() - heldAt > REGISTRATION_REFRESH_MS
        ) {
          await client.putPushSubscription(registration.data)
          heldToken = registration.data.token
          heldBody = body
          heldAt = now()
        }
        await retire(rotated)
        changed()
      } catch {
        // The gateway does not hold this device.
        release()
        changed()
      }
    },
    listen(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    stop() {
      listeners.clear()
    },
  }
}

function createWebPushSubscriptionManager({
  client,
  platform,
  now,
}: {
  client: PushClient
  platform: PushPlatform
  now: () => number
}): PushSubscriptionManager {
  let info: PushInfo | undefined
  let described: Promise<void> | undefined
  let registered: Promise<void> | undefined
  let subscription: PushSubscriptionLike | undefined
  /** Endpoint and body the gateway accepted; holding them is what makes push active. */
  let heldEndpoint: string | undefined
  let heldBody: string | undefined
  let heldAt: number | undefined
  /** When subscribing last failed, so a sync per arrival cannot become a storm. */
  let refusedAt: number | undefined
  const listeners = new Set<PushListeners>()
  let bridge: (() => void) | undefined

  const changed = () => notify(listeners, (listener) => listener.onChange?.())
  const status = (): PushStatus =>
    !platform.supported
      ? "unsupported"
      : !platform.secureContext
        ? "insecure-context"
        : info?.status === "available"
          ? "available"
          : "not-configured"
  const release = () => {
    heldEndpoint = undefined
    heldBody = undefined
    heldAt = undefined
  }
  const retire = async (endpoint: string | undefined) => {
    if (endpoint) await client.deletePushSubscription({ endpoint })
  }
  /**
   * Permission can be granted without the ask ever appearing — re-allowed from
   * the padlock, cleared site data, another profile that allowed AOS before — so
   * an enabled device with nothing subscribed subscribes here. A gesture is only
   * needed to raise the prompt, which this path never does.
   */
  const subscribeHere = async () => {
    const key = info?.status === "available" ? info.publicKey : undefined
    if (!key) return undefined
    if (refusedAt !== undefined && now() - refusedAt < SUBSCRIBE_RETRY_MS)
      return undefined
    try {
      // One attempt per sync; a browser that refuses is left alone for a while.
      const next = await platform.subscribe(key)
      if (!next) throw new Error("No push subscription is ready")
      refusedAt = undefined
      subscription = next
      return next
    } catch {
      refusedAt = now()
      return undefined
    }
  }

  return {
    status,
    active: () =>
      subscription !== undefined && heldEndpoint === subscription.endpoint,
    async prepare(permission) {
      if (!platform.supported || !platform.secureContext) return
      // An undescribed deployment is simply one without push.
      described ??= (async () => {
        try {
          info = await client.pushInfo()
        } catch {
          info = { status: "not-configured" }
        }
        changed()
      })()
      await described
      if (status() !== "available" || permission === "denied") return
      registered ??= (async () => {
        try {
          await platform.register()
        } catch {
          /* Delivery stays tab-local when the worker cannot be installed. */
        }
      })()
      await registered
      changed()
    },
    subscribeFromGesture() {
      const key = info?.status === "available" ? info.publicKey : undefined
      // Safari raises its prompt from this call, so nothing may await first.
      const pending = key ? platform.subscribe(key) : null
      if (!pending) return Promise.resolve("default")
      return pending.then(
        (granted): BrowserPermission => {
          subscription = granted
          changed()
          return "granted"
        },
        (error: unknown): BrowserPermission =>
          errorName(error) === "NotAllowedError" ? "denied" : "default"
      )
    },
    async sync({ permission, preferences, locale }) {
      if (status() !== "available") return
      try {
        const current = await platform.getSubscription()
        subscription = current ?? undefined
        if (!preferences.enabled || permission !== "granted") {
          if (current) await current.unsubscribe()
          const stale = current?.endpoint ?? heldEndpoint
          subscription = undefined
          release()
          await retire(stale)
          changed()
          return
        }
        let live: PushSubscriptionLike | undefined = current ?? undefined
        if (!live) {
          // Whatever the gateway held belonged to a subscription this browser no
          // longer has, so it is retired before a fresh one replaces it.
          const stale = heldEndpoint
          release()
          await retire(stale)
          live = await subscribeHere()
          if (!live) {
            changed()
            return
          }
        }
        const registration = PushRegistrationSchema.safeParse({
          subscription: live.toJSON(),
          locale,
          categories: {
            input: preferences.input,
            failure: preferences.failure,
            completion: preferences.completion,
          },
        })
        if (!registration.success) throw new Error("Invalid push subscription")
        const body = JSON.stringify(registration.data)
        // The browser may replace an endpoint at any time; the old one is then
        // a subscription the gateway would keep pushing to.
        const rotated =
          heldEndpoint && heldEndpoint !== live.endpoint
            ? heldEndpoint
            : undefined
        if (
          body !== heldBody ||
          heldEndpoint !== live.endpoint ||
          heldAt === undefined ||
          now() - heldAt > REGISTRATION_REFRESH_MS
        ) {
          await client.putPushSubscription(registration.data)
          heldEndpoint = live.endpoint
          heldBody = body
          heldAt = now()
        }
        await retire(rotated)
        changed()
      } catch {
        // The gateway does not hold this device, so its tabs keep alerting.
        release()
        changed()
      }
    },
    listen(listener) {
      listeners.add(listener)
      bridge ??= platform.subscribeMessages((data, reply) => {
        const message = openMessageSchema.safeParse(data)
        if (!message.success || message.data.type !== OPEN_MESSAGE_TYPE) return
        // Answered before the observers run: the worker is waiting to hear that
        // a running window took the click, not what the workspace did with it.
        reply?.({ type: OPEN_ACK_MESSAGE_TYPE })
        const { agentId, sessionId } = message.data
        const target = agentId && sessionId ? { agentId, sessionId } : undefined
        notify(listeners, (observer) => observer.onOpen?.(target))
      })
      return () => {
        listeners.delete(listener)
        if (!listeners.size) {
          bridge?.()
          bridge = undefined
        }
      }
    },
    stop() {
      listeners.clear()
      bridge?.()
      bridge = undefined
    },
  }
}

/** VAPID keys travel as base64url text and subscribe wants the bytes. */
export function decodeApplicationServerKey(key: string) {
  const base64 = key.replaceAll("-", "+").replaceAll("_", "/")
  const binary = atob(
    base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), "=")
  )
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index++)
    bytes[index] = binary.charCodeAt(index)
  return bytes
}

export function createBrowserPushPlatform(): PushPlatform {
  let ready: ServiceWorkerRegistration | undefined
  return {
    get secureContext() {
      return typeof window !== "undefined" && window.isSecureContext
    },
    get supported() {
      return (
        typeof navigator !== "undefined" &&
        typeof window !== "undefined" &&
        "serviceWorker" in navigator &&
        "PushManager" in window
      )
    },
    async register() {
      await navigator.serviceWorker.register("/sw.js", { scope: "/" })
      ready = await navigator.serviceWorker.ready
    },
    async getSubscription() {
      const registration =
        ready ?? (await navigator.serviceWorker?.getRegistration())
      return (await registration?.pushManager.getSubscription()) ?? null
    },
    subscribe(applicationServerKey) {
      if (!ready) return null
      return ready.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: decodeApplicationServerKey(applicationServerKey),
      })
    },
    subscribeMessages(listener) {
      // A browser without a worker container has nothing to bridge.
      const workers =
        typeof navigator === "undefined" ? undefined : navigator.serviceWorker
      if (!workers) return () => {}
      const receive = (event: MessageEvent) => {
        const port = event.ports[0]
        listener(
          event.data,
          port ? (answer) => port.postMessage(answer) : undefined
        )
      }
      workers.addEventListener("message", receive)
      return () => workers.removeEventListener("message", receive)
    },
  }
}
