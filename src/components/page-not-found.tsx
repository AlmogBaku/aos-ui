import { FileQuestion } from "lucide-react"
import { Link } from "react-router"

import { buttonVariants } from "@/components/ui/button"
import type { Locale } from "@/lib/i18n/config"

const copy = {
  en: {
    title: "This page doesn’t exist",
    body: "The address doesn’t match an Agent or a Session.",
    back: "Back to the workspace",
  },
  he: {
    title: "הדף הזה לא קיים",
    body: "הכתובת לא מתאימה לסוכן או לשיחה.",
    back: "חזרה לסביבת העבודה",
  },
} as const

/** An address the workspace has no page for, with the way back into it. */
export function PageNotFound({ locale }: { locale: Locale }) {
  const labels = copy[locale]
  return (
    <main className="flex min-h-dvh items-center justify-center bg-background px-6 py-12">
      <section
        className="w-full max-w-md rounded-3xl border border-border/80 bg-card/95 p-7 shadow-xl shadow-black/10"
        dir={locale === "he" ? "rtl" : "ltr"}
      >
        <div className="mb-5">
          <span className="aos-wordmark text-base">AOS</span>
        </div>
        <div className="flex items-start gap-3">
          <FileQuestion
            aria-hidden="true"
            className="mt-0.5 size-5 shrink-0 text-muted-foreground"
          />
          <div>
            <h1 className="text-lg font-semibold tracking-tight">
              {labels.title}
            </h1>
            <p className="mt-2 text-sm leading-6 text-muted-foreground">
              {labels.body}
            </p>
            <Link to="/" className={buttonVariants({ className: "mt-5" })}>
              {labels.back}
            </Link>
          </div>
        </div>
      </section>
    </main>
  )
}
