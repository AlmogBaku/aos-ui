import { useEffect, useState } from "react"

import { Button } from "@/components/ui/button"
import type { AppUpdates } from "@/host"
import type { Dictionary } from "@/lib/i18n/dictionary"

type Step =
  | { step: "checking" }
  | { step: "up-to-date" }
  | { step: "check-failed" }
  | { step: "available"; version: string }
  | { step: "installing"; version: string; percent: number | undefined }
  | { step: "install-failed"; version: string }

/**
 * Where the app stands on a newer release, and **Update now**, which installs
 * it and restarts the app. The shell finds and verifies the release; nothing
 * installs without the click.
 */
export function useAppUpdate(updates: AppUpdates) {
  const [state, setState] = useState<Step>({ step: "checking" })
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let active = true
    updates.check().then(
      (found) => {
        if (!active) return
        setState(
          found
            ? { step: "available", version: found.version }
            : { step: "up-to-date" }
        )
      },
      () => {
        if (active) setState({ step: "check-failed" })
      }
    )
    return () => {
      active = false
    }
  }, [updates, attempt])

  const checkAgain = () => {
    setState({ step: "checking" })
    setAttempt((count) => count + 1)
  }

  const install = (version: string) => {
    let total: number | undefined
    let received = 0
    setState({ step: "installing", version, percent: undefined })
    updates
      .install((event) => {
        if (event.kind === "started") total = event.contentLength ?? undefined
        if (event.kind === "progress") received += event.chunkLength
        setState({
          step: "installing",
          version,
          percent:
            total === undefined
              ? undefined
              : Math.min(100, Math.round((received / total) * 100)),
        })
      })
      // On success the app restarts and this page goes with it.
      .catch(() => setState({ step: "install-failed", version }))
  }

  return { state, checkAgain, install }
}

/** The update's state as a line of text and, where one helps, its action. */
export function AppUpdateStatus({
  updates,
  dictionary,
  className,
}: {
  updates: AppUpdates
  dictionary: Dictionary
  className?: string
}) {
  const copy = dictionary.nativeApp.update
  const { state, checkAgain, install } = useAppUpdate(updates)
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
                ? copy.installing
                : copy.downloading.replace("{percent}", String(state.percent))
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
