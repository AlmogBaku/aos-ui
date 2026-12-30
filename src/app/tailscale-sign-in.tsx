import { useEffect, useRef, useState, type ReactNode } from "react"
import { Copy, ExternalLink, LoaderCircle } from "lucide-react"

import { Button } from "@/components/ui/button"
import {
  asConnectError,
  type AppHost,
  type ConnectError,
  type TailscaleStatus,
} from "@/host"
import type { Locale } from "@/lib/i18n/config"
import type { Dictionary } from "@/lib/i18n/dictionary"

import { NativeScreen } from "./native-screen"

type Copy = Dictionary["nativeApp"]

/** What signing the built-in node in needs of the app host. */
export type SignInHost = Pick<AppHost, "tailscale" | "openExternal">

/**
 * Opens the node's sign-in page: in the in-app sheet where the app has one
 * (iOS, which keeps the person's Safari sign-ins), otherwise, or when the
 * sheet cannot open, in the browser.
 */
export function openSignInPage(host: SignInHost, url: string) {
  const sheet = host.tailscale.signInSheet
  if (!sheet) {
    host.openExternal(url)
    return
  }
  sheet.open().then(
    (shown) => {
      if (!shown) host.openExternal(url)
    },
    () => host.openExternal(url)
  )
}

/** A spinner and what is being waited on, announced politely. */
export function Waiting({ children }: { children: string }) {
  return (
    <p
      role="status"
      className="mt-4 flex items-center gap-2 text-sm text-muted-foreground"
    >
      <LoaderCircle
        aria-hidden
        className="size-4 flex-none animate-spin motion-reduce:animate-none"
      />
      <span>{children}</span>
    </p>
  )
}

/** States while the built-in node is on its way to running. */
const SIGNING_IN = new Set<TailscaleStatus["signIn"]>([
  "off",
  "starting",
  "needs_login",
  "needs_approval",
])

/**
 * Starts the built-in node (a started one only answers), follows its state
 * until it runs or stops, and, with `openOnce`, opens each new sign-in link in
 * the system browser once. A failed read is a failed start; `retry` starts
 * again.
 */
export function useNodeSignIn(
  host: SignInHost,
  { pollInterval, openOnce }: { pollInterval: number; openOnce: boolean }
) {
  const [status, setStatus] = useState<TailscaleStatus>()
  const [failure, setFailure] = useState<ConnectError>()
  const [attempt, setAttempt] = useState(0)
  // Counts reads, so an unchanged answer still schedules the next one.
  const [reads, setReads] = useState(0)
  const opened = useRef<string | null>(null)

  useEffect(() => {
    let active = true
    host.tailscale.start().then(
      (next) => {
        if (active) setStatus(next)
      },
      (error: unknown) => {
        if (active) setFailure(asConnectError(error))
      }
    )
    return () => {
      active = false
    }
  }, [host, attempt])

  useEffect(() => {
    if (!status || !SIGNING_IN.has(status.signIn)) return
    let active = true
    const timer = setTimeout(() => {
      host.tailscale.status().then(
        (next) => {
          if (!active) return
          setStatus(next)
          setReads((count) => count + 1)
        },
        (error: unknown) => {
          if (active) setFailure(asConnectError(error))
        }
      )
    }, pollInterval)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [host, status, reads, pollInterval])

  const signInUrl = status?.signIn === "needs_login" ? status.signInUrl : null
  useEffect(() => {
    if (openOnce && signInUrl && opened.current !== signInUrl) {
      opened.current = signInUrl
      openSignInPage(host, signInUrl)
    }
  }, [host, signInUrl, openOnce])

  // Past the sign-in page, the sheet that showed it has done its work.
  const pastSignInPage = status !== undefined && status.signIn !== "needs_login"
  useEffect(() => {
    if (pastSignInPage) void host.tailscale.signInSheet?.close().catch(() => {})
  }, [host, pastSignInPage])

  return {
    status,
    failure,
    signInUrl,
    retry() {
      setStatus(undefined)
      setFailure(undefined)
      setAttempt((count) => count + 1)
    },
  }
}

/** The sign-in link, for opening it on another device. */
function SignInLink({ url, copy }: { url: string; copy: Copy }) {
  const signIn = copy.onboarding.signIn
  const [copied, setCopied] = useState(false)
  return (
    <div className="mt-4 flex items-center gap-2 rounded-lg border border-border bg-muted/40 py-1 ps-3 pe-1">
      <code
        dir="ltr"
        className="min-w-0 flex-1 truncate text-xs text-muted-foreground select-text"
      >
        {url}
      </code>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={copied ? signIn.copied : signIn.copyLink}
        title={copied ? signIn.copied : signIn.copyLink}
        onClick={() => {
          void navigator.clipboard
            ?.writeText(url)
            .then(() => setCopied(true))
            .catch(() => undefined)
        }}
      >
        <Copy aria-hidden />
      </Button>
    </div>
  )
}

/**
 * The screens of a sign-in that has not reached `running`: the failure, the
 * sign-in link, the approval wait, and the start. `text` names the link
 * and start screens; `opened` says the link already opened by itself, so
 * its button opens it again, and otherwise the button is the way to open
 * it. `actions` follow each screen's own button.
 */
export function NodeSignInSteps({
  locale,
  copy,
  host,
  signIn: { status, failure, signInUrl, retry },
  text,
  opened,
  actions,
}: {
  locale: Locale
  copy: Copy
  host: SignInHost
  signIn: ReturnType<typeof useNodeSignIn>
  text: {
    startingTitle: string
    starting: string
    /** Said above the start's wait, when there is something to explain. */
    startingBody?: ReactNode
    title: string
    body: ReactNode
  }
  opened: boolean
  actions: ReactNode
}) {
  const signIn = copy.onboarding.signIn

  if (failure || status?.signIn === "stopped")
    return (
      <NativeScreen locale={locale} title={signIn.failedTitle} focusTitle>
        <div role="alert" className="mt-3 text-sm leading-6">
          <p className="text-destructive">{signIn.failedBody}</p>
          {failure?.detail ? (
            <p className="mt-1 text-xs text-muted-foreground" dir="auto">
              {copy.address.details}: {failure.detail}
            </p>
          ) : null}
        </div>
        <div className="mt-5 flex flex-wrap gap-2">
          <Button onClick={retry}>{signIn.retry}</Button>
          {actions}
        </div>
      </NativeScreen>
    )

  if (signInUrl)
    return (
      <NativeScreen locale={locale} title={text.title} focusTitle>
        <p className="mt-2 text-sm leading-6 text-muted-foreground">
          {text.body}
        </p>
        <SignInLink url={signInUrl} copy={copy} />
        <Waiting>{signIn.waiting}</Waiting>
        <div className="mt-5 flex flex-wrap gap-2">
          <Button
            variant={opened ? "outline" : "default"}
            onClick={() => openSignInPage(host, signInUrl)}
          >
            <ExternalLink aria-hidden />
            {opened ? signIn.reopen : signIn.open}
          </Button>
          {actions}
        </div>
      </NativeScreen>
    )

  if (status?.signIn === "needs_approval")
    return (
      <NativeScreen locale={locale} title={signIn.approvalTitle} focusTitle>
        <p className="mt-2 text-sm leading-6 text-muted-foreground">
          {signIn.approvalBody}
        </p>
        <Waiting>{signIn.approvalWaiting}</Waiting>
        <div className="mt-5 flex flex-wrap gap-2">{actions}</div>
      </NativeScreen>
    )

  return (
    <NativeScreen locale={locale} title={text.startingTitle} focusTitle>
      {text.startingBody ? (
        <p className="mt-2 text-sm leading-6 text-muted-foreground">
          {text.startingBody}
        </p>
      ) : null}
      <Waiting>{text.starting}</Waiting>
      <div className="mt-5 flex flex-wrap gap-2">{actions}</div>
    </NativeScreen>
  )
}

/**
 * The built-in node was signed out of its tailnet (removed in the admin
 * console, or its key expired) while a server is stored: sign it in again
 * and keep the server. The link opens only on a press, since nobody asked
 * for this screen. Once the node runs, `onSignedIn` continues (connecting
 * the stored server again, or reloading the workspace); "Use a different
 * server" forgets the stored one.
 */
export function TailscaleSignInAgain({
  locale,
  dictionary,
  host,
  origin,
  pollInterval = 2000,
  onSignedIn,
  onUseOther,
}: {
  locale: Locale
  dictionary: Dictionary
  host: SignInHost
  origin: string
  pollInterval?: number
  /** Runs once the node runs; the screen says it reconnects meanwhile. */
  onSignedIn: () => void
  onUseOther: () => void
}) {
  const copy = dictionary.nativeApp
  const text = copy.signInAgain
  const signIn = useNodeSignIn(host, { pollInterval, openOnce: false })
  const running = signIn.status?.signIn === "running"
  const continued = useRef(false)
  useEffect(() => {
    if (running && !continued.current) {
      continued.current = true
      onSignedIn()
    }
  }, [running, onSignedIn])

  const useOther = (
    <Button variant="ghost" onClick={onUseOther}>
      {text.useOther}
    </Button>
  )

  if (running)
    return (
      <NativeScreen locale={locale} title={text.title}>
        <Waiting>{text.connecting}</Waiting>
      </NativeScreen>
    )

  const body = (
    <>
      {text.body}
      {/* Starts the line in either locale; the address reads left to right. */}
      <span className="mt-2 block truncate text-foreground">
        <bdi dir="ltr">{origin}</bdi>
      </span>
    </>
  )
  return (
    <NodeSignInSteps
      locale={locale}
      copy={copy}
      host={host}
      signIn={signIn}
      text={{
        startingTitle: text.title,
        starting: text.starting,
        startingBody: body,
        title: text.title,
        body,
      }}
      opened={false}
      actions={useOther}
    />
  )
}
