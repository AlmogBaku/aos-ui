"use client"

import { AppWindow, Monitor, Moon, Sun, type LucideIcon } from "lucide-react"
import { useTheme } from "next-themes"
import { useState, useSyncExternalStore } from "react"

import { buttonVariants } from "@/components/ui/button"
import { Toggle } from "@/components/ui/toggle"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import {
  canOpenInApp,
  readOpenLinksInApp,
  writeOpenLinksInApp,
} from "@/lib/app-handoff"
import { getLocaleDirection, type Locale } from "@/lib/i18n/config"
import type { Dictionary } from "@/lib/i18n/dictionary"
import { setPreferredLocale } from "@/lib/i18n/client"
import { cn } from "@/lib/utils"

import styles from "./workspace-shell.module.css"

type ThemeMode = "light" | "system" | "dark"

const themeIcons: Record<ThemeMode, LucideIcon> = {
  light: Sun,
  system: Monitor,
  dark: Moon,
}

function isThemeMode(value: string | undefined): value is ThemeMode {
  return value === "light" || value === "system" || value === "dark"
}

function subscribeToClientReady() {
  return () => undefined
}

/** The light / system / dark switch. */
export function ThemeControl({ dictionary }: { dictionary: Dictionary }) {
  const { setTheme, theme } = useTheme()
  const mounted = useSyncExternalStore(
    subscribeToClientReady,
    () => true,
    () => false
  )
  const activeTheme = isThemeMode(theme) ? theme : "system"
  const themeOptions: Array<{
    value: ThemeMode
    label: string
    icon: LucideIcon
  }> = [
    {
      value: "light",
      label: dictionary.appearance.light,
      icon: themeIcons.light,
    },
    {
      value: "system",
      label: dictionary.appearance.system,
      icon: themeIcons.system,
    },
    {
      value: "dark",
      label: dictionary.appearance.dark,
      icon: themeIcons.dark,
    },
  ]

  return (
    <TooltipProvider>
      <ToggleGroup
        className={styles.themeControl}
        size="sm"
        spacing={0.5}
        role="group"
        aria-label={dictionary.appearance.label}
        value={mounted ? [activeTheme] : []}
        disabled={!mounted}
        onValueChange={(values) => {
          const nextTheme = values[0]
          if (isThemeMode(nextTheme)) setTheme(nextTheme)
        }}
      >
        {themeOptions.map(({ value, label, icon: Icon }) => (
          <Tooltip key={value}>
            <TooltipTrigger
              render={
                <ToggleGroupItem
                  className={styles.themeButton}
                  type="button"
                  value={value}
                  aria-label={label}
                >
                  <Icon aria-hidden="true" />
                </ToggleGroupItem>
              }
            />
            <TooltipContent>{label}</TooltipContent>
          </Tooltip>
        ))}
      </ToggleGroup>
    </TooltipProvider>
  )
}

/**
 * Opens Session links in the AOS app on arrival, for this browser. Offered
 * only where the app runs; off until the operator turns it on.
 */
function OpenLinksInAppToggle({ dictionary }: { dictionary: Dictionary }) {
  const [available] = useState(() => canOpenInApp())
  const [enabled, setEnabled] = useState(readOpenLinksInApp)
  if (!available) return null
  const label = dictionary.actions.openLinksInApp
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger
          render={
            <Toggle
              size="sm"
              // The bar's surface is the muted tone, so the on state needs ink.
              className="text-muted-foreground data-pressed:bg-primary/15 data-pressed:text-primary"
              aria-label={label}
              pressed={enabled}
              onPressedChange={(next) => {
                writeOpenLinksInApp(next)
                setEnabled(next)
              }}
            >
              <AppWindow aria-hidden="true" />
            </Toggle>
          }
        />
        <TooltipContent>{label}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  )
}

export function WorkspacePreferences({
  locale,
  dictionary,
  commandsHost = false,
}: {
  locale: Locale
  dictionary: Dictionary
  commandsHost?: boolean
}) {
  const targetLocale: Locale = locale === "en" ? "he" : "en"
  const targetLocaleLabel = targetLocale === "he" ? "עב" : "EN"
  const switchLocaleLabel =
    targetLocale === "he"
      ? dictionary.actions.switchToHebrew
      : dictionary.actions.switchToEnglish
  function switchLocale() {
    setPreferredLocale(targetLocale)
  }

  return (
    <div className={styles.workspacePreferences} data-workspace-preferences>
      <ThemeControl dictionary={dictionary} />

      <div className={styles.preferenceActions}>
        {commandsHost ? <div data-keyboard-commands-host /> : null}
        <OpenLinksInAppToggle dictionary={dictionary} />
        <button
          className={cn(
            buttonVariants({ variant: "ghost", size: "sm" }),
            styles.localeButton
          )}
          type="button"
          aria-label={switchLocaleLabel}
          title={switchLocaleLabel}
          lang={targetLocale}
          dir={getLocaleDirection(targetLocale)}
          onClick={switchLocale}
        >
          <bdi>{targetLocaleLabel}</bdi>
        </button>
      </div>
    </div>
  )
}
