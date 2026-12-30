import { useEffect, useId, useMemo, useState, type ReactNode } from "react"

import { Button } from "@/components/ui/button"
import type { BrowserSettingsView } from "@/components/workspace/activity"
import type { AppHost, AppNotifications } from "@/host"
import type { Dictionary } from "@/lib/i18n/dictionary"
import { cn } from "@/lib/utils"
import { createAppNotificationPort } from "@/lib/notifications/app-port"
import { BrowserActivityCoordinator } from "@/lib/notifications/browser-coordinator"
import { createAppActivityPlatform } from "@/lib/notifications/browser-platform"
import {
  defaultBrowserPreferences,
  type BrowserPermission,
  type BrowserPreferences,
} from "@/lib/notifications/policy"
import { ActivityStore } from "@/lib/notifications/store"

/** What the Notifications rows read and change. */
export type AppNotificationSettingsView = Pick<
  BrowserSettingsView,
  "status" | "preferences" | "onEnabledChange" | "onCategoryChange"
> &
  Partial<Pick<BrowserSettingsView, "onSoundChange">>

/**
 * The notification preferences in the settings window, which shows no
 * Activity of its own: the same preferences and OS permission the workspace
 * window reads, changed here and announced to it, since that window holds
 * this device's push subscription. The OS's answer is asked again each time
 * the window comes back to the front, as after a visit to System Settings.
 */
export function useAppNotificationSettings(
  notifications: AppNotifications | undefined
): AppNotificationSettingsView | undefined {
  const [state, setState] = useState<{
    status: BrowserPermission
    preferences: BrowserPreferences
  }>()
  const coordinator = useMemo(() => {
    if (!notifications) return undefined
    const created: BrowserActivityCoordinator = new BrowserActivityCoordinator({
      store: new ActivityStore({
        now: Date.now,
        getThreadOwner: () => undefined,
        getSessions: () => [],
      }),
      port: createAppNotificationPort(notifications),
      platform: createAppActivityPlatform("settings"),
      context: () => ({
        selection: null,
        pageVisible: document.visibilityState === "visible",
        pageFocused: document.hasFocus(),
      }),
      // No alert is written here; the workspace window registers push.
      locale: () => "en",
      names: () => ({ agents: [], titles: new Map() }),
      now: Date.now,
      open: async () => false,
      onChange: () =>
        queueMicrotask(() => {
          const { status, preferences } = created.settings()
          setState({ status, preferences })
        }),
    })
    return created
  }, [notifications])

  useEffect(() => {
    if (!coordinator) return
    coordinator.start()
    const recheck = () => coordinator.recheckPermission()
    window.addEventListener("focus", recheck)
    return () => {
      window.removeEventListener("focus", recheck)
      coordinator.stop()
    }
  }, [coordinator])

  if (!coordinator || !state) return undefined
  return {
    ...state,
    onEnabledChange: (enabled) => void coordinator.setEnabled(enabled),
    onCategoryChange: (category, enabled) =>
      coordinator.setCategory(category, enabled),
    onSoundChange: (enabled) => coordinator.setSound(enabled),
  }
}

/** A group of rows, as the window or the phone draws one. */
export type SettingsGroup = (props: {
  heading: string
  footnote?: string
  children: ReactNode
}) => ReactNode

/**
 * The Notifications rows of the app's Settings: this device's switch, which
 * asks the OS the first time, the way back to the OS's settings when it has
 * blocked AOS, and what AOS notifies about. A blocked device can change
 * nothing here until the OS allows it again.
 */
export function AppNotificationSettings({
  dictionary,
  os,
  settings,
  openSystemSettings,
  group: Group,
  rowClassName,
  switchClassName,
}: {
  dictionary: Dictionary
  os: AppHost["os"]
  settings: AppNotificationSettingsView | undefined
  openSystemSettings: () => void
  group: SettingsGroup
  rowClassName: string
  switchClassName: string
}) {
  const copy = dictionary.nativeApp.settings
  const status = settings?.status ?? "unsupported"
  const blocked = status === "denied"
  const unavailable = blocked || status === "unsupported" || !settings
  const enabled = settings?.preferences.enabled ?? false
  const preferences = settings?.preferences ?? defaultBrowserPreferences
  const subline = blocked
    ? copy.notificationsBlocked[os]
    : enabled && status === "granted"
      ? copy.notificationsOn
      : null
  return (
    <>
      <Group heading={copy.thisDevice[os]}>
        <SwitchRow
          label={copy.notifications}
          detail={subline}
          checked={enabled && status === "granted"}
          disabled={unavailable}
          onChange={(next) => settings?.onEnabledChange(next)}
          rowClassName={rowClassName}
          switchClassName={switchClassName}
        />
        {blocked ? (
          <div
            className={cn(
              "flex min-h-11 items-center",
              os === "macos" ? "justify-end px-3" : "px-0.5"
            )}
          >
            <Button
              size="sm"
              variant={os === "macos" ? "outline" : "ghost"}
              className={cn(
                "h-7 flex-none text-[length:inherit]",
                os === "ios" && "text-primary"
              )}
              onClick={openSystemSettings}
            >
              {copy.openSystemSettings[os]}
            </Button>
          </div>
        ) : null}
        {settings?.onSoundChange ? (
          <SwitchRow
            label={dictionary.activity.sound}
            checked={preferences.sound}
            disabled={!settings}
            onChange={(next) => settings.onSoundChange?.(next)}
            rowClassName={rowClassName}
            switchClassName={switchClassName}
          />
        ) : null}
      </Group>
      <Group heading={copy.notifyAbout} footnote={copy.muteHint}>
        {(["input", "failure", "completion"] as const).map((category) => (
          <SwitchRow
            key={category}
            label={dictionary.activity[category]}
            checked={preferences[category]}
            disabled={unavailable}
            onChange={(next) => settings?.onCategoryChange(category, next)}
            rowClassName={rowClassName}
            switchClassName={switchClassName}
          />
        ))}
      </Group>
    </>
  )
}

function SwitchRow({
  label,
  detail,
  checked,
  disabled,
  onChange,
  rowClassName,
  switchClassName,
}: {
  label: string
  detail?: string | null
  checked: boolean
  disabled: boolean
  onChange: (checked: boolean) => void
  rowClassName: string
  switchClassName: string
}) {
  const id = useId()
  const detailId = useId()
  return (
    <div className={rowClassName}>
      <span className="min-w-0">
        <label htmlFor={id} className="block">
          {label}
        </label>
        {detail ? (
          <span
            id={detailId}
            className="mt-0.5 block text-pretty text-muted-foreground"
          >
            {detail}
          </span>
        ) : null}
      </span>
      <input
        id={id}
        type="checkbox"
        role="switch"
        aria-describedby={detail ? detailId : undefined}
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
        className={switchClassName}
      />
    </div>
  )
}
