import { useState } from "react"

import { Button } from "@/components/ui/button"
import type { AppTailscale, ConnectionMode, ForgetResult } from "@/host"
import { cn } from "@/lib/utils"
import type { Dictionary } from "@/lib/i18n/dictionary"

import { TailscaleNodeNameRow } from "./tailscale-node-name"

/**
 * The deployment address as rows of a settings group, how the app reaches
 * it, and the ways to leave it: **Change address**, and, through the built-in
 * Tailscale node, its name on the tailnet and **Sign out of Tailscale**.
 * Each way out asks first; then the shell
 * forgets the address (signing the node out before) and ends its grant. On
 * macOS the app restarts, and the next launch asks how to connect; on iOS
 * the page reloads into the address entry (`onForgotten`). Text takes the
 * size of the group it sits in.
 */
/** A page load starts the app over: with nothing stored, at the address entry. */
const reloadPage = () => window.location.reload()

export function ServerAddressSettings({
  dictionary,
  origin,
  forget,
  mode = null,
  login = null,
  signOut,
  tailscale,
  onForgotten = reloadPage,
  pushButtons = false,
}: {
  dictionary: Dictionary
  origin: string
  forget: () => Promise<ForgetResult>
  /** How the app reaches the deployment. */
  mode?: ConnectionMode | null
  /** The built-in Tailscale node's login. */
  login?: string | null
  /** Signs the built-in Tailscale node out. */
  signOut?: () => Promise<unknown>
  /** The built-in Tailscale node's name on the tailnet. */
  tailscale?: Pick<AppTailscale, "nodeName" | "setNodeName">
  /** The address is forgotten in this run (iOS): go to the address entry. */
  onForgotten?: () => void
  /** Draws the actions as a Mac does, as buttons at the end of their row. */
  pushButtons?: boolean
}) {
  const copy = dictionary.nativeApp.settings
  const [step, setStep] = useState<
    | "idle"
    | "confirm-change"
    | "confirm-sign-out"
    | "working"
    | "failed"
    | "sign-out-failed"
  >("idle")
  const [asked, setAsked] = useState<"change" | "sign-out">("change")
  const canSignOut = mode === "tailscale" && signOut !== undefined

  async function leave() {
    setStep("working")
    if (asked === "sign-out") {
      try {
        await signOut?.()
      } catch {
        setStep("sign-out-failed")
        return
      }
    }
    let result: ForgetResult
    try {
      result = await forget()
    } catch {
      setStep("failed")
      return
    }
    // "restarting": the app is going away; nothing more to show.
    if (result === "forgotten") onForgotten()
  }

  const asking =
    step === "confirm-change" ||
    step === "confirm-sign-out" ||
    step === "working"
  const button = "h-7 flex-none text-[length:inherit]"
  const via =
    mode === "tailscale"
      ? login
        ? copy.tailscaleAs.replace("{login}", login)
        : null
      : mode === "device"
        ? copy.deviceTailscale
        : null
  // A phone gives each action a row of its own; a Mac sets both at the end of
  // one.
  const action = pushButtons
    ? button
    : "h-auto w-full justify-start rounded-none px-3 text-[length:inherit] font-normal text-primary"
  const actions = (
    <>
      <Button
        size="sm"
        variant={pushButtons ? "outline" : "ghost"}
        className={action}
        onClick={() => {
          setAsked("change")
          setStep("confirm-change")
        }}
      >
        {copy.change}
      </Button>
      {canSignOut ? (
        <Button
          size="sm"
          variant={pushButtons ? "outline" : "ghost"}
          className={cn(action, "text-destructive")}
          onClick={() => {
            setAsked("sign-out")
            setStep("confirm-sign-out")
          }}
        >
          {copy.signOut}
        </Button>
      ) : null}
    </>
  )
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
      {via ? (
        <div className="flex min-h-11 items-center justify-between gap-3 px-3 py-1.5">
          <span className="flex-none">{copy.connectsThrough}</span>
          <span className="min-w-0 truncate text-muted-foreground select-text">
            {via}
          </span>
        </div>
      ) : null}
      {mode === "tailscale" && tailscale ? (
        <TailscaleNodeNameRow dictionary={dictionary} tailscale={tailscale} />
      ) : null}
      {asking ? (
        <div className="px-3 py-3">
          <p className="leading-5 text-pretty">
            {asked === "sign-out" ? copy.signOutConfirm : copy.confirm}
          </p>
          <div className="mt-2.5 flex justify-end gap-2">
            <Button
              size="sm"
              variant="ghost"
              className={button}
              disabled={step === "working"}
              onClick={() => setStep("idle")}
            >
              {copy.cancel}
            </Button>
            <Button
              size="sm"
              variant="destructive"
              className={button}
              disabled={step === "working"}
              onClick={() => void leave()}
            >
              {asked === "sign-out" ? copy.signOutAction : copy.confirmAction}
            </Button>
          </div>
        </div>
      ) : pushButtons ? (
        <div className="flex min-h-11 flex-wrap items-center justify-end gap-2 px-3 py-2">
          {actions}
        </div>
      ) : (
        actions
      )}
      {step === "failed" || step === "sign-out-failed" ? (
        <p role="alert" className="px-3 py-2.5 text-destructive">
          {step === "failed" ? copy.forgetFailed : copy.signOutFailed}
        </p>
      ) : null}
    </>
  )
}
