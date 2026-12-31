import { useCallback, useEffect, useId, useMemo, useState } from "react"
import { encode } from "uqr"

import { Button } from "@/components/ui/button"
import type { AppMacAccess, ShellMacPhone } from "@/host"
import type { Locale } from "@/lib/i18n/config"
import type { Dictionary } from "@/lib/i18n/dictionary"

import { DoneMark } from "./mac-approvals"

/** How often it looks whether a phone scanned the code. */
const LOOK_AGAIN = 2000
/**
 * When a shown code is made again: a minute before the Mac stops taking it
 * (`CODE` in `src-tauri/src/mac_agents.rs`).
 */
const RENEW_AFTER = 9 * 60_000

/**
 * The iPhones that may answer when an agent asks, each with Remove, and, while
 * agents can ask, a row that pairs one: a QR code the iPhone's own Camera opens AOS with. The code
 * works once, so a check mark takes its place when a phone used it. One that
 * stays on the screen is made again before it ends.
 */
export function MacPhones({
  phones,
  mayPair,
  access,
  busy,
  inUse,
  onPaired,
  remove,
  locale,
  dictionary,
  rowClassName,
}: {
  phones: ShellMacPhone[]
  /** Agents can ask for this Mac, so a phone may be added. */
  mayPair: boolean
  access: AppMacAccess
  busy: boolean
  /** An agent may use this Mac now, and could read a code off the screen. */
  inUse: boolean
  /** Reads the list again. */
  onPaired: () => Promise<void>
  remove: (id: string) => Promise<boolean>
  locale: Locale
  dictionary: Dictionary
  rowClassName: string
}) {
  const copy = dictionary.nativeApp.macAccess.phones
  const [pairing, setPairing] = useState<{
    link: string
    before: number
    made: number
  }>()
  const [failed, setFailed] = useState(false)
  const id = useId()
  const paired = pairing !== undefined && phones.length > pairing.before
  const shown = pairing && mayPair && !inUse && !paired ? pairing : undefined
  const count = phones.length
  const day = new Intl.DateTimeFormat(locale, { dateStyle: "medium" })

  const pair = useCallback(async () => {
    setFailed(false)
    try {
      const link = await access.pair()
      setPairing({ link, before: count, made: Date.now() })
    } catch {
      setPairing(undefined)
      setFailed(true)
      // An agent may have been allowed since; the row then says so.
      await onPaired()
    }
  }, [access, count, onPaired])

  useEffect(() => {
    if (!shown) return
    // By the clock, so a Mac that slept makes a new code once it wakes.
    const timer = window.setInterval(() => {
      if (Date.now() - shown.made >= RENEW_AFTER) void pair()
      else void onPaired()
    }, LOOK_AGAIN)
    return () => window.clearInterval(timer)
  }, [shown, pair, onPaired])

  return (
    <>
      {phones.map((phone) => (
        <div key={phone.id} className={rowClassName}>
          <div className="min-w-0">
            <p id={`${id}-${phone.id}`} className="truncate">
              <bdi>{phone.name}</bdi>
            </p>
            <p className="text-[0.6875rem] text-pretty text-muted-foreground">
              {copy.since.replace(
                "{date}",
                day.format(new Date(phone.paired * 1000))
              )}
            </p>
          </div>
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            aria-describedby={`${id}-${phone.id}`}
            onClick={() => {
              setPairing(undefined)
              void remove(phone.id)
            }}
          >
            {copy.remove}
          </Button>
        </div>
      ))}
      {mayPair ? (
        <div className={rowClassName}>
          <div className="min-w-0">
            <p id={id}>{copy.pair}</p>
            <p
              role="status"
              className="text-[0.6875rem] text-pretty text-muted-foreground"
            >
              {inUse ? copy.inUse : shown ? copy.scan : copy.hint}
            </p>
          </div>
          {shown || paired ? (
            <Button
              size="sm"
              variant="outline"
              onClick={() => setPairing(undefined)}
            >
              {paired ? copy.done : copy.cancel}
            </Button>
          ) : (
            <Button
              size="sm"
              variant="outline"
              disabled={inUse}
              aria-describedby={id}
              onClick={() => void pair()}
            >
              {copy.start}
            </Button>
          )}
        </div>
      ) : null}
      {shown ? <QrCode text={shown.link} label={copy.code} /> : null}
      {paired ? (
        <div
          role="status"
          className="flex flex-col items-center gap-2 px-3 py-5 text-center"
        >
          <DoneMark />
          <p>{copy.paired.replace("{phone}", phones.at(-1)?.name ?? "")}</p>
        </div>
      ) : null}
      {failed && !inUse ? (
        <p role="alert" className="px-3 py-2 text-destructive">
          {copy.failed}
        </p>
      ) : null}
    </>
  )
}

/** Dark on white in both themes, with the quiet edge cameras need. */
function QrCode({ text, label }: { text: string; label: string }) {
  const { size, path } = useMemo(() => {
    const { data, size } = encode(text, { border: 4 })
    const path = data
      .flatMap((row, y) =>
        row.map((dark, x) => (dark ? `M${x} ${y}h1v1h-1z` : ""))
      )
      .join("")
    return { size, path }
  }, [text])
  return (
    <div
      className="flex justify-center px-3 py-3"
      // It opens below the row, often past the end of the window.
      ref={(shown) => shown?.scrollIntoView?.({ block: "end" })}
    >
      <svg
        role="img"
        aria-label={label}
        viewBox={`0 0 ${size} ${size}`}
        shapeRendering="crispEdges"
        className="size-48 rounded-lg bg-white"
      >
        <path d={path} fill="black" />
      </svg>
    </div>
  )
}
