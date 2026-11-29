import { ChevronsUpDown } from "lucide-react"
import { useTheme } from "next-themes"
import { useEffect, useId, useState, type ReactNode } from "react"

import { DocumentLocale } from "@/components/document-locale"
import { ThemeProvider } from "@/components/theme-provider"
import { Button } from "@/components/ui/button"
import {
  announceLocale,
  announceTheme,
  startAppHost,
  type AppHost,
  type AppTheme,
  type ForgetResult,
} from "@/host"
import { setPreferredLocale } from "@/lib/i18n/client"
import type { Locale } from "@/lib/i18n/config"
import type { Dictionary } from "@/lib/i18n/dictionary"

/**
 * The app's settings window on macOS (menu bar, Settings…): the deployment
 * address with the way to change it, the appearance and the language, laid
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
      <main className="flex min-h-dvh flex-col gap-5 overflow-auto bg-(--canvas) px-5 pt-4 pb-3 text-[0.8125rem] text-foreground select-none">
        <h1 className="sr-only">{copy.title}</h1>
        <Group heading={copy.heading}>
          <Deployment dictionary={dictionary} host={host} />
        </Group>
        <Group heading={copy.general}>
          <ThemeRow dictionary={dictionary} />
          <LocaleRow locale={locale} label={copy.language} />
        </Group>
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

function Deployment({
  dictionary,
  host,
}: {
  dictionary: Dictionary
  host: AppHost | undefined
}) {
  const copy = dictionary.nativeApp.settings
  const [step, setStep] = useState<
    "idle" | "confirm" | "forgetting" | "restart-required" | "failed"
  >("idle")
  const origin = host?.deploymentOrigin() ?? null

  async function forgetAddress() {
    if (!host) return
    setStep("forgetting")
    let result: ForgetResult
    try {
      result = await host.forget()
    } catch {
      setStep("failed")
      return
    }
    // "restarting": the app is going away; nothing more to show.
    if (result === "restart_required") setStep("restart-required")
  }

  if (step === "restart-required")
    return (
      <p role="status" className="px-3 py-3 leading-5">
        {copy.restartRequired}
      </p>
    )

  const asking = step === "confirm" || step === "forgetting"
  return (
    <>
      <div className={rowClass}>
        <span className="font-medium">{copy.address}</span>
        <span className="flex min-w-0 items-center gap-3">
          <bdi dir="ltr" className="truncate text-muted-foreground select-text">
            {origin === null
              ? host
                ? copy.noAddress
                : ""
              : origin.replace(/^https:\/\//u, "")}
          </bdi>
          {origin !== null && !asking ? (
            <Button
              size="sm"
              variant="outline"
              className="h-7 flex-none text-[0.8125rem]"
              onClick={() => setStep("confirm")}
            >
              {copy.change}
            </Button>
          ) : null}
        </span>
      </div>
      {asking ? (
        <div className="px-3 py-3">
          <p className="leading-5 text-pretty">{copy.confirm}</p>
          <div className="mt-2.5 flex justify-end gap-2">
            <Button
              size="sm"
              variant="ghost"
              className="h-7 text-[0.8125rem]"
              disabled={step === "forgetting"}
              onClick={() => setStep("idle")}
            >
              {copy.cancel}
            </Button>
            <Button
              size="sm"
              variant="destructive"
              className="h-7 text-[0.8125rem]"
              disabled={step === "forgetting"}
              onClick={() => void forgetAddress()}
            >
              {copy.confirmAction}
            </Button>
          </div>
        </div>
      ) : null}
      {step === "failed" ? (
        <p role="alert" className="px-3 py-2.5 text-destructive">
          {copy.forgetFailed}
        </p>
      ) : null}
    </>
  )
}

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
