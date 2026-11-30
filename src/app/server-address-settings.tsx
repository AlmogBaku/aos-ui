import { useState } from "react"

import { Button } from "@/components/ui/button"
import type { ForgetResult } from "@/host"
import type { Dictionary } from "@/lib/i18n/dictionary"

/**
 * The deployment address as rows of a settings group, and the way to change
 * it: after a confirmation the shell forgets the address and restarts the
 * app, which drops the old grant; the next launch asks for an address. Where
 * the app cannot restart itself, it says to close and reopen it. Text takes
 * the size of the group it sits in.
 */
export function ServerAddressSettings({
  dictionary,
  origin,
  forget,
}: {
  dictionary: Dictionary
  origin: string
  forget: () => Promise<ForgetResult>
}) {
  const copy = dictionary.nativeApp.settings
  const [step, setStep] = useState<
    "idle" | "confirm" | "forgetting" | "restart-required" | "failed"
  >("idle")

  async function forgetAddress() {
    setStep("forgetting")
    let result: ForgetResult
    try {
      result = await forget()
    } catch {
      setStep("failed")
      return
    }
    // "restarting": the app is going away; nothing more to show.
    if (result === "restart_required") setStep("restart-required")
  }

  if (step === "restart-required")
    return (
      <p role="status" className="px-3 py-3 leading-5 text-pretty">
        {copy.restartRequired}
      </p>
    )

  const asking = step === "confirm" || step === "forgetting"
  const button = "h-7 flex-none text-[length:inherit]"
  return (
    <>
      <div className="flex min-h-11 items-center justify-between gap-3 px-3 py-1.5">
        <span className="flex-none">{copy.address}</span>
        <bdi
          dir="ltr"
          className="min-w-0 truncate text-muted-foreground select-text"
        >
          {origin}
        </bdi>
      </div>
      {asking ? (
        <div className="px-3 py-3">
          <p className="leading-5 text-pretty">{copy.confirm}</p>
          <div className="mt-2.5 flex justify-end gap-2">
            <Button
              size="sm"
              variant="ghost"
              className={button}
              disabled={step === "forgetting"}
              onClick={() => setStep("idle")}
            >
              {copy.cancel}
            </Button>
            <Button
              size="sm"
              variant="destructive"
              className={button}
              disabled={step === "forgetting"}
              onClick={() => void forgetAddress()}
            >
              {copy.confirmAction}
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex min-h-11 items-center px-0.5">
          <Button
            size="sm"
            variant="ghost"
            className={`${button} text-primary`}
            onClick={() => setStep("confirm")}
          >
            {copy.change}
          </Button>
        </div>
      )}
      {step === "failed" ? (
        <p role="alert" className="px-3 py-2.5 text-destructive">
          {copy.forgetFailed}
        </p>
      ) : null}
    </>
  )
}
