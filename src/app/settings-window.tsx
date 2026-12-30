import {
  Bell,
  ChevronsUpDown,
  Server,
  SlidersHorizontal,
  Users,
} from "lucide-react"
import { useTheme } from "next-themes"
import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react"

import { DocumentLocale } from "@/components/document-locale"
import { ThemeProvider } from "@/components/theme-provider"
import { ManageAgentsList } from "@/components/workspace/manage-agents"
import {
  announceLocale,
  announceTheme,
  onSettingsTabRequested,
  requestedSettingsTab,
  startAppHost,
  type AppHost,
  type AppTheme,
  type SettingsTab,
} from "@/host"
import { setPreferredLocale } from "@/lib/i18n/client"
import { getLocaleDirection, type Locale } from "@/lib/i18n/config"
import type { Dictionary } from "@/lib/i18n/dictionary"
import {
  useGatewayTailnet,
  useSettingsWorkspace,
  type SettingsConnection,
} from "@/runtime-adapters/aos"

import {
  AppNotificationSettings,
  useAppNotificationSettings,
  type SettingsGroup,
} from "./app-notification-settings"
import { AppUpdateSettings } from "./app-update"
import { GatewayTailnetRow } from "./gateway-tailnet-row"
import { MacAccessSettings } from "./mac-access-settings"
import { ServerAddressSettings } from "./server-address-settings"

const TABS = [
  "general",
  "server",
  "agents",
  "notifications",
] as const satisfies readonly SettingsTab[]
type Tab = SettingsTab

const TAB_ICONS = {
  general: SlidersHorizontal,
  server: Server,
  agents: Users,
  notifications: Bell,
} satisfies Record<Tab, unknown>

/**
 * The app's settings window on macOS (menu bar, Settings…), laid out as a
 * Mac settings window is: toolbar tabs over grouped rows, the name at the
 * start and its control at the end. **General**: appearance, language, the
 * app's updates, agents using this Mac, and its version. **Server**: the deployment, how the app
 * reaches it, and the ways to leave it. **Agents**: the Agent list, through
 * this window's own connection to the gateway, opened the first time the tab
 * is shown. **Notifications**: this Mac's switch and what AOS notifies about.
 * A choice made here is applied to this window and announced to the
 * workspace window, which is another web view. It opens at the tab the shell
 * names (the workspace's Manage agents asks for Agents), and Esc closes it
 * unless something inside it took the key first.
 */
export function SettingsWindow({
  locale,
  dictionary,
  startHost = startAppHost,
  connectWorkspace,
  initialTab = requestedSettingsTab(globalThis.location?.search ?? ""),
  subscribeTab = onSettingsTabRequested,
}: {
  locale: Locale
  dictionary: Dictionary
  /** The app host; tests hand in one over a fake shell. */
  startHost?: () => Promise<AppHost>
  /** Opens this window's own gateway connection; tests hand in a fake. */
  connectWorkspace?: () => SettingsConnection
  /** The tab it opens at: the one the shell's page address names. */
  initialTab?: Tab
  /** Each tab asked for while it is open; tests hand in a fake. */
  subscribeTab?: (handler: (tab: Tab) => void) => () => void
}) {
  const copy = dictionary.nativeApp.settings
  const [host, setHost] = useState<AppHost>()
  const [tab, setTab] = useState<Tab>(initialTab ?? "general")
  const [agentsShown, setAgentsShown] = useState(tab === "agents")
  const origin = host?.deploymentOrigin() ?? null
  const workspace = useSettingsWorkspace(
    agentsShown && origin !== null,
    connectWorkspace
  )
  const notifications = useAppNotificationSettings(host?.notifications)
  // Read while the Server tab shows a deployment.
  const tailnet = useGatewayTailnet(tab === "server" && origin !== null)
  const prefix = useId()
  const tabRefs = useRef(new Map<Tab, HTMLButtonElement>())

  useEffect(() => {
    let active = true
    void startHost().then(
      (appHost) => {
        if (active) setHost(appHost)
      },
      () => undefined
    )
    return () => {
      active = false
    }
  }, [startHost])

  useEffect(() => {
    document.title = copy.title
  }, [copy.title])

  useEffect(
    () =>
      subscribeTab((next) => {
        setTab(next)
        if (next === "agents") setAgentsShown(true)
      }),
    [subscribeTab]
  )

  // Esc closes the window, as a Mac settings window does. Listening on the
  // window, after the document, lets an open popup or menu take the key first:
  // Base UI's dismissal cancels the event and stops it at the document.
  const settingsWindow = host?.settingsWindow
  useEffect(() => {
    if (!settingsWindow) return
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return
      if (event.isComposing) return
      event.preventDefault()
      void settingsWindow.close().catch(() => undefined)
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [settingsWindow])

  const labels: Record<Tab, string> = {
    general: copy.general,
    server: copy.address,
    agents: copy.agents,
    notifications: copy.notifications,
  }

  const select = (next: Tab, focus = false) => {
    setTab(next)
    if (next === "agents") setAgentsShown(true)
    if (focus) tabRefs.current.get(next)?.focus()
  }

  /** Arrow keys move along the toolbar in reading order; Home and End jump. */
  const onTabKey = (event: KeyboardEvent<HTMLButtonElement>) => {
    const index = TABS.indexOf(tab)
    const forward = getLocaleDirection(locale) === "rtl" ? -1 : 1
    const step =
      event.key === "ArrowRight"
        ? forward
        : event.key === "ArrowLeft"
          ? -forward
          : 0
    const next =
      event.key === "Home"
        ? TABS[0]
        : event.key === "End"
          ? TABS[TABS.length - 1]
          : step
            ? TABS[(index + step + TABS.length) % TABS.length]
            : undefined
    if (!next) return
    event.preventDefault()
    select(next, true)
  }

  return (
    <ThemeProvider>
      <DocumentLocale locale={locale} />
      <main className="flex h-dvh flex-col bg-(--canvas) text-[0.8125rem] text-foreground select-none">
        <h1 className="sr-only">{copy.title}</h1>
        <div
          role="tablist"
          aria-label={copy.sections}
          className="flex flex-none justify-center gap-1 border-b border-border px-3 pt-2 pb-1.5"
        >
          {TABS.map((name) => {
            const Icon = TAB_ICONS[name]
            const selected = tab === name
            return (
              <button
                key={name}
                ref={(element) => {
                  if (element) tabRefs.current.set(name, element)
                  else tabRefs.current.delete(name)
                }}
                type="button"
                role="tab"
                id={`${prefix}-tab-${name}`}
                aria-selected={selected}
                aria-controls={`${prefix}-panel-${name}`}
                tabIndex={selected ? 0 : -1}
                onClick={() => select(name)}
                onKeyDown={onTabKey}
                className="flex min-w-16 cursor-default flex-col items-center gap-0.5 rounded-md px-2.5 py-1 text-[0.6875rem] text-muted-foreground outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/30 aria-selected:bg-muted aria-selected:text-foreground"
              >
                <Icon aria-hidden="true" className="size-5" />
                {labels[name]}
              </button>
            )
          })}
        </div>
        <div
          role="tabpanel"
          id={`${prefix}-panel-${tab}`}
          aria-labelledby={`${prefix}-tab-${tab}`}
          className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto overscroll-contain px-5 pt-4 pb-3"
        >
          {tab === "general" ? (
            <>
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
              {host?.macAccess ? (
                <Group
                  heading={dictionary.nativeApp.macAccess.heading}
                  footnote={dictionary.nativeApp.macAccess.footnote}
                >
                  <MacAccessSettings
                    access={host.macAccess}
                    openExternal={host.openExternal}
                    dictionary={dictionary}
                    rowClassName={rowClass}
                    switchClassName={switchClass}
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
            </>
          ) : tab === "server" ? (
            <Group
              heading={copy.heading}
              footnote={
                host?.mode() === "tailscale" ? copy.signInAgain : undefined
              }
            >
              {host && origin !== null ? (
                <>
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
                </>
              ) : (
                <p className="px-3 py-3 text-muted-foreground">
                  {host ? copy.noAddress : " "}
                </p>
              )}
            </Group>
          ) : tab === "agents" ? (
            <section
              aria-label={copy.agents}
              className="flex min-h-0 flex-1 flex-col"
            >
              <p className="mb-3 px-1 leading-5 text-pretty text-muted-foreground">
                {copy.agentsDescription}
              </p>
              {workspace ? (
                // The list scrolls inside its card, so the column header
                // stays at the card's top edge and the description stays put.
                <ManageAgentsList
                  className="min-h-0 overflow-y-auto overscroll-contain rounded-xl border border-border bg-card px-3"
                  workspace={workspace}
                  dictionary={dictionary}
                  onVisibilityChanged={async () => undefined}
                />
              ) : host && origin === null ? (
                <p className="px-1 text-muted-foreground">
                  {copy.agentsUnavailable}
                </p>
              ) : null}
            </section>
          ) : host ? (
            <AppNotificationSettings
              dictionary={dictionary}
              os={host.os}
              settings={notifications}
              openSystemSettings={() =>
                void host.notifications
                  .openSystemSettings()
                  .catch(() => undefined)
              }
              group={Group}
              rowClassName={rowClass}
              switchClassName={switchClass}
            />
          ) : null}
        </div>
      </main>
    </ThemeProvider>
  )
}

/** One titled group of rows on a single raised surface. */
function Group({ heading, footnote, children }: Parameters<SettingsGroup>[0]) {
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
      {footnote ? (
        <p className="mt-1.5 px-3 text-[0.6875rem] leading-4 text-pretty text-muted-foreground">
          {footnote}
        </p>
      ) : null}
    </section>
  )
}

const rowClass = "flex min-h-11 items-center justify-between gap-4 px-3 py-2"

/** A Mac switch, drawn from a checkbox so it stays a native control. */
const switchClass =
  "relative h-5.5 w-9 flex-none cursor-default appearance-none rounded-full bg-input transition-colors outline-none before:absolute before:start-0.5 before:top-0.5 before:size-4.5 before:rounded-full before:bg-background before:shadow-sm before:transition-transform checked:bg-primary checked:before:translate-x-3.5 focus-visible:ring-3 focus-visible:ring-ring/30 disabled:opacity-50 motion-reduce:transition-none motion-reduce:before:transition-none rtl:checked:before:-translate-x-3.5"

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
