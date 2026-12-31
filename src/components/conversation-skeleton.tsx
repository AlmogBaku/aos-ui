import { cn } from "@/lib/utils"

import { Skeleton } from "./ui/skeleton"

const still = "motion-reduce:animate-none"

/** A conversation's outline: a question, an answer, and again. Decorative. */
export function ConversationSkeleton({ className }: { className?: string }) {
  return (
    <div aria-hidden="true" className={cn("flex flex-col gap-y-6", className)}>
      <Skeleton className={cn("ms-auto h-10 w-2/5 rounded-2xl", still)} />
      <div className="flex flex-col gap-y-2.5">
        <Skeleton className={cn("h-4 w-11/12 rounded-full", still)} />
        <Skeleton className={cn("h-4 w-4/5 rounded-full", still)} />
        <Skeleton className={cn("h-4 w-3/5 rounded-full", still)} />
      </div>
      <Skeleton className={cn("ms-auto h-10 w-1/3 rounded-2xl", still)} />
      <div className="flex flex-col gap-y-2.5">
        <Skeleton className={cn("h-4 w-10/12 rounded-full", still)} />
        <Skeleton className={cn("h-4 w-2/3 rounded-full", still)} />
      </div>
    </div>
  )
}

/**
 * The conversation's place while its Agents and Sessions load: its outline
 * over the composer's. `label` is what a screen reader hears.
 */
export function ConversationLoading({ label }: { label: string }) {
  return (
    <div
      role="status"
      className="mx-auto flex h-full w-full max-w-3xl animate-in flex-col px-5 pt-[calc(2rem+var(--chat-bar,0px))] pb-[max(1.25rem,env(safe-area-inset-bottom))] fill-mode-both [animation-delay:150ms] [animation-duration:250ms] fade-in motion-reduce:animate-none max-[40rem]:px-4"
    >
      <span className="sr-only">{label}</span>
      <ConversationSkeleton className="flex-1" />
      <div
        aria-hidden="true"
        className="h-24 flex-none rounded-[1.75rem] border border-border"
      />
    </div>
  )
}
