import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react"

import { Button } from "@/components/ui/button"
import { currentHost } from "@/host"
import type { Locale } from "@/lib/i18n/config"

const statusCopy = {
  en: {
    reconnecting: "Reconnecting to AOS…",
    reconnected: "Reconnected",
    capacity: "The AOS server is full. Reconnecting shortly.",
    sessionUnavailable: "This Session is no longer available.",
    sessionReconnecting: "Reconnecting this Session…",
    stillUnreachable: "Still can't reach your server",
    serverSettings: "Server settings",
  },
  he: {
    reconnecting: "מתחברים מחדש ל-AOS…",
    reconnected: "החיבור חזר",
    capacity: "שרת AOS מלא כרגע. מתחברים מחדש בקרוב.",
    sessionUnavailable: "השיחה הזו כבר אינה זמינה.",
    sessionReconnecting: "השיחה מתחברת מחדש…",
    stillUnreachable: "עדיין אין גישה לשרת שלך",
    serverSettings: "הגדרות שרת",
  },
} satisfies Record<Locale, Record<string, string>>

/** How long a reconnect runs before the app offers its server settings. */
export const STILL_UNREACHABLE_AFTER = 60_000

/**
 * Opens the app's own Settings where the shell has no settings window (the
 * iOS navigator's Settings destination, whose first group is Server); the
 * workspace shell provides it.
 */
export const OpenAppSettingsContext = createContext<(() => void) | undefined>(
  undefined
)

/**
 * In the app only, where the server can be changed: opens its server
 * settings, the Mac's settings window at its Server tab or the iOS
 * navigator's Settings. Undefined in the browser.
 */
function useOpenServerSettings(): (() => void) | undefined {
  const openAppSettings = useContext(OpenAppSettingsContext)
  const host = currentHost()
  if (host.kind !== "app") return undefined
  const settingsWindow = host.settingsWindow
  if (settingsWindow)
    return () => void settingsWindow.open("server").catch(() => undefined)
  return openAppSettings
}

/** True once `active` has held for `after` ms without a break. */
function useHeldFor(active: boolean, after: number) {
  const [held, setHeld] = useState(false)
  useEffect(() => {
    if (!active) return
    const timer = setTimeout(() => setHeld(true), after)
    return () => {
      clearTimeout(timer)
      setHeld(false)
    }
  }, [active, after])
  return active && held
}

/**
 * The snackbar over a conversation: the connection's outage, or its recovery
 * for a moment, which outranks the selected Session's own status. The
 * conversation stays mounted beneath it.
 */
export function WorkspaceStatusNotice({
  locale,
  connectionStatus,
  sessionStatus,
  stillUnreachableAfter = STILL_UNREACHABLE_AFTER,
  children,
}: {
  locale: Locale
  connectionStatus?: "reconnecting" | "capacity" | "reconnected"
  sessionStatus?: "unavailable" | "reconnecting"
  /** How long a reconnect runs before the app offers its server settings. */
  stillUnreachableAfter?: number
  children: ReactNode
}) {
  const copy = statusCopy[locale]
  const openServerSettings = useOpenServerSettings()
  // Reconnecting goes on; after a minute the app says so and offers the
  // server settings. A capacity refusal is the server answering, not lost.
  const stillUnreachable = useHeldFor(
    connectionStatus === "reconnecting" && openServerSettings !== undefined,
    stillUnreachableAfter
  )
  const text = stillUnreachable
    ? copy.stillUnreachable
    : connectionStatus
      ? copy[connectionStatus]
      : sessionStatus === "unavailable"
        ? copy.sessionUnavailable
        : sessionStatus === "reconnecting"
          ? copy.sessionReconnecting
          : null
  return (
    <div className="relative h-full min-h-0">
      {/* Mounted empty so the text is announced when it appears. */}
      <p
        className="pointer-events-none absolute inset-x-0 top-[calc(var(--chat-bar,0px)+0.75rem)] z-10 flex justify-center px-4"
        role="status"
      >
        {text ? (
          <span className="rounded-full border border-border bg-popover px-3 py-1.5 text-sm text-popover-foreground shadow-md">
            {text}
          </span>
        ) : null}
      </p>
      {stillUnreachable ? (
        // Beside the announced text, not inside it, so the status stays words.
        <div className="pointer-events-none absolute inset-x-0 top-[calc(var(--chat-bar,0px)+3.25rem)] z-10 flex justify-center px-4">
          <Button
            variant="outline"
            size="sm"
            className="pointer-events-auto rounded-full shadow-md"
            onClick={openServerSettings}
          >
            {copy.serverSettings}
          </Button>
        </div>
      ) : null}
      {children}
    </div>
  )
}
