import { Bell, Bot, ChevronRight, Globe, SunMoon } from "lucide-react"
import { useTheme } from "next-themes"
import { useId, type ReactNode } from "react"

import type { BrowserSettingsView } from "@/components/workspace/activity"
import type { SettingsPage } from "@/components/workspace/mobile-navigator"
import type { AppHost } from "@/host"
import { setPreferredLocale } from "@/lib/i18n/client"
import type { Locale } from "@/lib/i18n/config"
import type { Dictionary } from "@/lib/i18n/dictionary"
import type { TailnetState } from "@/runtime-adapters/contracts"

import {
  AppNotificationSettings,
  type SettingsGroup,
} from "./app-notification-settings"
import { PairedMacs } from "./mac-approvals"
import { GatewayTailnetRow } from "./gateway-tailnet-row"
import { ServerAddressSettings } from "./server-address-settings"
import styles from "./app-settings.module.css"
import { cn } from "@/lib/utils"

type Theme = "light" | "system" | "dark"
const isTheme = (value: string | undefined): value is Theme =>
  value === "light" || value === "system" || value === "dark"

const hostOf = (origin: string) => {
  try {
    return new URL(origin).host
  } catch {
    return origin
  }
}

/**
 * The iOS app's Settings, a destination of the navigator, where a phone has
 * no menu bar to hold them. One short page: the server it is connected to,
 * then the Agents, notifications, appearance and language. What takes more
 * than a row has a page of its own. No updates: the App Store updates the
 * app.
 */
export function AppSettings({
  locale,
  dictionary,
  settings,
  host,
  faces,
  onOpenPage,
  onManageAgents,
}: {
  locale: Locale
  dictionary: Dictionary
  settings?: BrowserSettingsView
  host: AppHost
  /** A few of the Agents, drawn small. */
  faces?: ReactNode
  onOpenPage: (page: SettingsPage) => void
  /** Opens the Agent list, where the runtime offers it. */
  onManageAgents?: () => void
}) {
  const copy = dictionary.nativeApp.settings
  const { theme, setTheme } = useTheme()
  const origin = host.deploymentOrigin()
  const notifies =
    settings?.status === "granted" && settings.preferences.enabled
  return (
    <div className={styles.page}>
      {origin !== null ? (
        <Group>
          <button
            type="button"
            className={cn(styles.link, styles.server)}
            onClick={() => onOpenPage("server")}
          >
            <span className={styles.mark}>
              <img src="/logo-light.svg" alt="" className="dark:hidden" />
              <img src="/logo-dark.svg" alt="" className="hidden dark:block" />
            </span>
            <span className={styles.words}>
              <span className={styles.name}>{copy.address}</span>
              <bdi dir="ltr" className={styles.detail}>
                {hostOf(origin)}
              </bdi>
            </span>
            <Forward />
          </button>
        </Group>
      ) : null}
      <Group>
        {onManageAgents ? (
          <button
            type="button"
            className={styles.link}
            onClick={onManageAgents}
          >
            <Glyph tone="agents" icon={<Bot />} />
            <span className={styles.words}>{copy.agents}</span>
            <span className={styles.faces} aria-hidden="true">
              {faces}
            </span>
            <Forward />
          </button>
        ) : null}
        <button
          type="button"
          className={styles.link}
          onClick={() => onOpenPage("notifications")}
        >
          <Glyph tone="alerts" icon={<Bell />} />
          <span className={styles.words}>{copy.notifications}</span>
          <span className={styles.detail}>{notifies ? copy.on : copy.off}</span>
          <Forward />
        </button>
      </Group>
      {host.approvals ? (
        <PairedMacs
          approvals={host.approvals}
          dictionary={dictionary}
          group={Group}
        />
      ) : null}
      <Group>
        <Row
          label={dictionary.appearance.label}
          glyph={<Glyph tone="look" icon={<SunMoon />} />}
        >
          {(id) => (
            <select
              id={id}
              className="app-select"
              value={isTheme(theme) ? theme : "system"}
              onChange={(event) => {
                if (isTheme(event.target.value)) setTheme(event.target.value)
              }}
            >
              <option value="system">{dictionary.appearance.system}</option>
              <option value="light">{dictionary.appearance.light}</option>
              <option value="dark">{dictionary.appearance.dark}</option>
            </select>
          )}
        </Row>
        <Row
          label={copy.language}
          glyph={<Glyph tone="language" icon={<Globe />} />}
        >
          {(id) => (
            <select
              id={id}
              className="app-select"
              value={locale}
              onChange={(event) => {
                const next = event.target.value
                if (next === "en" || next === "he") setPreferredLocale(next)
              }}
            >
              <option value="en" lang="en">
                English
              </option>
              <option value="he" lang="he">
                עברית
              </option>
            </select>
          )}
        </Row>
      </Group>
    </div>
  )
}

/** The server the app is connected to, how, and the ways to leave it. */
export function AppServerSettings({
  dictionary,
  host,
  tailnet,
}: {
  dictionary: Dictionary
  host: AppHost
  /** The gateway's Tailscale node, as the workspace last read it. */
  tailnet?: TailnetState
}) {
  const origin = host.deploymentOrigin()
  if (origin === null) return null
  return (
    <div className={styles.page}>
      <Group
        footnote={
          host.mode() === "tailscale"
            ? dictionary.nativeApp.settings.signInAgain
            : undefined
        }
      >
        <ServerAddressSettings
          dictionary={dictionary}
          origin={origin}
          forget={host.forget}
          mode={host.mode()}
          login={host.tailscaleAtLaunch.login}
          signOut={host.tailscale.signOut}
          tailscale={host.tailscale}
        />
        <GatewayTailnetRow
          tailnet={tailnet}
          origin={origin}
          dictionary={dictionary}
        />
      </Group>
    </div>
  )
}

/** What the app notifies about, on this device. */
export function AppNotificationsPage({
  dictionary,
  host,
  settings,
}: {
  dictionary: Dictionary
  host: AppHost
  settings?: BrowserSettingsView
}) {
  return (
    <div className={styles.page}>
      <AppNotificationSettings
        dictionary={dictionary}
        os={host.os}
        settings={settings}
        openSystemSettings={() =>
          void host.notifications.openSystemSettings().catch(() => undefined)
        }
        group={Group}
        rowClassName="flex min-h-11 items-center justify-between gap-4 px-3 py-1.5"
        switchClassName="app-switch"
      />
    </div>
  )
}

const Forward = () => (
  <ChevronRight aria-hidden="true" className={styles.forward} />
)

/** A row's icon on its own colour, as the system's Settings mark theirs. */
function Glyph({
  tone,
  icon,
}: {
  tone: "agents" | "alerts" | "look" | "language"
  icon: ReactNode
}) {
  return (
    <span className={styles.glyph} data-tone={tone} aria-hidden="true">
      {icon}
    </span>
  )
}

function Group({
  heading,
  footnote,
  children,
}: Omit<Parameters<SettingsGroup>[0], "heading"> & {
  /** Left out where a group's one row already says it. */
  heading?: ReactNode
}) {
  const id = useId()
  return (
    <section aria-labelledby={heading ? id : undefined}>
      {heading ? (
        <h3 id={id} className={styles.heading}>
          {heading}
        </h3>
      ) : null}
      <div className={cn("app-settings-rows", styles.card)}>{children}</div>
      {footnote ? <p className={styles.footnote}>{footnote}</p> : null}
    </section>
  )
}

function Row({
  label,
  glyph,
  children,
}: {
  label: string
  glyph: ReactNode
  children: (id: string) => ReactNode
}) {
  const id = useId()
  return (
    <div className="flex items-center gap-3 px-3 py-1.5">
      {glyph}
      <label htmlFor={id} className="flex-1">
        {label}
      </label>
      {children(id)}
    </div>
  )
}
