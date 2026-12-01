import { Check, Copy } from "lucide-react"
import { useState, type ReactNode } from "react"

import type { ViewLabels } from "../locale"
import { cn } from "../ui/cn"
import { IconButton } from "../ui/icon-button"

/**
 * The older copy path, through a selection, for a frame whose page does not
 * delegate the Clipboard API to it. It returns focus to where it was.
 */
function copyBySelection(text: string) {
  const focused = document.activeElement
  const field = document.createElement("textarea")
  field.value = text
  field.readOnly = true
  field.style.position = "fixed"
  field.style.opacity = "0"
  document.body.append(field)
  field.select()
  try {
    if (!document.execCommand("copy")) throw new Error("Copy was refused")
  } finally {
    field.remove()
    if (focused instanceof HTMLElement) focused.focus()
  }
}

/** Copies `text`; its label and a status line say how that went. */
export function CopyButton({
  text,
  labels,
  label = labels.copy,
}: {
  text: string
  labels: ViewLabels["artifact"]
  label?: string
}) {
  const [outcome, setOutcome] = useState<"copied" | "copyFailed">()
  // A page without the clipboard has no `navigator.clipboard` at all.
  const copy = () =>
    Promise.resolve(text)
      .then((value) => navigator.clipboard.writeText(value))
      .catch(() => copyBySelection(text))
      .then(
        () => setOutcome("copied"),
        () => setOutcome("copyFailed")
      )
  return (
    <>
      <IconButton
        label={outcome ? labels[outcome] : label}
        onClick={() => void copy()}
      >
        {outcome === "copied" ? <Check /> : <Copy />}
      </IconButton>
      <span className="sr-only" role="status">
        {outcome ? labels[outcome] : null}
      </span>
    </>
  )
}

/**
 * Code with a Copy over its corner, shown on hover or focus, and always on a
 * screen without hover. The corner is the code's own end, since code reads
 * left to right on either page and its lines start at the other side.
 */
export function CopyOver({
  text,
  labels,
  label,
  className,
  children,
}: {
  text: string
  labels: ViewLabels["artifact"]
  label?: string
  className?: string
  children: ReactNode
}) {
  return (
    <div dir="ltr" className={cn("group relative", className)}>
      {children}
      <div className="absolute end-2 top-2 rounded-md bg-muted opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100 motion-reduce:transition-none [@media(hover:none)]:opacity-100">
        <CopyButton text={text} labels={labels} label={label} />
      </div>
    </div>
  )
}
