"use client"

import type { Ref } from "react"

import { Popover } from "@base-ui/react/popover"

import type { ComposerSessionCost } from "@/components/assistant-ui/composer-features"
import type { ComposerTurnUsage } from "@/runtime-adapters/contracts"
import { cn } from "@/lib/utils"
import { ghostButton, mono, paper, pct } from "./voice-surfaces"

export interface ComposerUsage {
  system: number
  tools: number
  messages: number
  total: number
}

export interface ComposerContextLabels {
  trigger: string
  title: string
  system: string
  tools: string
  messages: string
  total: string
  lastTurn: string
  sessionCost: string
  /** Each receives an already locale-formatted token count. */
  inputTokens: (count: string) => string
  outputTokens: (count: string) => string
  cachedTokens: (count: string) => string
}

const DEFAULT_LABELS: ComposerContextLabels = {
  trigger: "Context usage",
  title: "Context",
  system: "System",
  tools: "Tools",
  messages: "Messages",
  total: "Total",
  lastTurn: "Last turn",
  sessionCost: "Session cost",
  inputTokens: (count) => `${count} in`,
  outputTokens: (count) => `${count} out`,
  cachedTokens: (count) => `${count} cached`,
}

/** The last turn's tokens as one line: input · output · cached, as reported. */
export function formatTurnUsage(
  usage: ComposerTurnUsage,
  labels: Pick<
    ComposerContextLabels,
    "inputTokens" | "outputTokens" | "cachedTokens"
  >,
  locale: string
): string {
  const compact = new Intl.NumberFormat(locale, { notation: "compact" })
  const format = (
    count: number | undefined,
    label: (value: string) => string
  ) => (count === undefined ? [] : [label(compact.format(count))])
  const parts = [
    ...format(usage.inputTokens, labels.inputTokens),
    ...format(usage.outputTokens, labels.outputTokens),
    ...format(usage.cachedReadTokens, labels.cachedTokens),
  ]
  if (parts.length === 0 && usage.totalTokens !== undefined)
    return compact.format(usage.totalTokens)
  return parts.join(" · ")
}

/** A cost in its own currency; an unknown code keeps the amount readable. */
export function formatSessionCost(
  cost: ComposerSessionCost,
  locale: string
): string {
  try {
    return new Intl.NumberFormat(locale, {
      style: "currency",
      currency: cost.currency,
    }).format(cost.amount)
  } catch {
    return `${new Intl.NumberFormat(locale).format(cost.amount)} ${cost.currency}`
  }
}

function clamp(value: number, min: number, max: number) {
  if (Number.isNaN(value)) return min
  return Math.min(max, Math.max(min, value))
}

/** From this share of the context on, a phone shows the gauge too. */
const NEARLY_FULL = 0.75

// Assistant UI Elements' ComposerContext, localized for AOS. Usage values are
// expressed in thousands of tokens, matching the upstream component contract.
// The panel is a popover in the page's top layer: inside the composer, the
// conversation's scroll area would cut off whatever overhangs its edge.
export function ComposerContext({
  usage,
  visibleSegments = ["system", "tools", "messages"],
  lastTurn,
  cost,
  locale = "en",
  labels = DEFAULT_LABELS,
  open,
  onOpenChange,
  triggerRef,
  className,
}: {
  usage: ComposerUsage
  visibleSegments?: readonly ("system" | "tools" | "messages")[]
  lastTurn?: ComposerTurnUsage | undefined
  cost?: ComposerSessionCost | undefined
  /** Formats token counts and the cost; the popover copy comes from `labels`. */
  locale?: string
  labels?: ComposerContextLabels
  /** Hovering or pressing the trigger opens the panel; a caller may too. */
  open?: boolean | undefined
  onOpenChange?: ((open: boolean) => void) | undefined
  triggerRef?: Ref<HTMLButtonElement> | undefined
  className?: string | undefined
}) {
  const turnUsage = lastTurn ? formatTurnUsage(lastTurn, labels, locale) : ""
  const accounting = [
    ...(turnUsage ? [{ label: labels.lastTurn, value: turnUsage }] : []),
    ...(cost
      ? [
          {
            label: labels.sessionCost,
            value: formatSessionCost(cost, locale),
          },
        ]
      : []),
  ]
  const used = usage.system + usage.tools + usage.messages
  const fraction = usage.total === 0 ? 0 : used / usage.total
  const warn = fraction > 0.85
  // A phone has no room for a gauge that has nothing to say yet: until the
  // context fills up, only a screen reader or a keyboard finds it there.
  const quiet = fraction < NEARLY_FULL && !open
  const circumference = 2 * Math.PI * 6
  const segments = [
    {
      id: "system" as const,
      label: labels.system,
      value: usage.system,
      className: "bg-foreground/25",
    },
    {
      id: "tools" as const,
      label: labels.tools,
      value: usage.tools,
      className: "bg-foreground/45",
    },
    {
      id: "messages" as const,
      label: labels.messages,
      value: usage.messages,
      className: "bg-foreground/80",
    },
  ].filter((segment) => visibleSegments.includes(segment.id))

  return (
    <Popover.Root open={open} onOpenChange={(next) => onOpenChange?.(next)}>
      <Popover.Trigger
        ref={triggerRef}
        openOnHover
        delay={0}
        aria-label={labels.trigger}
        data-slot="composer-context-trigger"
        className={cn(
          ghostButton,
          "h-8 min-w-8 gap-1",
          quiet && "@max-[40rem]/workspace:not-focus-visible:sr-only",
          warn && "text-red-500 dark:text-red-400",
          className
        )}
      >
        <svg viewBox="0 0 16 16" className="size-4 -rotate-90" aria-hidden>
          <circle
            cx="8"
            cy="8"
            r="6"
            fill="none"
            strokeWidth="2.5"
            className="stroke-foreground/10"
          />
          <circle
            cx="8"
            cy="8"
            r="6"
            fill="none"
            strokeWidth="2.5"
            strokeLinecap="round"
            className="stroke-current transition-[stroke-dashoffset] duration-700 motion-reduce:transition-none"
            strokeDasharray={circumference}
            strokeDashoffset={circumference * (1 - clamp(fraction, 0, 1))}
          />
        </svg>
        <span
          aria-hidden
          className="hidden text-xs tabular-nums @max-[40rem]/workspace:inline"
        >
          {Math.round(fraction * 100)}%
        </span>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner
          side="top"
          align="end"
          sideOffset={6}
          collisionAvoidance={{ align: "shift" }}
          className="isolate z-50"
        >
          <Popover.Popup
            initialFocus={false}
            className={cn(
              paper,
              "flex origin-(--transform-origin) flex-col gap-2 rounded-lg p-2 outline-none",
              accounting.length ? "w-64" : "w-48",
              "transition-[opacity,scale] duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none",
              "data-ending-style:scale-[0.97] data-ending-style:opacity-0 data-starting-style:scale-[0.97] data-starting-style:opacity-0"
            )}
          >
            <div className="flex flex-col gap-1">
              <div className="flex items-baseline justify-between">
                <Popover.Title className="text-xs font-medium">
                  {labels.title}
                </Popover.Title>
                <p
                  className={cn(
                    mono,
                    "tabular-nums",
                    warn
                      ? "text-red-500 dark:text-red-400"
                      : "text-muted-foreground"
                  )}
                >
                  {Math.round(fraction * 100)}%
                </p>
              </div>
              <div className="flex h-1 w-full gap-px overflow-hidden rounded-full bg-foreground/[0.06]">
                {/*
                  A provider that attributes nothing still knows what it used,
                  so the bar reports that one unlabeled amount rather than
                  reading empty against a ring that shows the same context as
                  filled.
                */}
                {(segments.length
                  ? segments
                  : [
                      {
                        label: labels.total,
                        value: used,
                        className: "bg-foreground/80",
                      },
                    ]
                ).map((segment) => (
                  <span
                    key={segment.label}
                    className={cn(
                      "h-full transition-[width] duration-700 motion-reduce:transition-none",
                      segment.className
                    )}
                    style={{ width: `${pct(segment.value, usage.total)}%` }}
                  />
                ))}
              </div>
            </div>
            <div className="flex flex-col gap-1">
              {segments.map((segment) => (
                <div
                  key={segment.label}
                  className="flex items-center gap-1.5 text-xs leading-4 text-muted-foreground"
                >
                  <span
                    aria-hidden
                    className={cn("size-1.5 rounded-full", segment.className)}
                  />
                  <span className="flex-1">{segment.label}</span>
                  <span
                    className={cn(mono, "text-muted-foreground tabular-nums")}
                  >
                    {segment.value}k
                  </span>
                </div>
              ))}
            </div>
            <div className="h-px bg-foreground/[0.06]" />
            <div className="flex items-center justify-between text-xs leading-4 text-muted-foreground">
              <span>{labels.total}</span>
              <span className={cn(mono, "text-muted-foreground tabular-nums")}>
                {used}k / {usage.total}k
              </span>
            </div>
            {accounting.map((row) => (
              <div
                key={row.label}
                className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5 text-xs leading-4 text-muted-foreground"
              >
                <span>{row.label}</span>
                <span
                  className={cn(
                    mono,
                    "ms-auto whitespace-nowrap text-muted-foreground tabular-nums"
                  )}
                >
                  {row.value}
                </span>
              </div>
            ))}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  )
}
