import { AgentTile } from "@/components/agent-icons/agent-tile"
import { useId, useRef, useState, type FormEvent, type ReactNode } from "react"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  asConnectError,
  type ConnectError,
  type ConnectErrorCode,
  type ConnectResult,
} from "@/host"
import type { Locale } from "@/lib/i18n/config"
import type { Dictionary } from "@/lib/i18n/dictionary"

import { NativeScreen } from "./native-screen"

type Copy = Dictionary["nativeApp"]

// Every refusal the shell can give has its own message in both locales.
type _EveryCode =
  Copy["errors"] extends Record<ConnectErrorCode, string>
    ? Record<ConnectErrorCode, string> extends Copy["errors"]
      ? true
      : never
    : never
const _everyCode: _EveryCode = true
void _everyCode

/** Why the shell refused, in words, and its detail as a secondary line. */
export function ConnectErrorMessage({
  id,
  copy,
  error,
  children,
}: {
  id: string
  copy: Copy
  error: ConnectError
  /** The next step, when there is one to offer. */
  children?: ReactNode
}) {
  return (
    <div id={id} role="alert" className="mt-3 text-sm leading-6">
      <p className="text-destructive">{copy.errors[error.code]}</p>
      {error.detail ? (
        <p className="mt-1 text-xs text-muted-foreground" dir="auto">
          {copy.address.details}: {error.detail}
        </p>
      ) : null}
      {children}
    </div>
  )
}

/**
 * Onboarding's "With an address" screen: one field, which the shell
 * validates (`connect`) and stores only once the deployment answered as one.
 * A refusal keeps what was typed and says why; nothing is stored then.
 */
export function ServerAddressScreen({
  locale,
  dictionary,
  connect,
  onConnected,
  onBack,
}: {
  locale: Locale
  dictionary: Dictionary
  connect: (address: string) => Promise<ConnectResult>
  onConnected: (result: ConnectResult) => void
  /** Back to onboarding's choices. */
  onBack?: () => void
}) {
  const copy = dictionary.nativeApp
  const fieldId = useId()
  const errorId = useId()
  const field = useRef<HTMLInputElement>(null)
  const [address, setAddress] = useState("")
  const [checking, setChecking] = useState(false)
  const [error, setError] = useState<ConnectError>()

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (checking) return
    setChecking(true)
    setError(undefined)
    let result: ConnectResult
    try {
      result = await connect(address.trim())
    } catch (refusal) {
      setChecking(false)
      setError(asConnectError(refusal))
      field.current?.focus()
      return
    }
    setChecking(false)
    onConnected(result)
  }

  return (
    <NativeScreen locale={locale} title={copy.address.title} focusTitle>
      <p className="mt-2 text-sm leading-6 text-muted-foreground">
        {copy.address.body}
      </p>
      <form className="mt-5" onSubmit={(event) => void submit(event)}>
        <label className="text-sm font-medium" htmlFor={fieldId}>
          {copy.address.label}
        </label>
        <Input
          ref={field}
          id={fieldId}
          className="mt-2"
          // Text, not `url`: the shell judges the address, and each refusal
          // says why in the app's words, not the browser's.
          type="text"
          inputMode="url"
          autoComplete="url"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          // An address reads left to right in either locale.
          dir="ltr"
          required
          placeholder={copy.address.placeholder}
          value={address}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          onChange={(event) => setAddress(event.target.value)}
        />
        {error ? (
          <ConnectErrorMessage id={errorId} copy={copy} error={error} />
        ) : null}
        <div className="mt-5 flex flex-wrap gap-2">
          <Button type="submit" disabled={checking}>
            {checking ? copy.address.checking : copy.address.submit}
          </Button>
          {onBack ? (
            <Button variant="ghost" disabled={checking} onClick={onBack}>
              {copy.onboarding.back}
            </Button>
          ) : null}
        </div>
      </form>
    </NativeScreen>
  )
}

/**
 * The app's screen when the stored deployment did not answer at launch: the
 * reason, a retry (`connect` to the stored address again), and a way to
 * change the address, which asks for a new one (`NativeAppStart` says when
 * that forgets the stored one first).
 */
export function LaunchFailureScreen({
  locale,
  dictionary,
  origin,
  error: launchError,
  connect,
  onConnected,
  onChangeAddress,
}: {
  locale: Locale
  dictionary: Dictionary
  origin: string
  error: ConnectError
  connect: (address: string) => Promise<ConnectResult>
  onConnected: (result: ConnectResult) => void
  onChangeAddress: () => void
}) {
  const copy = dictionary.nativeApp
  const errorId = useId()
  const [checking, setChecking] = useState(false)
  const [error, setError] = useState(launchError)

  async function retry() {
    setChecking(true)
    let result: ConnectResult
    try {
      result = await connect(origin)
    } catch (refusal) {
      setChecking(false)
      setError(asConnectError(refusal))
      return
    }
    setChecking(false)
    onConnected(result)
  }

  return (
    <NativeScreen locale={locale} title={copy.launch.title}>
      <p className="mt-2 text-sm text-muted-foreground" dir="ltr">
        {origin}
      </p>
      <ConnectErrorMessage id={errorId} copy={copy} error={error} />
      <div className="mt-5 flex flex-wrap gap-2">
        <Button disabled={checking} onClick={() => void retry()}>
          {checking ? copy.address.checking : copy.launch.retry}
        </Button>
        <Button variant="outline" disabled={checking} onClick={onChangeAddress}>
          {copy.launch.change}
        </Button>
      </div>
    </NativeScreen>
  )
}

/** While the shell reaches a stored deployment at launch, which can take a while. */
export function LaunchWaitingScreen({
  locale,
  dictionary,
}: {
  locale: Locale
  dictionary: Dictionary
}) {
  return (
    <main
      className="flex min-h-dvh flex-col items-center justify-center gap-5 bg-background text-muted-foreground"
      role="status"
      dir={locale === "he" ? "rtl" : "ltr"}
    >
      {/* An Agent already awake; the words come only when it takes a while. */}
      <AgentTile
        avatar="peak/violet"
        size={88}
        state="running"
        className="overflow-hidden rounded-full"
      />
      <span className="animate-in fill-mode-both [animation-delay:1500ms] [animation-duration:400ms] fade-in motion-reduce:animate-none">
        {dictionary.nativeApp.launch.waiting}
      </span>
    </main>
  )
}
