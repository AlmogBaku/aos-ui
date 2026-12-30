import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react"

import type { Locale } from "@/lib/i18n/config"
import type { Dictionary } from "@/lib/i18n/dictionary"
import { cn } from "@/lib/utils"

import { NativeScreenFrame } from "./native-screen"
import styles from "./onboarding-stage.module.css"

/** What onboarding's picture shows. */
export type StagePicture = {
  /** A server answered. */
  awake: boolean
  /** A server is being reached. */
  reaching: boolean
  /** An agent works in the small Mac's apps. */
  agent: boolean
  /** The small Mac's screen can be seen. */
  clear: boolean
}

type Words = Dictionary["nativeApp"]["macAccess"]["onboarding"]["picture"]

const reducedMotion = () =>
  window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true

/**
 * Onboarding's window: its steps beside one picture that stays from the first
 * step to the last and changes as they are taken. On a Mac the picture is a
 * small Mac, showing what the person is asked to allow; elsewhere it is the
 * AOS mark. The picture is decoration: every step says the same in words.
 * With `leaving` the window moves into the picture, then `onLeft` runs.
 */
export function OnboardingStage({
  locale,
  mac,
  picture,
  words,
  leaving,
  onLeft,
  children,
}: {
  locale: Locale
  mac: boolean
  picture: StagePicture
  words: Words
  leaving: boolean
  onLeft: () => void
  children: ReactNode
}) {
  const screen = useRef<HTMLDivElement>(null)
  const drawing = useRef<HTMLDivElement>(null)
  const cover = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!leaving) return
    let active = true
    void openOut(screen.current, drawing.current, cover.current, mac).then(
      () => {
        if (active) onLeft()
      }
    )
    return () => {
      active = false
    }
  }, [leaving, mac, onLeft])

  return (
    <>
      <main
        className="@container h-dvh overflow-x-clip overflow-y-auto bg-background"
        dir={locale === "he" ? "rtl" : "ltr"}
      >
        <div
          className={cn(
            "mx-auto flex min-h-dvh flex-col items-center justify-center gap-8 px-6 py-12",
            mac &&
              "@4xl:grid @4xl:max-w-6xl @4xl:grid-cols-[minmax(0,24rem)_minmax(0,1fr)] @4xl:gap-16 @4xl:px-12"
          )}
        >
          <div
            ref={drawing}
            aria-hidden="true"
            className={cn(
              "relative z-1 flex flex-col items-center",
              mac &&
                "w-full max-w-sm @4xl:order-last @4xl:max-w-none [@media(max-height:44rem)]:max-w-56"
            )}
          >
            {mac ? (
              <SmallMac picture={picture} words={words} screen={screen} />
            ) : (
              <Mark picture={picture} mark={screen} />
            )}
          </div>
          <div
            className={cn(styles.panel, "w-full max-w-md")}
            inert={leaving ? true : undefined}
          >
            <NativeScreenFrame value={mac ? "beside" : "below"}>
              {children}
            </NativeScreenFrame>
          </div>
        </div>
      </main>
      <div ref={cover} aria-hidden="true" className={styles.cover} />
    </>
  )
}

/**
 * Moves in on the picture until `screen` fills the window, and fades to the
 * workspace's background on the way. The mark, which has no screen, only
 * comes a little closer once its pieces have met.
 */
async function openOut(
  screen: HTMLElement | null,
  picture: HTMLElement | null,
  cover: HTMLElement | null,
  mac: boolean
) {
  if (!screen || !picture || !cover?.animate || reducedMotion()) return
  const from = screen.getBoundingClientRect()
  const around = picture.getBoundingClientRect()
  const x = from.left + from.width / 2
  const y = from.top + from.height / 2
  const scale = mac
    ? Math.max(window.innerWidth / from.width, window.innerHeight / from.height)
    : 1.25
  const move = mac
    ? `translate(${window.innerWidth / 2 - x}px, ${window.innerHeight / 2 - y}px)`
    : "translate(0px, 0px)"
  const timing = {
    duration: mac ? 900 : 500,
    delay: mac ? 0 : 650,
    fill: "forwards",
  } as const
  picture.style.transformOrigin = `${x - around.left}px ${y - around.top}px`
  picture.animate(
    [
      { transform: "translate(0px, 0px) scale(1)" },
      { transform: `${move} scale(${scale * 1.02})` },
    ],
    { ...timing, easing: "cubic-bezier(0.7, 0, 0.2, 1)" }
  )
  const fading = cover.animate(
    [
      { visibility: "visible", opacity: 0 },
      { visibility: "visible", opacity: 0, offset: mac ? 0.6 : 0 },
      { visibility: "visible", opacity: 1 },
    ],
    timing
  )
  // A window out of sight may not run its animations; it opens all the same.
  await Promise.race([
    fading.finished.catch(() => undefined),
    new Promise((resolve) =>
      setTimeout(resolve, timing.delay + timing.duration + 250)
    ),
  ])
}

function SmallMac({
  picture: { awake, reaching, agent, clear },
  words,
  screen,
}: {
  picture: StagePicture
  words: Words
  screen: React.Ref<HTMLDivElement>
}) {
  return (
    <div
      className={styles.mac}
      data-awake={awake || undefined}
      data-reaching={reaching || undefined}
      data-agent={agent || undefined}
      data-clear={clear || undefined}
    >
      <div className={styles.lid}>
        <div ref={screen} className={styles.screen}>
          <div className={styles.sleep}>
            <span className={styles.ripple} />
            <img src="/logo-dark.svg" alt="" />
          </div>
          <div className={styles.desk}>
            <div className={styles.bar} />
            <div className={styles.windows}>
              <div className={cn(styles.window, styles.notes)}>
                <WindowTitle>{words.notes}</WindowTitle>
                <Typed text={words.note} typing={awake && agent} pace={55}>
                  {(caret) => <AgentPointer caret={caret} />}
                </Typed>
              </div>
              <div className={cn(styles.window, styles.work)}>
                <WindowTitle>{words.work}</WindowTitle>
                <Typed text={words.draft} typing={awake} pace={95} />
                <Pointer className={styles.person} />
              </div>
            </div>
            <div className={styles.pill}>
              {words.working}
              <b>{words.stop}</b>
            </div>
          </div>
        </div>
      </div>
      <div className={styles.base} />
    </div>
  )
}

function WindowTitle({ children }: { children: string }) {
  return (
    <div className={styles.title}>
      <i />
      <i />
      <i />
      <span>{children}</span>
    </div>
  )
}

type Spot = { x: number; y: number }

/** Text that types itself once each time `typing` starts, then stays. */
function Typed({
  text,
  typing,
  pace,
  children,
}: {
  text: string
  typing: boolean
  /** Milliseconds a letter takes. */
  pace: number
  /** Drawn over the text, given where its caret is. */
  children?: (caret: Spot) => ReactNode
}) {
  const [length, setLength] = useState(0)
  const [spot, setSpot] = useState<Spot>({ x: 0, y: 0 })
  const caret = useRef<HTMLSpanElement>(null)

  useEffect(() => {
    if (!typing) return
    const still = reducedMotion()
    let typed = still ? text.length : 0
    const type = () => {
      setLength(typed)
      if (typed >= text.length) window.clearInterval(timer)
      typed += 1
    }
    const timer = window.setInterval(type, still ? 0 : pace)
    return () => window.clearInterval(timer)
  }, [typing, text, pace])

  useLayoutEffect(() => {
    const at = caret.current
    if (at) setSpot({ x: at.offsetLeft, y: at.offsetTop + at.offsetHeight })
  }, [length])

  return (
    <div className={styles.text}>
      {text.slice(0, length)}
      <span ref={caret} className={styles.caret} />
      {children?.(spot)}
    </div>
  )
}

function AgentPointer({ caret }: { caret: Spot }) {
  return (
    <Pointer
      className={styles.agent}
      style={{ transform: `translate(${caret.x}px, ${caret.y}px)` }}
    />
  )
}

function Pointer({
  className,
  style,
}: {
  className?: string
  style?: React.CSSProperties
}) {
  return (
    <svg
      viewBox="0 0 20 26"
      className={cn(styles.pointer, className)}
      style={style}
    >
      <path d="M2 1v19l5-4.5 3.2 7.6 3.6-1.5-3.2-7.4H17z" />
    </svg>
  )
}

/** The AOS mark, apart until a server answers. */
function Mark({
  picture: { awake, reaching },
  mark,
}: {
  picture: StagePicture
  mark: React.Ref<HTMLDivElement>
}) {
  return (
    <>
      <div
        ref={mark}
        className={styles.mark}
        data-awake={awake || undefined}
        data-reaching={reaching || undefined}
      >
        {[0, 1, 2, 3].map((piece) => (
          <span
            key={piece}
            className={cn(styles.piece, piece === 3 && styles.core)}
          >
            <img src="/logo-light.svg" alt="" className="dark:hidden" />
            <img src="/logo-dark.svg" alt="" className="hidden dark:block" />
          </span>
        ))}
      </div>
      <span className="aos-wordmark mt-5 text-base">AOS</span>
    </>
  )
}
