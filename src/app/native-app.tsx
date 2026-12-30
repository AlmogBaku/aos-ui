import { useCallback, useEffect, useMemo, useState } from "react"
import { createPortal } from "react-dom"
import { useNavigate } from "react-router"
import { useTheme } from "next-themes"

import { ThemeProvider } from "@/components/theme-provider"
import { Button } from "@/components/ui/button"
import { DocumentLocale } from "@/components/document-locale"
import {
  asConnectError,
  currentHost,
  onLocaleAnnounced,
  applyAppTheme,
  onThemeAnnounced,
  startAppHost,
  type AppHost,
  type ConnectionMode,
  type ConnectError,
  type ConnectResult,
} from "@/host"
import { labelCopiedTurns, selectTurnsOnSelectAll } from "@/lib/copy-turns"
import { setPreferredLocale } from "@/lib/i18n/client"
import type { Locale } from "@/lib/i18n/config"
import type { Dictionary } from "@/lib/i18n/dictionary"
import type { ApplicationConfiguration } from "@shared/runtime-config"

import { MacAccessOnboarding } from "./mac-access-onboarding"
import { NativeScreen } from "./native-screen"
import { Onboarding, type OnboardingHost } from "./onboarding"
import { PhoneOnboarding } from "./onboarding-phone"
import { OnboardingStage, type StagePicture } from "./onboarding-stage"
import {
  LaunchFailureScreen,
  LaunchWaitingScreen,
} from "./server-address-screen"
import { TailscaleSignInAgain } from "./tailscale-sign-in"

/**
 * Everything the native app shows before its workspace, loaded only inside
 * the app: a browser's first chunks carry none of it.
 */

const invalidConfig: ApplicationConfiguration = {
  status: "unavailable",
  reason: "invalid-public-config",
}

/**
 * The runtime configuration the shell fetched from the deployment, as JSON
 * text. The app never shows the guest listener, so a guest configuration is no
 * configuration it can use.
 */
async function appRuntimeConfiguration(
  text: string
): Promise<ApplicationConfiguration> {
  try {
    const { parsePublicApplicationConfiguration } =
      await import("@shared/runtime-config")
    const config = parsePublicApplicationConfiguration(JSON.parse(text))
    return "surface" in config ? invalidConfig : config
  } catch {
    return invalidConfig
  }
}

/** Where the app stands before its workspace can load. */
type AppStage =
  | { stage: "starting" }
  | { stage: "address" }
  /** Onboarding connected a server on a Mac; the workspace waits for this. */
  | { stage: "mac-access"; result: ConnectResult }
  | { stage: "launch-failed"; origin: string; error: ConnectError }
  /** The built-in Tailscale node was signed out; the stored server stays. */
  | { stage: "sign-in-again"; origin: string }
  | { stage: "forget-failed" }

/** Onboarding's picture before a server answered. */
const ASLEEP: StagePicture = {
  awake: false,
  reaching: false,
  agent: false,
  clear: true,
}

/** The stage a freshly started app host is at; none once it can load. */
function launchStage(host: AppHost): AppStage | undefined {
  const origin = host.deploymentOrigin()
  if (origin === null) return { stage: "address" }
  const { runtimeConfig, launchError } = host.launch()
  if (runtimeConfig !== null) return undefined
  if (launchError?.code === "tailscale_sign_in" && host.mode() === "tailscale")
    return { stage: "sign-in-again", origin }
  return {
    stage: "launch-failed",
    origin,
    error: launchError ?? { code: "shell_error", detail: "" },
  }
}

/**
 * The app's start: the shell's status, then onboarding while no address is
 * stored, the launch failure while the stored one did not
 * answer, and `onReady` with the deployment's configuration once it did. No
 * request leaves for a relative URL: the shell fetched the configuration.
 */
export function NativeAppStart({
  locale,
  dictionary,
  onReady,
  startHost = startAppHost,
}: {
  locale: Locale
  dictionary: Dictionary
  onReady: (config: ApplicationConfiguration) => void
  /** Reads the shell's status into the app host; tests pass a fake shell's. */
  startHost?: () => Promise<AppHost>
}) {
  const [stage, setStage] = useState<AppStage>({ stage: "starting" })
  // The started host lives in state: read during render it is the browser's
  // until the shell answered, and the compiler keeps a render's first answer.
  const [host, setHost] = useState<AppHost>()
  const [picture, setPicture] = useState(ASLEEP)
  // Onboarding is over: its picture opens out, then the workspace loads.
  const [leaving, setLeaving] = useState<ConnectResult>()

  useEffect(() => {
    let active = true
    void startHost().then(
      async (appHost) => {
        if (active) setHost(appHost)
        const next = launchStage(appHost)
        if (next) {
          if (active) setStage(next)
          return
        }
        const config = await appRuntimeConfiguration(
          appHost.launch().runtimeConfig ?? ""
        )
        if (active) onReady(config)
      },
      () => {
        if (active) onReady(invalidConfig)
      }
    )
    return () => {
      active = false
    }
  }, [onReady, startHost])

  const connected = useCallback(
    (result: ConnectResult) => {
      void appRuntimeConfiguration(result.runtimeConfig).then(onReady)
    },
    [onReady]
  )
  const left = useCallback(() => {
    if (leaving) connected(leaving)
  }, [connected, leaving])
  // A retry keeps the stored address's mode.
  const connectIn = (mode: ConnectionMode) => (address: string) =>
    host
      ? host.connect(address, mode)
      : Promise.reject(new Error("The app has not started"))
  // Signed in again: the stored server, in the same mode, as Retry would.
  const signedInAgain = useCallback(
    (origin: string) => {
      if (!host) return
      host.connect(origin, "tailscale").then(
        (result) => {
          void appRuntimeConfiguration(result.runtimeConfig).then(onReady)
        },
        (error: unknown) =>
          setStage({
            stage: "launch-failed",
            origin,
            error: asConnectError(error),
          })
      )
    },
    [host, onReady]
  )
  // Onboarding's picks. Reached on iOS with the address still stored (see
  // `changeAddress`), a refusal only a restart lifts (a window opened
  // without the Tailscale proxy) forgets it, so the reopened app asks for an
  // address instead of trying the stored one again.
  const onboardingHost = useMemo<OnboardingHost | undefined>(
    () =>
      host && {
        os: host.os,
        tailscaleAtLaunch: host.tailscaleAtLaunch,
        tailscale: host.tailscale,
        openExternal: (url) => host.openExternal(url),
        connect: (address, mode) => {
          setPicture({ ...ASLEEP, reaching: true })
          return host.connect(address, mode).catch(async (error: unknown) => {
            setPicture(ASLEEP)
            const refusal = asConnectError(error)
            if (
              refusal.code === "restart_required" &&
              host.deploymentOrigin() !== null
            )
              await host.forget().catch(() => undefined)
            throw refusal
          })
        },
      },
    [host]
  )
  // After a failed launch the shell has granted nothing (it grants the
  // stored origin only once the read answered), so a connect may take any
  // address, the stored one too. On iOS, where forgetting does not restart,
  // a forget would deny the stored origin for the rest of the run, and
  // picking the same server again would ask for a restart: onboarding opens
  // with the address still stored, and the next connect replaces it. On
  // macOS the forget restarts the app, which chooses the window's proxy
  // afresh.
  const changeAddress = () => {
    if (!host) return
    if (host.os === "ios") {
      setStage({ stage: "address" })
      return
    }
    setStage({ stage: "starting" })
    host.forget().then(
      (result) => {
        // "restarting": the app is going away.
        if (result === "forgotten") setStage({ stage: "address" })
      },
      () => setStage({ stage: "forget-failed" })
    )
  }

  return (
    <ThemeProvider>
      <DocumentLocale locale={locale} />
      {stage.stage === "starting" || (stage.stage === "address" && !host) ? (
        <LaunchWaitingScreen locale={locale} dictionary={dictionary} />
      ) : stage.stage === "address" && host?.os === "ios" && onboardingHost ? (
        <PhoneOnboarding
          locale={locale}
          dictionary={dictionary}
          host={onboardingHost}
          leaving={leaving !== undefined}
          onConnected={setLeaving}
          onLeft={left}
        />
      ) : (stage.stage === "address" || stage.stage === "mac-access") &&
        host &&
        onboardingHost ? (
        <OnboardingStage
          locale={locale}
          picture={picture}
          words={dictionary.nativeApp.macAccess.onboarding.picture}
          leaving={leaving !== undefined}
          onLeft={left}
        >
          {stage.stage === "mac-access" && host.macAccess ? (
            <MacAccessOnboarding
              locale={locale}
              dictionary={dictionary}
              access={host.macAccess}
              onPicture={setPicture}
              onDone={() => setLeaving(stage.result)}
            />
          ) : (
            <Onboarding
              locale={locale}
              dictionary={dictionary}
              host={onboardingHost}
              onConnected={(result) => {
                if (host.macAccess) {
                  setStage({ stage: "mac-access", result })
                  return
                }
                setPicture({ ...ASLEEP, awake: true })
                setLeaving(result)
              }}
            />
          )}
        </OnboardingStage>
      ) : stage.stage === "sign-in-again" && host ? (
        <TailscaleSignInAgain
          locale={locale}
          dictionary={dictionary}
          host={host}
          origin={stage.origin}
          onSignedIn={() => signedInAgain(stage.origin)}
          onUseOther={changeAddress}
        />
      ) : stage.stage === "launch-failed" ? (
        <LaunchFailureScreen
          locale={locale}
          dictionary={dictionary}
          origin={stage.origin}
          error={stage.error}
          connect={connectIn(host?.mode() ?? "address")}
          onConnected={connected}
          onChangeAddress={changeAddress}
        />
      ) : (
        <ForgetFailedScreen
          locale={locale}
          dictionary={dictionary}
          onRetry={changeAddress}
        />
      )}
    </ThemeProvider>
  )
}

/** The stored address could not be forgotten; it is still stored. */
function ForgetFailedScreen({
  locale,
  dictionary,
  onRetry,
}: {
  locale: Locale
  dictionary: Dictionary
  onRetry: () => void
}) {
  return (
    <NativeScreen
      locale={locale}
      title={dictionary.nativeApp.settings.forgetFailed}
      role="alert"
    >
      <div className="mt-5 flex flex-wrap gap-2">
        <Button onClick={onRetry}>{dictionary.nativeApp.launch.retry}</Button>
      </div>
    </NativeScreen>
  )
}

/**
 * In the app: hands each custom-scheme link to the router, and keeps every
 * other link click from taking the window off the app.
 */
export function AppLinks({ dictionary }: { dictionary: Dictionary }) {
  const navigate = useNavigate()
  const { theme, setTheme } = useTheme()
  // The theme and language are chosen in the settings window, which is another web view.
  useEffect(() => onThemeAnnounced(setTheme), [setTheme])
  useEffect(() => {
    if (theme === "light" || theme === "dark" || theme === "system")
      applyAppTheme(theme)
  }, [theme])
  useEffect(() => onLocaleAnnounced(setPreferredLocale), [])
  const copiedTurns = dictionary.nativeApp.copiedTurns
  useEffect(() => labelCopiedTurns(document, () => copiedTurns), [copiedTurns])
  useEffect(() => selectTurnsOnSelectAll(document), [])
  useEffect(() => {
    const host = currentHost()
    if (host.kind !== "app") return
    const stopGuard = host.guardLinks(document)
    const stopLinks = host.listenForLinks((pathname) => void navigate(pathname))
    return () => {
      stopGuard()
      stopLinks()
    }
  }, [navigate])
  return null
}

export { MacApprovals } from "./mac-approvals"

/** How often the open workspace reads the built-in node's state. */
const SIGN_IN_WATCH_INTERVAL = 15_000

/**
 * In the app's built-in Tailscale mode, while the workspace is open: reads
 * the node's state now and then (the shell's status, which asks no server),
 * and once it needs sign-in or approval (the device was removed from the
 * tailnet, or its key expired) covers the window with the sign-in-again
 * screen, the workspace behind it inert. Signed in, the page reloads, which
 * loads the workspace from the stored server as a launch does. "Use a
 * different server" forgets it, and on iOS the page reloads into the address
 * entry.
 */
export function AppSignInWatch({
  locale,
  dictionary,
  interval = SIGN_IN_WATCH_INTERVAL,
}: {
  locale: Locale
  dictionary: Dictionary
  interval?: number
}) {
  const [host] = useState(currentHost)
  const [needed, setNeeded] = useState(false)
  const [forgetFailed, setForgetFailed] = useState(false)
  const watching = host.kind === "app" && host.mode() === "tailscale" && !needed

  useEffect(() => {
    if (!watching || host.kind !== "app") return
    let active = true
    const timer = setInterval(() => {
      host.tailscale.signIn().then(
        (signIn) => {
          if (
            active &&
            (signIn === "needs_login" || signIn === "needs_approval")
          )
            setNeeded(true)
        },
        () => undefined
      )
    }, interval)
    return () => {
      active = false
      clearInterval(timer)
    }
  }, [host, watching, interval])

  useEffect(() => {
    if (!needed) return
    const root = document.getElementById("root")
    root?.setAttribute("inert", "")
    return () => root?.removeAttribute("inert")
  }, [needed])

  const reload = useCallback(() => window.location.reload(), [])
  const origin = host.kind === "app" ? host.deploymentOrigin() : null
  if (!needed || host.kind !== "app" || origin === null) return null
  const chooseOther = () => {
    setForgetFailed(false)
    host.forget().then(
      (result) => {
        // "restarting": the app is going away.
        if (result === "forgotten") reload()
      },
      () => setForgetFailed(true)
    )
  }
  return createPortal(
    <div className="fixed inset-0 z-50 overflow-y-auto">
      {forgetFailed ? (
        <ForgetFailedScreen
          locale={locale}
          dictionary={dictionary}
          onRetry={chooseOther}
        />
      ) : (
        <TailscaleSignInAgain
          locale={locale}
          dictionary={dictionary}
          host={host}
          origin={origin}
          onSignedIn={reload}
          onUseOther={chooseOther}
        />
      )}
    </div>,
    document.body
  )
}
