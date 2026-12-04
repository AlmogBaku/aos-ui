import { ChevronsUpDown } from "lucide-react"
import { useTheme } from "next-themes"
import { useEffect, useId, useState, type ReactNode } from "react"

import { DocumentLocale } from "@/components/document-locale"
import { ThemeProvider } from "@/components/theme-provider"
import {
  announceLocale,
  announceTheme,
  startAppHost,
  type AppHost,
  type AppTheme,
} from "@/host"
import { setPreferredLocale } from "@/lib/i18n/client"
import type { Locale } from "@/lib/i18n/config"
import type { Dictionary } from "@/lib/i18n/dictionary"

import { AppUpdateSettings } from "./app-update"
import { ServerAddressSettings } from "./server-address-settings"

/**
 * The app's settings window on macOS (menu bar, Settings…): the deployment
 * address with the way to change it, the appearance and the language, the
 * app's updates, laid
 * out as a Mac settings pane is: grouped rows, the name at the start and its
 * control at the end. A choice made here is applied to this window and
 * announced to the workspace window, which is another web view.
 */
export function SettingsWindow({
  locale,
  dictionary,
}: {
  locale: Locale
  dictionary: Dictionary
}) {
  const copy = dictionary.nativeApp.settings
  const [host, setHost] = useState<AppHost>()

  useEffect(() => {
    let active = true
    void startAppHost().then(
      (appHost) => {
        if (active) setHost(appHost)
      },
      () => undefined
    )
    return () => {
      active = false
    }
  }, [])

  useEffect(() => {
    document.title = copy.title
  }, [copy.title])

  return (
    <ThemeProvider>
      <DocumentLocale locale={locale} />
      <main className="flex h-dvh flex-col gap-5 overflow-y-auto overscroll-contain bg-(--canvas) px-5 pt-4 pb-3 text-[0.8125rem] text-foreground select-none">
        <h1 className="sr-only">{copy.title}</h1>
        <Group heading={copy.heading}>
          {host && host.deploymentOrigin() !== null ? (
            <ServerAddressSettings
              dictionary={dictionary}
              origin={host.deploymentOrigin() ?? ""}
              forget={host.forget}
            />
          ) : (
            <p className="px-3 py-3 text-muted-foreground">
              {host ? copy.noAddress : "\u00a0"}
            </p>
          )}
        </Group>
        <Group heading={copy.general}>
          <ThemeRow dictionary={dictionary} />
          <LocaleRow locale={locale} label={copy.language} />
        </Group>
        {host?.updates ? (
          <Group heading={dictionary.nativeApp.update.heading}>
            <AppUpdateSettings
              updates={host.updates}
              dictionary={dictionary}
              rowClassName={rowClass}
            />
          </Group>
        ) : null}
        {host ? (
          <p className="mt-auto text-center text-[0.6875rem] text-muted-foreground">
            {dictionary.nativeApp.update.version.replace(
              "{version}",
              host.appVersion
            )}
          </p>
        ) : null}
      </main>
    </ThemeProvider>
  )
}

/** One titled group of rows on a single raised surface. */
function Group({
  heading,
  children,
}: {
  heading: string
  children: ReactNode
}) {
  const id = useId()
  return (
    <section aria-labelledby={id}>
      <h2
        id={id}
        className="mb-1.5 ps-3 text-[0.6875rem] font-medium text-muted-foreground"
      >
        {heading}
      </h2>
      <div className="divide-y divide-border rounded-xl border border-border bg-card">
        {children}
      </div>
    </section>
  )
}

const rowClass = "flex min-h-11 items-center justify-between gap-4 px-3 py-2"

const isTheme = (value: string | undefined): value is AppTheme =>
  value === "light" || value === "system" || value === "dark"

/** A row whose control is the system's pop-up menu. */
function ChoiceRow({
  label,
  value,
  onChange,
  children,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  children: ReactNode
}) {
  const id = useId()
  return (
    <div className={rowClass}>
      <label htmlFor={id} className="font-medium">
        {label}
      </label>
      <span className="relative inline-flex items-center">
        <select
          id={id}
          className="h-7 cursor-default appearance-none rounded-md border border-border bg-background ps-2.5 pe-7 text-[0.8125rem] shadow-xs outline-none hover:bg-muted focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/30 dark:border-input dark:bg-input/30 dark:hover:bg-input/50"
          value={value}
          onChange={(event) => onChange(event.target.value)}
        >
          {children}
        </select>
        <ChevronsUpDown
          aria-hidden="true"
          className="pointer-events-none absolute end-2 size-3 text-muted-foreground"
        />
      </span>
    </div>
  )
}

function ThemeRow({ dictionary }: { dictionary: Dictionary }) {
  const { theme, setTheme } = useTheme()
  const copy = dictionary.appearance
  return (
    <ChoiceRow
      label={copy.label}
      value={isTheme(theme) ? theme : "system"}
      onChange={(next) => {
        if (!isTheme(next)) return
        setTheme(next)
        announceTheme(next)
      }}
    >
      <option value="system">{copy.system}</option>
      <option value="light">{copy.light}</option>
      <option value="dark">{copy.dark}</option>
    </ChoiceRow>
  )
}

function LocaleRow({ locale, label }: { locale: Locale; label: string }) {
  return (
    <ChoiceRow
      label={label}
      value={locale}
      onChange={(next) => {
        if (next !== "en" && next !== "he") return
        setPreferredLocale(next)
        announceLocale(next)
      }}
    >
      <option value="en" lang="en">
        English
      </option>
      <option value="he" lang="he">
        עברית
      </option>
    </ChoiceRow>
  )
}
