import { ConversationLoading } from "./conversation-skeleton"
import { Skeleton } from "./ui/skeleton"

const row = "flex items-center gap-3"
const still = "motion-reduce:animate-none"

/**
 * The workspace's outline while its code and configuration load, so what
 * arrives takes the place of its own shape: the header and conversation, and
 * the Agent rail where the window has room for one.
 */
export function WorkspaceLoading({
  label,
  direction,
}: {
  label: string
  direction: "ltr" | "rtl"
}) {
  return (
    <main className="flex h-dvh bg-background" dir={direction}>
      <div
        aria-hidden="true"
        className="hidden w-62 flex-none flex-col gap-5 border-e border-border p-5 pt-16 lg:flex"
      >
        {["w-24", "w-32", "w-20", "w-28"].map((width) => (
          <div key={width} className={row}>
            <Skeleton className={`size-8 ${still}`} />
            <Skeleton className={`h-3.5 rounded-full ${width} ${still}`} />
          </div>
        ))}
      </div>
      <div className="flex min-w-0 flex-1 flex-col pt-[max(1.25rem,calc(env(safe-area-inset-top)-0.375rem))]">
        <div
          aria-hidden="true"
          className="flex flex-none items-start justify-between px-4 lg:hidden"
        >
          <Skeleton className={`size-11 rounded-full ${still}`} />
          <Skeleton className={`h-11 w-40 rounded-full ${still}`} />
          <Skeleton className={`size-11 rounded-full ${still}`} />
        </div>
        <div className="min-h-0 flex-1">
          <ConversationLoading label={label} />
        </div>
      </div>
    </main>
  )
}
