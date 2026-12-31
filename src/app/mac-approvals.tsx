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
  PAIR_REFUSED,
  type AppApprovals,
  type ShellMacQuestion,
  type ShellPairedMac,
} from "@/host"
import { getLocaleDirection, type Locale } from "@/lib/i18n/config"
import type { Dictionary } from "@/lib/i18n/dictionary"
import { cn } from "@/lib/utils"

import type { SettingsGroup } from "./app-notification-settings"
import styles from "./mac-approvals.module.css"

/** How often the open app looks for a question on the paired Macs. */
const LOOK_AGAIN = 3000
/** How long a good end, such as "it can use the Mac", stays before it clears itself. */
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
  const [done, setDone] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [reason, setReason] = useState<unknown>()

  useEffect(
    () =>
      approvals.listenForMacs((link) => {
        setFailed(false)
        setLink(link)
      }),
    [approvals]
  )

  useEffect(() => {
    if (!done) return
    const timer = window.setTimeout(() => setDone(undefined), doneFor)
    return () => window.clearTimeout(timer)
  }, [done, doneFor])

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
    } catch (error) {
      setReason(error)
      setFailed(true)
    }
    setBusy(false)
  }

  const finish = (said: string) => {
    feel("success")
    setDone(said)
  }

  if (link)
    return (
      <Ask
        locale={locale}
        title={copy.pairTitle.replace("{mac}", macName(link))}
        body={copy.pairBody}
        failed={
          !failed
            ? undefined
            : reason === PAIR_REFUSED.code
              ? copy.pairCodeEnded
              : reason === PAIR_REFUSED.inUse
                ? copy.pairInUse
                : copy.pairFailed.replace("{mac}", macName(link))
        }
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
              () => {
                setLink(undefined)
                finish(copy.paired.replace("{mac}", macName(link)))
              }
            )
          }
        >
          {busy ? copy.pairing : copy.pair}
        </Button>
      </Ask>
    )

  if (done)
    return (
      <Ask locale={locale} title={done} done>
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
        finish(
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

/** A check mark that draws itself. */
export function DoneMark() {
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

/**
 * Settings on an iPhone: the Macs it answers for and whether each still knows
 * it, or how to pair one.
 */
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
  const [macs, setMacs] = useState<ShellPairedMac[]>()
  const id = useId()
  useEffect(() => {
    let active = true
    const read = () =>
      void approvals.macs().then(
        (macs) => {
          if (active) setMacs(macs)
        },
        () => undefined
      )
    read()
    const timer = window.setInterval(read, LOOK_AGAIN)
    return () => {
      active = false
      window.clearInterval(timer)
    }
  }, [approvals])
  if (!macs) return null
  if (macs.length === 0)
    return (
      <Group heading={copy.macs} footnote={copy.noMacHint}>
        <p className="flex min-h-11 items-center px-3 text-muted-foreground">
          {copy.noMac}
        </p>
      </Group>
    )
  return (
    <Group heading={copy.macs} footnote={copy.macsHint}>
      {macs.map((mac) => (
        <div
          key={mac.id}
          className="flex min-h-11 items-center justify-between gap-4 px-3 py-1.5"
        >
          <div className="min-w-0">
            <p id={`${id}-${mac.id}`} className="truncate">
              <bdi>{mac.name}</bdi>
            </p>
            {mac.state ? (
              <p
                role="status"
                className={cn(
                  "text-sm text-pretty",
                  mac.state === "removed"
                    ? "text-destructive"
                    : "text-muted-foreground"
                )}
              >
                {copy.macState[mac.state]}
              </p>
            ) : null}
          </div>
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
