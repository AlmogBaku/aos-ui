import { useTheme } from "next-themes"
import { useId, type ReactNode } from "react"

import type { BrowserSettingsView } from "@/components/workspace/activity"
import { setPreferredLocale } from "@/lib/i18n/client"
import type { Locale } from "@/lib/i18n/config"
import type { Dictionary } from "@/lib/i18n/dictionary"

import { ServerAddressSettings } from "./server-address-settings"

type Theme = "light" | "system" | "dark"
const isTheme = (value: string | undefined): value is Theme =>
  value === "light" || value === "system" || value === "dark"

/**
 * The iOS app's settings, where a phone has no menu bar to hold them: what
 * the app does about notifications, its appearance and language, and the
 * deployment it is connected to. Grouped rows, the name at the start and its
 * control at the end, as the system's own settings are laid out.
 */
export function AppSettings({
  locale,
  dictionary,
  settings,
  origin,
  forget,
}: {
  locale: Locale
  dictionary: Dictionary
  settings?: BrowserSettingsView
  origin: string | null
  forget: () => Promise<"restarting" | "restart_required">
}) {
  const copy = dictionary.nativeApp.settings
  const { theme, setTheme } = useTheme()
  return (
    <div className="flex flex-col gap-6 pt-3 pb-8">
      <Group
        heading={dictionary.activity.title}
        footnote={copy.notificationsLater}
      >
        <Row label={dictionary.activity.sound}>
          {(id) => (
            <input
              id={id}
              type="checkbox"
              role="switch"
              className="app-switch"
              checked={settings?.preferences.sound ?? true}
              onChange={(event) =>
                settings?.onSoundChange(event.target.checked)
              }
            />
          )}
        </Row>
      </Group>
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
      {origin !== null ? (
        <Group heading={copy.heading}>
          <div className="divide-y divide-border text-[0.9375rem]">
            <ServerAddressSettings
              dictionary={dictionary}
              origin={origin}
              forget={forget}
            />
          </div>
        </Group>
      ) : null}
    </div>
  )
}

function Group({
  heading,
  footnote,
  children,
}: {
  heading: string
  footnote?: string
  children: ReactNode
}) {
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
