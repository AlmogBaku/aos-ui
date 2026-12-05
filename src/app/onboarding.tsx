import {
  type ComponentProps,
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react"
import { Radio } from "@base-ui/react/radio"
import { RadioGroup } from "@base-ui/react/radio-group"
import {
  ChevronDown,
  Globe,
  Laptop,
  LoaderCircle,
  Network,
  RefreshCw,
  Server,
} from "lucide-react"

import { Button } from "@/components/ui/button"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
import { Input } from "@/components/ui/input"
import {
  asConnectError,
  type AppHost,
  type ConnectError,
  type ConnectionMode,
  type ConnectResult,
  type TailnetServer,
  type TailscaleStatus,
} from "@/host"
import type { Locale } from "@/lib/i18n/config"
import type { Dictionary } from "@/lib/i18n/dictionary"
import { cn } from "@/lib/utils"

import { NativeScreen } from "./native-screen"
import {
  ConnectErrorMessage,
  ServerAddressScreen,
} from "./server-address-screen"
import { NodeSignInSteps, useNodeSignIn, Waiting } from "./tailscale-sign-in"

type Copy = Dictionary["nativeApp"]

/** What onboarding needs of the app host. */
export type OnboardingHost = Pick<
  AppHost,
  "os" | "tailscaleAtLaunch" | "tailscale" | "connect" | "openExternal"
>

type Choice = "tailscale" | "device" | "address"

/**
 * Onboarding, shown while no deployment address is stored: how this
 * device reaches the deployment. Through the app's built-in Tailscale node
 * (sign in, then pick a gateway), with a plain address, and, when the device
 * already has its own Tailscale connection, through that one first. Every
 * pick goes through the shell's `connect` check; a listed server is only a
 * suggestion and grants nothing.
 */
export function Onboarding({
  locale,
  dictionary,
  host,
  onConnected,
  pollInterval = 1000,
}: {
  locale: Locale
  dictionary: Dictionary
  host: OnboardingHost
  onConnected: (result: ConnectResult) => void
  /** How often the built-in node's state is read while it signs in. */
  pollInterval?: number
}) {
  const [step, setStep] = useState<Choice | "choose">("choose")
  const back = () => setStep("choose")
  const connectIn = (mode: ConnectionMode) => (address: string) =>
    host.connect(address, mode)

  if (step === "address")
    return (
      <ServerAddressScreen
        locale={locale}
        dictionary={dictionary}
        connect={connectIn("address")}
        onConnected={onConnected}
        onBack={back}
      />
    )
  if (step === "tailscale")
    return (
      <TailscaleSignIn
        locale={locale}
        copy={dictionary.nativeApp}
        host={host}
        pollInterval={pollInterval}
        onConnected={onConnected}
        onBack={back}
      />
    )
  if (step === "device")
    return (
      <DeviceTailscale
        locale={locale}
        copy={dictionary.nativeApp}
        host={host}
        onConnected={onConnected}
        onBack={back}
        onOtherTailnet={() => setStep("tailscale")}
      />
    )
  return (
    <ChooseScreen
      locale={locale}
      copy={dictionary.nativeApp}
      deviceTailscale={host.tailscaleAtLaunch.deviceTailscale}
      onChoose={setStep}
    />
  )
}

function ChooseScreen({
  locale,
  copy,
  deviceTailscale,
  onChoose,
}: {
  locale: Locale
  copy: Copy
  deviceTailscale: boolean
  onChoose: (choice: Choice) => void
}) {
  const choices = copy.onboarding.choices
  // With the device on a tailnet already, its own connection leads, and the
  // built-in node becomes the way to another tailnet.
  const options: Array<{
    value: Choice
    icon: ReactNode
    title: string
    hint: string
  }> = [
    ...(deviceTailscale
      ? [
          {
            value: "device" as const,
            icon: <Laptop />,
            title: choices.device,
            hint: choices.deviceHint,
          },
        ]
      : []),
    {
      value: "tailscale",
      icon: <Network />,
      title: deviceTailscale ? choices.otherTailnet : choices.tailscale,
      hint: deviceTailscale ? choices.otherTailnetHint : choices.tailscaleHint,
    },
    {
      value: "address",
      icon: <Globe />,
      title: choices.address,
      hint: choices.addressHint,
    },
  ]
  const [choice, setChoice] = useState<Choice>(options[0]!.value)

  return (
    <NativeScreen locale={locale} title={copy.address.title} focusTitle>
      <p className="mt-2 text-sm leading-6 text-muted-foreground">
        {copy.onboarding.body}
      </p>
      <RadioGroup
        aria-labelledby="native-screen-title"
        value={choice}
        onValueChange={(value) => setChoice(value as Choice)}
        className={cn(LIST, "mt-5")}
      >
        {options.map((option) => (
          <OptionRow
            key={option.value}
            value={option.value}
            icon={option.icon}
            title={option.title}
            hint={option.hint}
            wrapHint
          />
        ))}
      </RadioGroup>
      <div className="mt-5 flex flex-wrap gap-2">
        <Button onClick={() => onChoose(choice)}>
          {copy.onboarding.continue}
        </Button>
      </div>
    </NativeScreen>
  )
}

const LIST =
  "flex flex-col overflow-hidden rounded-xl border border-border bg-background"

/** One radio of a list: a mark, an icon, a title and a hint line. */
function OptionRow({
  value,
  icon,
  title,
  hint,
  trailing,
  wrapHint = false,
  ltr = false,
}: {
  value: string
  icon: ReactNode
  title: string
  hint: string
  trailing?: ReactNode
  wrapHint?: boolean
  /** Names and addresses read left to right in either locale. */
  ltr?: boolean
}) {
  const titleId = useId()
  const hintId = useId()
  return (
    <Radio.Root
      value={value}
      aria-labelledby={titleId}
      aria-describedby={hintId}
      className="group/row flex min-h-14 cursor-default items-center gap-3 border-b border-border px-3 py-2.5 text-start outline-none last:border-b-0 hover:bg-muted/60 focus-visible:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset motion-safe:transition-colors data-checked:bg-muted/60"
    >
      <span className="flex size-4 flex-none items-center justify-center rounded-full border border-input group-data-checked/row:border-primary">
        <Radio.Indicator className="size-2 rounded-full bg-primary" />
      </span>
      <span className="flex size-8 flex-none items-center justify-center rounded-lg bg-secondary text-muted-foreground [&_svg]:size-4">
        {icon}
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span
          id={titleId}
          className="truncate text-sm font-medium"
          dir={ltr ? "ltr" : undefined}
        >
          {title}
        </span>
        <span
          id={hintId}
          className={cn(
            "text-xs leading-5 text-muted-foreground",
            wrapHint ? "text-pretty" : "truncate"
          )}
          dir={ltr ? "ltr" : undefined}
        >
          {hint}
        </span>
      </span>
      {trailing}
    </Radio.Root>
  )
}

/**
 * "Through Tailscale": starts the app's built-in node, opens its sign-in page
 * in the system browser, follows its state until it runs, then lists its
 * tailnet's servers.
 */
function TailscaleSignIn({
  locale,
  copy,
  host,
  pollInterval,
  onConnected,
  onBack,
}: {
  locale: Locale
  copy: Copy
  host: OnboardingHost
  pollInterval: number
  onConnected: (result: ConnectResult) => void
  onBack: () => void
}) {
  const signIn = useNodeSignIn(host, { pollInterval, openOnce: true })
  const { status } = signIn

  if (status?.signIn === "running")
    return (
      <ServerPicker
        locale={locale}
        copy={copy}
        login={status.login}
        servers={status.servers}
        refresh={() => host.tailscale.status()}
        onSignOut={() => {
          void host.tailscale.signOut().finally(onBack)
        }}
        connect={(address) => host.connect(address, "tailscale")}
        onConnected={onConnected}
        onBack={onBack}
      />
    )

  const text = copy.onboarding.signIn
  return (
    <NodeSignInSteps
      locale={locale}
      copy={copy}
      host={host}
      signIn={signIn}
      text={text}
      opened
      actions={
        <Button variant={signIn.failure ? "outline" : "ghost"} onClick={onBack}>
          {copy.onboarding.back}
        </Button>
      }
    />
  )
}

/**
 * "Use your Tailscale connection": the device's own Tailscale. On macOS its
 * servers come from the Tailscale app; on iOS the gateway's name is typed. A
 * refused connect offers the built-in node instead.
 */
function DeviceTailscale({
  locale,
  copy,
  host,
  onConnected,
  onBack,
  onOtherTailnet,
}: {
  locale: Locale
  copy: Copy
  host: OnboardingHost
  onConnected: (result: ConnectResult) => void
  onBack: () => void
  onOtherTailnet: () => void
}) {
  const deviceServers = host.tailscale.deviceServers
  const connect = (address: string) => host.connect(address, "device")
  if (!deviceServers)
    return (
      <GatewayNameScreen
        locale={locale}
        copy={copy}
        connect={connect}
        onConnected={onConnected}
        onBack={onBack}
        onOtherTailnet={onOtherTailnet}
      />
    )
  return (
    <DeviceServers
      locale={locale}
      copy={copy}
      read={deviceServers}
      connect={connect}
      onConnected={onConnected}
      onBack={onBack}
      onOtherTailnet={onOtherTailnet}
    />
  )
}

function DeviceServers({
  locale,
  copy,
  read,
  connect,
  onConnected,
  onBack,
  onOtherTailnet,
}: {
  locale: Locale
  copy: Copy
  read: () => Promise<TailscaleStatus>
  connect: (address: string) => Promise<ConnectResult>
  onConnected: (result: ConnectResult) => void
  onBack: () => void
  onOtherTailnet: () => void
}) {
  const [status, setStatus] = useState<TailscaleStatus>()
  useEffect(() => {
    let active = true
    // Without the Tailscale app's list, a typed address still works.
    const none: TailscaleStatus = {
      signIn: "running",
      signInUrl: null,
      login: null,
      servers: [],
    }
    read().then(
      (next) => {
        if (active) setStatus(next)
      },
      () => {
        if (active) setStatus(none)
      }
    )
    return () => {
      active = false
    }
  }, [read])

  if (!status)
    return (
      <NativeScreen
        locale={locale}
        title={copy.onboarding.servers.title}
        focusTitle
      >
        <Waiting>{copy.onboarding.servers.checking}</Waiting>
      </NativeScreen>
    )
  return (
    <ServerPicker
      locale={locale}
      copy={copy}
      login={status.login}
      servers={status.servers}
      refresh={read}
      connect={connect}
      onConnected={onConnected}
      onBack={onBack}
      onOtherTailnet={onOtherTailnet}
    />
  )
}

/** A gateway's address from its name on the tailnet. */
const gatewayAddress = (name: string) =>
  /^[a-z][a-z0-9+.-]*:\/\//iu.test(name) ? name : `https://${name}`

/**
 * The servers of a tailnet: gateways (nodes that answered the shell as
 * harness-gw) first, then the other online nodes behind a disclosure, then a
 * typed address. Refresh asks every node again. The pick goes through the
 * shell's `connect` check.
 */
function ServerPicker({
  locale,
  copy,
  login,
  servers: initial,
  refresh,
  onSignOut,
  connect,
  onConnected,
  onBack,
  onOtherTailnet,
}: {
  locale: Locale
  copy: Copy
  login: string | null
  servers: TailnetServer[]
  refresh: () => Promise<TailscaleStatus>
  /** The built-in node only: sign it out. */
  onSignOut?: () => void
  connect: (address: string) => Promise<ConnectResult>
  onConnected: (result: ConnectResult) => void
  onBack: () => void
  /** The device's own connection only: the built-in node instead. */
  onOtherTailnet?: () => void
}) {
  const text = copy.onboarding.servers
  const headingId = useId()
  const othersId = useId()
  const fieldId = useId()
  const errorId = useId()
  const [servers, setServers] = useState(initial)
  const gateways = servers.filter((server) => server.gateway)
  const others = servers.filter((server) => !server.gateway)
  const [pick, setPick] = useState<string | null>(gateways[0]?.name ?? null)
  const [typing, setTyping] = useState(false)
  const [typed, setTyped] = useState("")
  const [othersOpen, setOthersOpen] = useState(false)
  const [checking, setChecking] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<ConnectError>()

  const address = pick ? gatewayAddress(pick) : typed.trim()

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (checking || !address) return
    setChecking(true)
    setError(undefined)
    let result: ConnectResult
    try {
      result = await connect(address)
    } catch (refusal) {
      setChecking(false)
      setError(asConnectError(refusal))
      return
    }
    setChecking(false)
    onConnected(result)
  }

  const row = (server: TailnetServer, icon: ReactNode) => (
    <OptionRow
      key={server.name}
      value={server.name}
      icon={icon}
      title={server.hostName}
      hint={server.name}
      ltr
      trailing={
        checking && pick === server.name ? (
          <span className="flex flex-none items-center gap-1.5 text-xs text-muted-foreground">
            <LoaderCircle
              aria-hidden
              className="size-3.5 animate-spin motion-reduce:animate-none"
            />
            {text.checking}
          </span>
        ) : (
          <span className="flex-none text-xs text-muted-foreground">
            {text.online}
          </span>
        )
      }
    />
  )
  const choose = (value: unknown) => {
    setPick(value as string)
    setError(undefined)
  }

  return (
    <NativeScreen locale={locale} title={text.title} focusTitle>
      {login ? (
        <p className="mt-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-sm text-muted-foreground">
          <span>
            {text.signedInAs} <bdi dir="ltr">{login}</bdi>
          </span>
          {onSignOut ? (
            <Button
              variant="link"
              size="sm"
              className="px-0"
              disabled={checking}
              onClick={onSignOut}
            >
              {text.signOut}
            </Button>
          ) : null}
        </p>
      ) : null}
      <form onSubmit={(event) => void submit(event)}>
        <div className="mt-5 mb-2 flex items-center justify-between gap-2">
          <h2 id={headingId} className="text-sm font-medium">
            {text.gateways}
          </h2>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={text.refresh}
            title={text.refresh}
            disabled={checking || refreshing}
            onClick={() => {
              setRefreshing(true)
              void refresh()
                .then(
                  (next) => setServers(next.servers),
                  () => undefined
                )
                .finally(() => setRefreshing(false))
            }}
          >
            <RefreshCw
              aria-hidden
              className={cn(
                refreshing && "animate-spin motion-reduce:animate-none"
              )}
            />
          </Button>
        </div>
        {gateways.length > 0 ? (
          <RadioGroup
            aria-labelledby={headingId}
            value={pick}
            onValueChange={choose}
            disabled={checking}
            className={LIST}
          >
            {gateways.map((server) => row(server, <Server />))}
          </RadioGroup>
        ) : (
          <div className={cn(LIST, "px-4 py-5 text-center text-sm")}>
            <p className="font-medium">{text.noneTitle}</p>
            <p className="mt-1 text-muted-foreground">{text.noneBody}</p>
          </div>
        )}
        {error ? (
          <ConnectErrorMessage id={errorId} copy={copy} error={error}>
            {onOtherTailnet ? (
              <Button
                type="button"
                variant="outline"
                className="mt-3"
                onClick={onOtherTailnet}
              >
                {copy.onboarding.choices.otherTailnet}
              </Button>
            ) : null}
          </ConnectErrorMessage>
        ) : null}
        {others.length > 0 ? (
          <Collapsible open={othersOpen} onOpenChange={setOthersOpen}>
            <CollapsibleTrigger
              render={<Disclosure open={othersOpen} />}
              id={othersId}
            >
              <span>{text.others}</span>
              <span className="rounded-full bg-secondary px-1.5 text-xs text-muted-foreground">
                {others.length}
              </span>
            </CollapsibleTrigger>
            <CollapsibleContent>
              <RadioGroup
                aria-labelledby={othersId}
                value={pick}
                onValueChange={choose}
                disabled={checking}
                className={LIST}
              >
                {others.map((server) => row(server, <Laptop />))}
              </RadioGroup>
            </CollapsibleContent>
          </Collapsible>
        ) : null}
        <Collapsible
          open={typing}
          onOpenChange={(open) => {
            setTyping(open)
            if (open) setPick(null)
          }}
        >
          <CollapsibleTrigger render={<Disclosure open={typing} />}>
            <span>{text.typeAddress}</span>
          </CollapsibleTrigger>
          <CollapsibleContent>
            <label className="text-sm font-medium" htmlFor={fieldId}>
              {copy.address.label}
            </label>
            <Input
              id={fieldId}
              className="mt-2"
              type="text"
              inputMode="url"
              autoComplete="url"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              dir="ltr"
              placeholder="https://aos.tail1234.ts.net"
              value={typed}
              disabled={checking}
              aria-invalid={error && !pick ? true : undefined}
              aria-describedby={error ? errorId : undefined}
              onChange={(event) => {
                setTyped(event.target.value)
                setPick(null)
              }}
            />
          </CollapsibleContent>
        </Collapsible>
        <div className="mt-5 flex flex-wrap gap-2">
          <Button type="submit" disabled={checking || !address}>
            {checking ? copy.address.checking : text.connect}
          </Button>
          <Button
            type="button"
            variant="ghost"
            disabled={checking}
            onClick={onBack}
          >
            {copy.onboarding.back}
          </Button>
        </div>
      </form>
    </NativeScreen>
  )
}

/** A disclosure button with a chevron that turns when it is open. */
function Disclosure({
  open,
  className,
  children,
  ...props
}: ComponentProps<"button"> & { open: boolean }) {
  return (
    <button
      type="button"
      {...props}
      className={cn(
        "mt-3 flex w-full items-center gap-2 rounded-lg px-1 py-2 text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50",
        className
      )}
    >
      <ChevronDown
        aria-hidden
        className={cn(
          "size-4 flex-none motion-safe:transition-transform",
          open ? "rotate-0" : "-rotate-90 rtl:rotate-90"
        )}
      />
      {children}
    </button>
  )
}

/**
 * iOS, the device's own Tailscale: the app cannot list the tailnet, so the
 * gateway's name is typed.
 */
function GatewayNameScreen({
  locale,
  copy,
  connect,
  onConnected,
  onBack,
  onOtherTailnet,
}: {
  locale: Locale
  copy: Copy
  connect: (address: string) => Promise<ConnectResult>
  onConnected: (result: ConnectResult) => void
  onBack: () => void
  onOtherTailnet: () => void
}) {
  const text = copy.onboarding.servers
  const fieldId = useId()
  const errorId = useId()
  const field = useRef<HTMLInputElement>(null)
  const [name, setName] = useState("")
  const [checking, setChecking] = useState(false)
  const [error, setError] = useState<ConnectError>()

  async function submit(event: FormEvent) {
    event.preventDefault()
    const trimmed = name.trim()
    if (checking || !trimmed) return
    setChecking(true)
    setError(undefined)
    let result: ConnectResult
    try {
      result = await connect(gatewayAddress(trimmed))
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
    <NativeScreen locale={locale} title={text.nameTitle} focusTitle>
      <p className="mt-2 text-sm leading-6 text-muted-foreground">
        {text.nameBody}
      </p>
      <form className="mt-5" onSubmit={(event) => void submit(event)}>
        <label className="text-sm font-medium" htmlFor={fieldId}>
          {text.nameLabel}
        </label>
        <Input
          ref={field}
          id={fieldId}
          className="mt-2"
          type="text"
          inputMode="url"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          dir="ltr"
          required
          placeholder="aos.tail1234.ts.net"
          value={name}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          onChange={(event) => setName(event.target.value)}
        />
        {error ? (
          <ConnectErrorMessage id={errorId} copy={copy} error={error}>
            <Button
              type="button"
              variant="outline"
              className="mt-3"
              onClick={onOtherTailnet}
            >
              {copy.onboarding.choices.otherTailnet}
            </Button>
          </ConnectErrorMessage>
        ) : null}
        <div className="mt-5 flex flex-wrap gap-2">
          <Button type="submit" disabled={checking}>
            {checking ? copy.address.checking : text.connect}
          </Button>
          <Button
            type="button"
            variant="ghost"
            disabled={checking}
            onClick={onBack}
          >
            {copy.onboarding.back}
          </Button>
        </div>
      </form>
    </NativeScreen>
  )
}
