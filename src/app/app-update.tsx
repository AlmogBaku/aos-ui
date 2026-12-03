import { useCallback, useEffect, useId, useState } from "react"

import { Button } from "@/components/ui/button"
import type { AppUpdates, ShellUpdateStatus } from "@/host"
import type { Dictionary } from "@/lib/i18n/dictionary"

type Step =
  | { step: "checking" }
  | { step: "up-to-date" }
  | { step: "check-failed" }
  | { step: "available"; version: string }
  /** `percent` while this page downloads it; none while the shell does. */
  | { step: "installing"; version: string; percent: number | undefined }
  | { step: "installed"; version: string }
  | { step: "install-failed"; version: string }

/** How often the page asks again while the shell installs by itself. */
const POLL_INTERVAL = 3000

function stepOf({ update }: ShellUpdateStatus): Step {
  if (!update) return { step: "up-to-date" }
  if (update.state === "installing")
    return { step: "installing", version: update.version, percent: undefined }
  return { step: update.state, version: update.version }
}

/**
 * Where the app stands on a newer release. With updates automatic the shell
 * installs it by itself and restarts the app once nobody is using it; **Update
 * now** installs it at once and **Restart now** runs an installed one.
 */
export function useAppUpdate(
  updates: AppUpdates,
  { pollInterval = POLL_INTERVAL }: { pollInterval?: number } = {}
) {
  const [state, setState] = useState<Step>({ step: "checking" })
  const [automatic, setAutomaticState] = useState<boolean>()
  const [attempt, setAttempt] = useState(0)

  const apply = useCallback((status: ShellUpdateStatus) => {
    setAutomaticState(status.automatic)
    setState(stepOf(status))
  }, [])

  useEffect(() => {
    let active = true
    updates.check().then(
      (status) => {
        if (active) apply(status)
      },
      () => {
        if (active) setState({ step: "check-failed" })
      }
    )
    return () => {
      active = false
    }
  }, [updates, attempt, apply])

  // The shell installs on its own and tells nobody; ask until it is done.
  const shellInstalling =
    state.step === "installing" && state.percent === undefined
  useEffect(() => {
    if (!shellInstalling) return
    const timer = setTimeout(
      () => setAttempt((count) => count + 1),
      pollInterval
    )
    return () => clearTimeout(timer)
  }, [shellInstalling, attempt, pollInterval])

  const checkAgain = () => {
    setState({ step: "checking" })
    setAttempt((count) => count + 1)
  }

  const install = (version: string) => {
    let total: number | undefined
    let received = 0
    setState({ step: "installing", version, percent: 0 })
    updates
      .install((event) => {
        if (event.kind === "started") total = event.contentLength ?? undefined
        if (event.kind === "progress") received += event.chunkLength
        setState({
          step: "installing",
          version,
          percent:
            total === undefined
              ? 0
              : Math.min(100, Math.round((received / total) * 100)),
        })
      })
      // On success the app restarts and this page goes with it.
      .catch(() => setState({ step: "install-failed", version }))
  }

  /** Restarts into the installed update. */
  const restart = () => {
    updates.install(() => undefined).catch(() => undefined)
  }

  const setAutomatic = (next: boolean) => {
    setAutomaticState(next)
    updates.setAutomatic(next).then(apply, () => setAutomaticState(!next))
  }

  return { state, automatic, checkAgain, install, restart, setAutomatic }
}

type AppUpdate = ReturnType<typeof useAppUpdate>

/** The update's state as a line of text and, where one helps, its action. */
export function UpdateStatusLine({
  update: { state, automatic, checkAgain, install, restart },
  dictionary,
  className,
}: {
  update: AppUpdate
  dictionary: Dictionary
  className?: string
}) {
  const copy = dictionary.nativeApp.update
  const button = "h-7 flex-none text-[length:inherit]"

  const text =
    state.step === "checking"
      ? copy.checking
      : state.step === "up-to-date"
        ? copy.upToDate
        : state.step === "check-failed"
          ? copy.checkFailed
          : state.step === "available"
            ? copy.available.replace("{version}", state.version)
            : state.step === "installing"
              ? state.percent === undefined
                ? copy.installingVersion.replace("{version}", state.version)
                : state.percent === 0
                  ? copy.installing
                  : copy.downloading.replace("{percent}", String(state.percent))
              : state.step === "installed"
                ? `${copy.installed.replace("{version}", state.version)}${automatic ? ` ${copy.restartsWhenIdle}` : ""}`
                : copy.installFailed

  return (
    <div className={className}>
      <p role="status" className="min-w-0 leading-5 text-pretty">
        {text}
      </p>
      {state.step === "available" || state.step === "install-failed" ? (
        <Button
          size="sm"
          className={button}
          onClick={() => install(state.version)}
        >
          {state.step === "available" ? copy.install : copy.retry}
        </Button>
      ) : state.step === "installed" ? (
        <Button size="sm" className={button} onClick={restart}>
          {copy.restartNow}
        </Button>
      ) : state.step === "check-failed" ? (
        <Button
          size="sm"
          variant="outline"
          className={button}
          onClick={checkAgain}
        >
          {copy.retry}
        </Button>
      ) : null}
    </div>
  )
}

/** The update's state on its own, as the "Update the app" screen shows it. */
export function AppUpdateStatus({
  updates,
  dictionary,
  className,
}: {
  updates: AppUpdates
  dictionary: Dictionary
  className?: string
}) {
  return (
    <UpdateStatusLine
      update={useAppUpdate(updates)}
      dictionary={dictionary}
      className={className}
    />
  )
}

/**
 * The Settings rows: the switch for automatic updates, then the update's
 * state.
 */
export function AppUpdateSettings({
  updates,
  dictionary,
  rowClassName,
}: {
  updates: AppUpdates
  dictionary: Dictionary
  rowClassName: string
}) {
  const copy = dictionary.nativeApp.update
  const update = useAppUpdate(updates)
  const id = useId()
  return (
    <>
      <div className={rowClassName}>
        <label htmlFor={id} className="font-medium">
          {copy.automatic}
        </label>
        <input
          id={id}
          type="checkbox"
          role="switch"
          checked={update.automatic ?? false}
          disabled={update.automatic === undefined}
          onChange={(event) => update.setAutomatic(event.target.checked)}
          className="relative h-5.5 w-9 flex-none cursor-default appearance-none rounded-full bg-input transition-colors outline-none before:absolute before:start-0.5 before:top-0.5 before:size-4.5 before:rounded-full before:bg-background before:shadow-sm before:transition-transform checked:bg-primary checked:before:translate-x-3.5 focus-visible:ring-3 focus-visible:ring-ring/30 disabled:opacity-50 motion-reduce:transition-none motion-reduce:before:transition-none rtl:checked:before:-translate-x-3.5"
        />
      </div>
      <UpdateStatusLine
        update={update}
        dictionary={dictionary}
        className={rowClassName}
      />
    </>
  )
}
