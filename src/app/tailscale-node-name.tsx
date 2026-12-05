import { useEffect, useId, useState, type FormEvent } from "react"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import type { AppTailscale, TailscaleNodeName } from "@/host"
import type { Dictionary } from "@/lib/i18n/dictionary"

/**
 * Whether `name` may name the node on the tailnet: one DNS label, 1 to 63 of
 * `a-z`, `0-9` and `-`, no `-` at either end. The shell checks the same.
 */
export function isNodeName(name: string): boolean {
  return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(name)
}

/**
 * The built-in Tailscale node's name on the tailnet, as a settings row: the
 * operator's name, or empty for the default made from the device's host
 * name, which the field shows as its placeholder. Saving renames the running
 * node; when it cannot take the name now, the row says it applies after a
 * restart.
 */
export function TailscaleNodeNameRow({
  dictionary,
  tailscale,
}: {
  dictionary: Dictionary
  tailscale: Pick<AppTailscale, "nodeName" | "setNodeName">
}) {
  const copy = dictionary.nativeApp.settings.nodeName
  const id = useId()
  const [current, setCurrent] = useState<TailscaleNodeName>()
  const [draft, setDraft] = useState("")
  const [step, setStep] = useState<
    "idle" | "saving" | "saved" | "after_restart" | "failed"
  >("idle")

  useEffect(() => {
    let live = true
    tailscale.nodeName().then(
      (name) => {
        if (!live) return
        setCurrent(name)
        setDraft(name.custom ? name.name : "")
      },
      () => {}
    )
    return () => {
      live = false
    }
  }, [tailscale])

  const value = draft.trim().toLowerCase()
  const invalid = value !== "" && !isNodeName(value)
  const stored = current?.custom ? current.name : ""
  const changed = current !== undefined && value !== stored

  async function save(name: string | null) {
    setStep("saving")
    try {
      const result = await tailscale.setNodeName(name)
      setCurrent(result)
      setDraft(result.custom ? result.name : "")
      setStep(result.applied === "after_restart" ? "after_restart" : "saved")
    } catch {
      setStep("failed")
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    if (!changed || invalid || step === "saving") return
    void save(value === "" ? null : value)
  }

  const button = "h-8 flex-none text-[length:inherit]"
  const note =
    step === "after_restart"
      ? copy.afterRestart
      : step === "saved"
        ? copy.saved
        : null
  return (
    <form className="px-3 py-2.5" onSubmit={submit} noValidate>
      <label htmlFor={`${id}-name`} className="block">
        {copy.label}
      </label>
      <div className="mt-1.5 flex items-center gap-2">
        <Input
          id={`${id}-name`}
          dir="ltr"
          value={draft}
          placeholder={current?.defaultName}
          disabled={current === undefined}
          autoCapitalize="none"
          autoCorrect="off"
          autoComplete="off"
          spellCheck={false}
          aria-invalid={invalid || undefined}
          aria-describedby={`${id}-hint`}
          onChange={(event) => {
            setDraft(event.target.value)
            if (step !== "saving") setStep("idle")
          }}
        />
        {changed ? (
          <Button
            type="submit"
            size="sm"
            className={button}
            disabled={invalid || step === "saving"}
          >
            {copy.save}
          </Button>
        ) : current?.custom ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className={`${button} text-primary`}
            disabled={step === "saving"}
            onClick={() => void save(null)}
          >
            {copy.reset}
          </Button>
        ) : null}
      </div>
      <p
        id={`${id}-hint`}
        className={`mt-1.5 leading-5 text-pretty ${invalid ? "text-destructive" : "text-muted-foreground"}`}
      >
        {invalid ? copy.invalid : copy.hint}
      </p>
      {note ? (
        <p role="status" className="mt-1 leading-5 text-pretty">
          {note}
        </p>
      ) : null}
      {step === "failed" ? (
        <p role="alert" className="mt-1 leading-5 text-destructive">
          {copy.failed}
        </p>
      ) : null}
    </form>
  )
}
