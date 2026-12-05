import { useEffect, useRef, type ReactNode } from "react"

import type { Locale } from "@/lib/i18n/config"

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
  return (
    <main className="flex min-h-dvh items-center justify-center bg-background px-6 py-12">
      <section
        className="w-full max-w-md rounded-3xl border border-border/80 bg-card/95 p-7 shadow-xl shadow-black/10"
        role={role}
        aria-labelledby="native-screen-title"
        dir={locale === "he" ? "rtl" : "ltr"}
      >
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
        <h1
          ref={heading}
          id="native-screen-title"
          tabIndex={focusTitle ? -1 : undefined}
          className="text-lg font-semibold tracking-tight outline-none"
        >
          {title}
        </h1>
        {children}
      </section>
    </main>
  )
}
