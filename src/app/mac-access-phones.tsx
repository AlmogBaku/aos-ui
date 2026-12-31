import { useEffect, useId, useMemo, useState } from "react"
import { encode } from "uqr"

import { Button } from "@/components/ui/button"
import type { AppMacAccess, ShellMacPhone } from "@/host"
import type { Dictionary } from "@/lib/i18n/dictionary"

/** How often it looks whether a phone scanned the code. */
const LOOK_AGAIN = 2000

/**
 * The iPhones that may answer when an agent asks, each with Remove, and a row
 * that pairs one: a QR code the iPhone's own Camera opens AOS with. The code
 * works once, so it goes away when a phone used it.
 */
export function MacPhones({
  phones,
  access,
  busy,
  inUse,
  onPaired,
  remove,
  dictionary,
  rowClassName,
}: {
  phones: ShellMacPhone[]
  access: AppMacAccess
  busy: boolean
  /** An agent may use this Mac now, and could read a code off the screen. */
  inUse: boolean
  /** Reads the list again. */
  onPaired: () => Promise<void>
  remove: (id: string) => Promise<boolean>
  dictionary: Dictionary
  rowClassName: string
}) {
  const copy = dictionary.nativeApp.macAccess.phones
  const [pairing, setPairing] = useState<{ link: string; before: number }>()
  const [failed, setFailed] = useState(false)
  const id = useId()
  const link =
    pairing && !inUse && phones.length <= pairing.before
      ? pairing.link
      : undefined

  useEffect(() => {
    if (!link) return
    const timer = window.setInterval(() => void onPaired(), LOOK_AGAIN)
    return () => window.clearInterval(timer)
  }, [link, onPaired])

  const pair = async () => {
    setFailed(false)
    try {
      setPairing({ link: await access.pair(), before: phones.length })
    } catch {
      setFailed(true)
      // An agent may have been allowed since; the row then says so.
      await onPaired()
    }
  }

  return (
    <>
      {phones.map((phone) => (
        <div key={phone.id} className={rowClassName}>
          <p id={`${id}-${phone.id}`} className="min-w-0 truncate">
            <bdi>{phone.name}</bdi>
          </p>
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
      <div className={rowClassName}>
        <div className="min-w-0">
          <p id={id}>{copy.pair}</p>
          <p
            role="status"
            className="text-[0.6875rem] text-pretty text-muted-foreground"
          >
            {inUse ? copy.inUse : link ? copy.scan : copy.hint}
          </p>
        </div>
        {link ? (
          <Button
            size="sm"
            variant="outline"
            onClick={() => setPairing(undefined)}
          >
            {copy.cancel}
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
      {link ? <QrCode text={link} label={copy.code} /> : null}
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
