import {
  useEffect,
  useId,
  useRef,
  useState,
  type ComponentProps,
  type FormEvent,
  type ReactNode,
} from "react"
import { Check, ChevronDown, LoaderCircle } from "lucide-react"

import { AgentTile } from "@/components/agent-icons/agent-tile"
import { Button } from "@/components/ui/button"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
import { Input } from "@/components/ui/input"
import {
  asConnectError,
  type ConnectError,
  type ConnectionMode,
  type ConnectResult,
  type TailnetServer,
  type TailscaleStatus,
} from "@/host"
import type { Locale } from "@/lib/i18n/config"
import type { Dictionary } from "@/lib/i18n/dictionary"
import { cn } from "@/lib/utils"

import type { OnboardingHost } from "./onboarding"
import { finished, reducedMotion } from "./onboarding-motion"
import styles from "./onboarding-phone.module.css"
import { ConnectErrorMessage } from "./server-address-screen"
import { openSignInPage, useNodeSignIn } from "./tailscale-sign-in"

type Copy = Dictionary["nativeApp"]
type Connect = (address: string, mode: ConnectionMode) => Promise<void>

/**
 * Onboarding on iOS: a welcome that shows agents at work, the built-in
 * Tailscale sign-in, and the tap on a server that connects it; or a typed
 * address. The picture stays through the steps, and once a server is
 * connected (`leaving`) it moves to where the workspace's list will stand and
 * fades into it, then `onLeft` runs. The picture is decoration.
 */
export function PhoneOnboarding({
  locale,
  dictionary,
  host,
  leaving,
  onConnected,
  onLeft,
  pollInterval = 1000,
}: {
  locale: Locale
  dictionary: Dictionary
  host: OnboardingHost
  leaving: boolean
  onConnected: (result: ConnectResult) => void
  onLeft: () => void
  /** How often the built-in node's state is read while it signs in. */
  pollInterval?: number
}) {
  const copy = dictionary.nativeApp
  const text = copy.onboarding.phone
  const [step, setStep] = useState<"welcome" | "tailscale" | "address">(
    "welcome"
  )
  const [reaching, setReaching] = useState(false)
  const cover = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!leaving) return
    let active = true
    void fadeIn(cover.current).then(() => {
      if (active) onLeft()
    })
    return () => {
      active = false
    }
  }, [leaving, onLeft])

  const connect: Connect = async (address, mode) => {
    setReaching(true)
    try {
      onConnected(await host.connect(address, mode))
    } finally {
      setReaching(false)
    }
  }
  const back = () => setStep("welcome")

  return (
    <>
      <main
        className={styles.stage}
        dir={locale === "he" ? "rtl" : "ltr"}
        data-step={step}
        data-reaching={reaching || undefined}
        data-leaving={leaving || undefined}
      >
        <div className={styles.picture} aria-hidden="true">
          <AgentsAtWork words={text.picture} playing={step === "welcome"} />
        </div>
        <div className={styles.panel} inert={leaving ? true : undefined}>
          {step === "welcome" ? (
            <PhoneStep title={text.title} body={text.body}>
              <BigButton onClick={() => setStep("tailscale")}>
                {text.tailscale}
              </BigButton>
              <BigButton variant="ghost" onClick={() => setStep("address")}>
                {text.address}
              </BigButton>
            </PhoneStep>
          ) : step === "address" ? (
            <AddressStep
              copy={copy}
              deviceTailscale={host.tailscaleAtLaunch.deviceTailscale}
              connect={connect}
              onBack={back}
            />
          ) : (
            <TailscaleStep
              copy={copy}
              host={host}
              pollInterval={pollInterval}
              connect={connect}
              onBack={back}
              onAddress={() => setStep("address")}
            />
          )}
        </div>
      </main>
      <div ref={cover} aria-hidden="true" className={styles.cover} />
    </>
  )
}

/** Fades to the workspace's background, late enough to see the cards move. */
async function fadeIn(cover: HTMLElement | null) {
  if (!cover?.animate || reducedMotion()) return
  const timing = { duration: 350, delay: 650, fill: "forwards" } as const
  await finished(
    cover.animate(
      [
        { visibility: "visible", opacity: 0 },
        { visibility: "visible", opacity: 1 },
      ],
      timing
    ),
    timing
  )
}

/** One step: its heading, which takes focus so it is read, and its actions. */
function PhoneStep({
  title,
  body,
  focusTitle = true,
  children,
}: {
  title: string
  body?: ReactNode
  focusTitle?: boolean
  children: ReactNode
}) {
  const heading = useRef<HTMLHeadingElement>(null)
  const titleId = useId()
  useEffect(() => {
    if (focusTitle) heading.current?.focus()
  }, [focusTitle, title])
  return (
    <section key={title} aria-labelledby={titleId} className={styles.step}>
      <h1
        ref={heading}
        id={titleId}
        tabIndex={-1}
        className="text-3xl leading-tight font-semibold tracking-tight text-balance outline-none"
      >
        {title}
      </h1>
      {body ? (
        <div className="mt-2 text-base leading-6 text-pretty text-muted-foreground">
          {body}
        </div>
      ) : null}
      <div className="mt-6 flex flex-col gap-2">{children}</div>
    </section>
  )
}

function BigButton({ className, ...props }: ComponentProps<typeof Button>) {
  return (
    <Button
      type="button"
      {...props}
      className={cn("h-13 w-full rounded-2xl text-base", className)}
    />
  )
}

function Busy({ children }: { children: string }) {
  return (
    <p
      role="status"
      className="flex h-13 items-center gap-3 text-base text-muted-foreground"
    >
      <Spinner />
      {children}
    </p>
  )
}

function Spinner() {
  return (
    <LoaderCircle
      aria-hidden
      className="size-5 flex-none animate-spin text-primary motion-reduce:animate-none"
    />
  )
}

/** Signs the built-in node in, then shows its tailnet's servers. */
function TailscaleStep({
  copy,
  host,
  pollInterval,
  connect,
  onBack,
  onAddress,
}: {
  copy: Copy
  host: OnboardingHost
  pollInterval: number
  connect: Connect
  onBack: () => void
  onAddress: () => void
}) {
  const { status, failure, signInUrl, retry } = useNodeSignIn(host, {
    pollInterval,
    openOnce: true,
  })
  const text = copy.onboarding.phone
  const signIn = copy.onboarding.signIn
  const back = (
    <BigButton variant="ghost" onClick={onBack}>
      {copy.onboarding.back}
    </BigButton>
  )

  if (status?.signIn === "running")
    return (
      <ServersStep
        copy={copy}
        status={status}
        refresh={() => host.tailscale.status()}
        connect={(address) => connect(address, "tailscale")}
        onAddress={onAddress}
        onSignOut={() => {
          void host.tailscale.signOut().finally(onBack)
        }}
      />
    )
  if (failure || status?.signIn === "stopped")
    return (
      <PhoneStep
        title={signIn.failedTitle}
        body={
          <div role="alert">
            {signIn.failedBody}
            {failure?.detail ? (
              <p className="mt-1 text-sm" dir="auto">
                {copy.address.details}: {failure.detail}
              </p>
            ) : null}
          </div>
        }
      >
        <BigButton onClick={retry}>{signIn.retry}</BigButton>
        {back}
      </PhoneStep>
    )
  if (signInUrl)
    return (
      <PhoneStep title={signIn.title} body={text.signInBody}>
        <Busy>{signIn.waiting}</Busy>
        <BigButton
          variant="secondary"
          onClick={() => openSignInPage(host, signInUrl)}
        >
          {signIn.reopen}
        </BigButton>
        {back}
      </PhoneStep>
    )
  if (status?.signIn === "needs_approval")
    return (
      <PhoneStep title={signIn.approvalTitle} body={signIn.approvalBody}>
        <Busy>{signIn.approvalWaiting}</Busy>
        {back}
      </PhoneStep>
    )
  return (
    <PhoneStep title={signIn.startingTitle}>
      <Busy>{signIn.starting}</Busy>
      {back}
    </PhoneStep>
  )
}

/**
 * The tailnet's servers: a tap connects one. Gateways lead; the other nodes
 * wait behind a disclosure, since one may still hold a server the shell could
 * not recognise.
 */
function ServersStep({
  copy,
  status,
  refresh,
  connect,
  onAddress,
  onSignOut,
}: {
  copy: Copy
  status: TailscaleStatus
  refresh: () => Promise<TailscaleStatus>
  connect: (address: string) => Promise<void>
  onAddress: () => void
  onSignOut: () => void
}) {
  const text = copy.onboarding.phone
  const errorId = useId()
  const [servers, setServers] = useState(status.servers)
  const [opening, setOpening] = useState<string>()
  const [looking, setLooking] = useState(false)
  const [othersOpen, setOthersOpen] = useState(false)
  const [error, setError] = useState<ConnectError>()
  const gateways = servers.filter((server) => server.gateway)
  const others = servers.filter((server) => !server.gateway)

  const open = async (server: TailnetServer) => {
    setOpening(server.name)
    setError(undefined)
    try {
      await connect(`https://${server.name}`)
    } catch (refusal) {
      setOpening(undefined)
      setError(asConnectError(refusal))
    }
  }
  const row = (server: TailnetServer) => (
    <li key={server.name}>
      <button
        type="button"
        className="flex min-h-16 w-full items-center gap-3 rounded-2xl bg-card px-4 py-3 text-start ring-1 ring-border outline-none focus-visible:ring-3 focus-visible:ring-ring/50 active:bg-muted disabled:opacity-60 motion-safe:transition-colors"
        disabled={opening !== undefined}
        onClick={() => void open(server)}
      >
        <span className="min-w-0 flex-1">
          <span className="block truncate text-base font-semibold" dir="ltr">
            {server.hostName}
          </span>
          <span
            className="block truncate text-sm text-muted-foreground"
            dir="ltr"
          >
            {server.name}
          </span>
        </span>
        {opening === server.name ? (
          <>
            <Spinner />
            <span className="sr-only">{text.opening}</span>
          </>
        ) : (
          <span className="text-base font-medium text-primary">
            {text.open}
          </span>
        )}
      </button>
    </li>
  )

  return (
    <PhoneStep
      title={
        gateways.length === 0
          ? text.noneTitle
          : gateways.length === 1
            ? text.foundTitle
            : text.chooseTitle
      }
      body={
        <>
          {gateways.length === 0 ? <p>{text.noneBody}</p> : null}
          {status.login ? (
            <p>
              {text.signedInAs} <bdi dir="ltr">{status.login}</bdi>
            </p>
          ) : null}
        </>
      }
    >
      {gateways.length > 0 ? (
        <ul className="flex flex-col gap-2">{gateways.map(row)}</ul>
      ) : (
        <BigButton
          disabled={looking || opening !== undefined}
          onClick={() => {
            setLooking(true)
            void refresh()
              .then(
                (next) => setServers(next.servers),
                () => undefined
              )
              .finally(() => setLooking(false))
          }}
        >
          {looking ? text.looking : text.lookAgain}
        </BigButton>
      )}
      {error ? (
        <ConnectErrorMessage id={errorId} copy={copy} error={error} />
      ) : null}
      {others.length > 0 ? (
        <Collapsible open={othersOpen} onOpenChange={setOthersOpen}>
          <CollapsibleTrigger className="flex h-12 w-full items-center justify-center gap-2 rounded-2xl text-base text-muted-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
            {copy.onboarding.servers.others} ({others.length})
            <ChevronDown
              aria-hidden
              className={cn(
                "size-4 motion-safe:transition-transform",
                othersOpen && "rotate-180"
              )}
            />
          </CollapsibleTrigger>
          <CollapsibleContent>
            <ul className="flex flex-col gap-2">{others.map(row)}</ul>
          </CollapsibleContent>
        </Collapsible>
      ) : null}
      <div className="flex flex-wrap justify-center gap-x-2">
        <Button
          variant="ghost"
          className="h-11 text-base text-primary"
          disabled={opening !== undefined}
          onClick={onAddress}
        >
          {text.address}
        </Button>
        <Button
          variant="ghost"
          className="h-11 text-base text-primary"
          disabled={opening !== undefined}
          onClick={onSignOut}
        >
          {text.otherAccount}
        </Button>
      </div>
    </PhoneStep>
  )
}

/**
 * A typed address, or a server's name on the device's own tailnet. It stands
 * at the top of the screen, clear of the keyboard.
 */
function AddressStep({
  copy,
  deviceTailscale,
  connect,
  onBack,
}: {
  copy: Copy
  deviceTailscale: boolean
  connect: Connect
  onBack: () => void
}) {
  const text = copy.onboarding.phone
  const errorId = useId()
  const field = useRef<HTMLInputElement>(null)
  const [typed, setTyped] = useState("")
  const [checking, setChecking] = useState(false)
  const [error, setError] = useState<ConnectError>()

  useEffect(() => field.current?.focus(), [])

  async function submit(event: FormEvent) {
    event.preventDefault()
    const name = typed.trim()
    if (checking || !name) return
    const address = /^[a-z][a-z0-9+.-]*:\/\//iu.test(name)
      ? name
      : `https://${name}`
    setChecking(true)
    setError(undefined)
    try {
      await connect(
        address,
        deviceTailscale && /\.ts\.net(?::\d+)?\/?$/iu.test(address)
          ? "device"
          : "address"
      )
    } catch (refusal) {
      setError(asConnectError(refusal))
      field.current?.focus()
    }
    setChecking(false)
  }

  return (
    <PhoneStep
      title={text.addressTitle}
      body={text.addressBody}
      focusTitle={false}
    >
      <form
        className="flex flex-col gap-2"
        onSubmit={(event) => void submit(event)}
      >
        <Input
          ref={field}
          className="h-13 rounded-2xl px-4 text-base"
          type="text"
          inputMode="url"
          enterKeyHint="go"
          autoComplete="url"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          dir="ltr"
          placeholder="aos.example.com"
          aria-label={text.addressTitle}
          value={typed}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          onChange={(event) => setTyped(event.target.value)}
        />
        {error ? (
          <ConnectErrorMessage id={errorId} copy={copy} error={error} />
        ) : null}
        <BigButton
          type="submit"
          className="mt-2"
          disabled={checking || !typed.trim()}
        >
          {checking ? copy.address.checking : copy.address.submit}
        </BigButton>
        <BigButton variant="ghost" disabled={checking} onClick={onBack}>
          {copy.onboarding.back}
        </BigButton>
      </form>
    </PhoneStep>
  )
}

/** How long the question waits, and how long its answer shows. */
const QUESTION_MS = 3200
const ANSWERED_MS = 3400

/** Three agents: one works, one asks and is answered, one is done. */
function AgentsAtWork({
  words,
  playing,
}: {
  words: Copy["onboarding"]["phone"]["picture"]
  playing: boolean
}) {
  const [answered, setAnswered] = useState(false)
  useEffect(() => {
    if (!playing || reducedMotion()) return
    const timer = setTimeout(
      () => setAnswered(!answered),
      answered ? ANSWERED_MS : QUESTION_MS
    )
    return () => clearTimeout(timer)
  }, [playing, answered])

  return (
    <div className={styles.cards} data-answered={answered || undefined}>
      <AgentCard avatar="peak/violet" state="running" name={words.research}>
        <span className={styles.working}>{words.reading}</span>
      </AgentCard>
      <AgentCard
        avatar="block/amber"
        state={answered ? undefined : "attention"}
        name={words.inbox}
      >
        <span key={String(answered)} className={styles.line}>
          {answered ? words.sent : words.question}
        </span>
        <div className={styles.answers}>
          <div>
            <b>{words.send}</b>
            <i>{words.notYet}</i>
          </div>
        </div>
      </AgentCard>
      <AgentCard avatar="diamond/teal" name={words.builder}>
        <span className="flex items-center gap-1.5">
          <Check className="size-4 text-success" />
          {words.passed}
        </span>
      </AgentCard>
    </div>
  )
}

function AgentCard({
  avatar,
  state,
  name,
  children,
}: {
  avatar: string
  state?: ComponentProps<typeof AgentTile>["state"]
  name: string
  children: ReactNode
}) {
  return (
    <div className={styles.card}>
      <AgentTile avatar={avatar} state={state} size={44} />
      <div className="min-w-0 flex-1">
        <strong>{name}</strong>
        {children}
      </div>
    </div>
  )
}
