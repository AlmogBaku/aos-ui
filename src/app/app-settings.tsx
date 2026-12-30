import { ChevronRight } from "lucide-react"
import { useTheme } from "next-themes"
import { useId, type ReactNode } from "react"

import type { BrowserSettingsView } from "@/components/workspace/activity"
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

type Theme = "light" | "system" | "dark"
const isTheme = (value: string | undefined): value is Theme =>
  value === "light" || value === "system" || value === "dark"

/**
 * The iOS app's Settings, a destination of the navigator, where a phone has
 * no menu bar to hold them: the deployment it is connected to and how, the
 * Agents, what the app notifies about, and its appearance and language.
 * Grouped rows, the name at the start and its control at the end, as the
 * system's own settings are laid out. No updates: the App Store updates the
 * app.
 */
export function AppSettings({
  locale,
  dictionary,
  settings,
  host,
  tailnet,
  onManageAgents,
}: {
  locale: Locale
  dictionary: Dictionary
  settings?: BrowserSettingsView
  host: AppHost
  /** The gateway's Tailscale node, as the workspace last read it. */
  tailnet?: TailnetState
  /** Opens the Agent list, where the runtime offers it. */
  onManageAgents?: () => void
}) {
  const copy = dictionary.nativeApp.settings
  const { theme, setTheme } = useTheme()
  const origin = host.deploymentOrigin()
  return (
    <div className="flex flex-col gap-6 pt-3 pb-8">
      {origin !== null ? (
        <Group
          heading={copy.address}
          footnote={host.mode() === "tailscale" ? copy.signInAgain : undefined}
        >
          <div className="divide-y divide-border text-[0.9375rem]">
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
          </div>
        </Group>
      ) : null}
      {onManageAgents ? (
        <Group heading={copy.agents}>
          <button
            type="button"
            className="flex min-h-11 w-full items-center justify-between gap-4 px-3 py-1.5 text-start text-[0.9375rem]"
            onClick={onManageAgents}
          >
            {copy.agents}
            <ChevronRight
              aria-hidden="true"
              className="size-4 text-muted-foreground rtl:-scale-x-100"
            />
          </button>
        </Group>
      ) : null}
      {host.approvals ? (
        <PairedMacs
          approvals={host.approvals}
          dictionary={dictionary}
          group={Group}
        />
      ) : null}
      <AppNotificationSettings
        dictionary={dictionary}
        os={host.os}
        settings={settings}
        openSystemSettings={() =>
          void host.notifications.openSystemSettings().catch(() => undefined)
        }
        group={Group}
        rowClassName="flex min-h-11 items-center justify-between gap-4 px-3 py-1.5 text-[0.9375rem]"
        switchClassName="app-switch"
      />
      <Group heading={copy.general}>
        <Row label={dictionary.appearance.label}>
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
        <Row label={copy.language}>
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

function Group({ heading, footnote, children }: Parameters<SettingsGroup>[0]) {
  const id = useId()
  return (
    <section aria-labelledby={id}>
      <h3
        id={id}
        className="mb-1.5 ps-3 text-[0.8125rem] font-medium text-muted-foreground"
      >
        {heading}
      </h3>
      <div className="divide-y divide-border rounded-xl border border-border bg-card">
        {children}
      </div>
      {footnote ? (
        <p className="mt-1.5 px-3 text-[0.8125rem] leading-5 text-pretty text-muted-foreground">
          {footnote}
        </p>
      ) : null}
    </section>
  )
}

function Row({
  label,
  children,
}: {
  label: string
  children: (id: string) => ReactNode
}) {
  const id = useId()
  return (
    <div className="flex min-h-11 items-center justify-between gap-4 px-3 py-1.5">
      <label htmlFor={id} className="text-[0.9375rem]">
        {label}
      </label>
      {children(id)}
    </div>
  )
}
