import {
  createContext,
  useContext,
  useEffect,
  useRef,
  type ReactNode,
} from "react"

import type { Locale } from "@/lib/i18n/config"
import { cn } from "@/lib/utils"

import styles from "./onboarding-stage.module.css"

/**
 * Where a native screen stands: alone, as a card in the middle of the window,
 * or as a step of onboarding, `beside` its picture or `below` the large mark
 * (`OnboardingStage`).
 */
const FrameContext = createContext<"alone" | "beside" | "below">("alone")
export const NativeScreenFrame = FrameContext.Provider

/**
 * The frame the native app's own full-page screens share, matching the
 * runtime-unavailable card: the mark, a heading, and what follows it.
 */
export function NativeScreen({
  locale,
  title,
  role,
  focusTitle = false,
  children,
}: {
  locale: Locale
  title: string
  role?: "alert"
  /**
   * Moves focus to the heading whenever it changes, so a step of a flow
   * starts reading, and tabbing, from its top.
   */
  focusTitle?: boolean
  children: ReactNode
}) {
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    if (focusTitle) heading.current?.focus()
  }, [focusTitle, title])
  const frame = useContext(FrameContext)
  const alone = frame === "alone"
  const screen = (
    <section
      // A step of onboarding enters as itself.
      key={alone ? undefined : title}
      className={
        alone
          ? "w-full max-w-md rounded-3xl border border-border/80 bg-card/95 p-7 shadow-xl shadow-black/10"
          : styles.step
      }
      role={role}
      aria-labelledby="native-screen-title"
      dir={locale === "he" ? "rtl" : "ltr"}
    >
      {frame === "below" ? null : (
        <div className="mb-7 flex items-center gap-3">
          {/* The app's theme, not the system's, picks the logo's colours. */}
          <span className="flex size-11 items-center justify-center overflow-hidden rounded-2xl bg-secondary">
            <img
              src="/logo-light.svg"
              alt=""
              width={40}
              height={40}
              className="size-10 object-contain dark:hidden"
            />
            <img
              src="/logo-dark.svg"
              alt=""
              width={40}
              height={40}
              className="hidden size-10 object-contain dark:block"
            />
          </span>
          <span className="aos-wordmark text-base">AOS</span>
        </div>
      )}
      <h1
        ref={heading}
        id="native-screen-title"
        tabIndex={focusTitle ? -1 : undefined}
        className={cn(
          "font-semibold tracking-tight outline-none",
          alone ? "text-lg" : "text-2xl text-balance"
        )}
      >
        {title}
      </h1>
      {children}
    </section>
  )
  if (!alone) return screen
  return (
    <main className="flex min-h-dvh items-center justify-center bg-background px-6 py-12">
      {screen}
    </main>
  )
}
