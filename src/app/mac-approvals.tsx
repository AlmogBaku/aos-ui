import { useEffect, useId, useState, type ReactNode } from "react"

import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import {
  currentHost,
  feel,
  type AppApprovals,
  type ShellMacQuestion,
  type ShellPairedMac,
} from "@/host"
import { getLocaleDirection, type Locale } from "@/lib/i18n/config"
import type { Dictionary } from "@/lib/i18n/dictionary"

import type { SettingsGroup } from "./app-notification-settings"
import styles from "./mac-approvals.module.css"

/** How often the open app looks for a question on the paired Macs. */
const LOOK_AGAIN = 3000
/** How long "it can use the Mac" stays before it clears itself. */
const DONE_FOR = 1800

/** The name the Mac's QR code gives it, to ask about before pairing. */
const macName = (link: string) => new URL(link).searchParams.get("name") ?? ""

/**
 * On an iPhone, over whatever is open: asks before it pairs with the Mac
 * whose QR code the Camera read, and shows what an agent asks of a paired
 * Mac. Allow asks for Face ID, in the shell.
 */
export function MacApprovals({
  locale,
  dictionary,
  interval = LOOK_AGAIN,
  doneFor = DONE_FOR,
}: {
  locale: Locale
  dictionary: Dictionary
  interval?: number
  doneFor?: number
}) {
  const [host] = useState(currentHost)
  const approvals = host.kind === "app" ? host.approvals : undefined
  return approvals ? (
    <Asking
      approvals={approvals}
      locale={locale}
      dictionary={dictionary}
      interval={interval}
      doneFor={doneFor}
    />
  ) : null
}

function Asking({
  approvals,
  locale,
  dictionary,
  interval,
  doneFor,
}: {
  approvals: AppApprovals
  locale: Locale
  dictionary: Dictionary
  interval: number
  doneFor: number
}) {
  const copy = dictionary.nativeApp.approvals
  const [link, setLink] = useState<string>()
  const [question, setQuestion] = useState<ShellMacQuestion>()
  const [answered, setAnswered] = useState<string>()
  const [allowed, setAllowed] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)

  useEffect(
    () =>
      approvals.listenForMacs((link) => {
        setFailed(false)
        setLink(link)
      }),
    [approvals]
  )

  useEffect(() => {
    if (!allowed) return
    const timer = window.setTimeout(() => setAllowed(undefined), doneFor)
    return () => window.clearTimeout(timer)
  }, [allowed, doneFor])

  useEffect(() => {
    let active = true
    let timer: number | undefined
    const look = async () => {
      if (document.visibilityState === "visible") {
        const found = await approvals.questions().catch(() => [])
        if (active) setQuestion(found[0])
      }
      if (active) timer = window.setTimeout(() => void look(), interval)
    }
    void look()
    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [approvals, interval])

  const attempt = async (action: () => Promise<unknown>, done: () => void) => {
    setBusy(true)
    setFailed(false)
    try {
      await action()
      done()
    } catch {
      setFailed(true)
    }
    setBusy(false)
  }

  if (link)
    return (
      <Ask
        locale={locale}
        title={copy.pairTitle.replace("{mac}", macName(link))}
        body={copy.pairBody}
        failed={failed ? copy.pairFailed : undefined}
      >
        <Button
          variant="outline"
          disabled={busy}
          onClick={() => {
            setFailed(false)
            setLink(undefined)
          }}
        >
          {copy.cancel}
        </Button>
        <Button
          disabled={busy}
          onClick={() =>
            void attempt(
              () => approvals.pair(link),
              () => setLink(undefined)
            )
          }
        >
          {copy.pair}
        </Button>
      </Ask>
    )

  if (allowed)
    return (
      <Ask locale={locale} title={allowed} done>
        {null}
      </Ask>
    )
  if (!question || question.id === answered) return null
  const answer = (yes: boolean) =>
    void attempt(
      () => approvals.answer(question.id, yes),
      () => {
        setAnswered(question.id)
        if (!yes) return
        feel("success")
        setAllowed(
          copy.allowed
            .replace("{agent}", question.agent)
            .replace("{mac}", question.mac)
        )
      }
    )
  return (
    <Ask
      locale={locale}
      title={copy.title
        .replace("{agent}", question.agent)
        .replace("{mac}", question.mac)}
      body={copy.body.replace("{time}", copy.hours[question.hours])}
      failed={
        question.locked ? copy.locked : failed ? copy.answerFailed : undefined
      }
    >
      <Button variant="outline" disabled={busy} onClick={() => answer(false)}>
        {copy.deny}
      </Button>
      <Button disabled={busy || question.locked} onClick={() => answer(true)}>
        {copy.allow}
      </Button>
    </Ask>
  )
}

function Ask({
  locale,
  title,
  body,
  failed,
  done,
  children,
}: {
  locale: Locale
  title: string
  body?: string
  failed?: string
  /** Only says how it ended, with a mark that draws itself. */
  done?: boolean
  children: ReactNode
}) {
  return (
    <AlertDialog open>
      <AlertDialogContent size="sm" dir={getLocaleDirection(locale)}>
        <AlertDialogHeader>
          {done ? <DoneMark /> : null}
          <AlertDialogTitle>{title}</AlertDialogTitle>
          {body ? (
            <AlertDialogDescription>{body}</AlertDialogDescription>
          ) : null}
          {failed ? (
            <p role="alert" className="text-sm text-pretty text-destructive">
              {failed}
            </p>
          ) : null}
        </AlertDialogHeader>
        {done ? null : <AlertDialogFooter>{children}</AlertDialogFooter>}
      </AlertDialogContent>
    </AlertDialog>
  )
}

function DoneMark() {
  return (
    <svg
      viewBox="0 0 48 48"
      className={styles.done}
      aria-hidden="true"
      fill="none"
    >
      <circle cx="24" cy="24" r="22" />
      <path d="M15 24.5l6.5 6.5L33.5 18" pathLength={1} />
    </svg>
  )
}

/** Settings on an iPhone: the Macs it answers for, once there is one. */
export function PairedMacs({
  approvals,
  dictionary,
  group: Group,
}: {
  approvals: AppApprovals
  dictionary: Dictionary
  group: SettingsGroup
}) {
  const copy = dictionary.nativeApp.approvals
  const [macs, setMacs] = useState<ShellPairedMac[]>([])
  const id = useId()
  useEffect(() => {
    let active = true
    approvals.macs().then(
      (macs) => {
        if (active) setMacs(macs)
      },
      () => undefined
    )
    return () => {
      active = false
    }
  }, [approvals])
  if (macs.length === 0) return null
  return (
    <Group heading={copy.macs} footnote={copy.macsHint}>
      {macs.map((mac) => (
        <div
          key={mac.id}
          className="flex min-h-11 items-center justify-between gap-4 px-3 py-1.5"
        >
          <p id={`${id}-${mac.id}`} className="min-w-0 truncate">
            <bdi>{mac.name}</bdi>
          </p>
          <Button
            variant="outline"
            aria-describedby={`${id}-${mac.id}`}
            onClick={() =>
              void approvals.remove(mac.id).then(setMacs, () => undefined)
            }
          >
            {copy.remove}
          </Button>
        </div>
      ))}
    </Group>
  )
}
