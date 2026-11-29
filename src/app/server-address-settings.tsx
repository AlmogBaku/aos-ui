import { useId, useState } from "react"

import { Button } from "@/components/ui/button"
import type { ForgetResult } from "@/host"
import type { Dictionary } from "@/lib/i18n/dictionary"

/**
 * The deployment address in the app's settings, and the way to change it:
 * after a confirmation the shell forgets the address and restarts the app,
 * which drops the old grant; the next launch asks for an address. Where the
 * app cannot restart itself, it says to close and reopen it.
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
  const headingId = useId()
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

  return (
    <section aria-labelledby={headingId} className="mt-6">
      <h3 id={headingId} className="text-sm font-semibold">
        {copy.heading}
      </h3>
      <p className="mt-1 text-sm text-muted-foreground">
        {copy.current.split("{origin}")[0]}
        <bdi dir="ltr">{origin}</bdi>
        {copy.current.split("{origin}")[1]}
      </p>
      {step === "restart-required" ? (
        <p role="status" className="mt-2 text-sm">
          {copy.restartRequired}
        </p>
      ) : step === "confirm" || step === "forgetting" ? (
        <div className="mt-2">
          <p className="text-sm">{copy.confirm}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="destructive"
              disabled={step === "forgetting"}
              onClick={() => void forgetAddress()}
            >
              {copy.confirmAction}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={step === "forgetting"}
              onClick={() => setStep("idle")}
            >
              {copy.cancel}
            </Button>
          </div>
        </div>
      ) : (
        <>
          {step === "failed" ? (
            <p role="alert" className="mt-2 text-sm text-destructive">
              {copy.forgetFailed}
            </p>
          ) : null}
          <Button
            className="mt-2"
            size="sm"
            variant="outline"
            onClick={() => setStep("confirm")}
          >
            {copy.change}
          </Button>
        </>
      )}
    </section>
  )
}
