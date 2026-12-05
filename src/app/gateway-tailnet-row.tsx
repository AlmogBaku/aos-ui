import type { ReactNode } from "react"

import { buttonVariants } from "@/components/ui/button"
import { TailnetSignInLink } from "@/components/workspace/tailnet-notice"
import type { Dictionary } from "@/lib/i18n/dictionary"
import { cn } from "@/lib/utils"
import type { TailnetState } from "@/runtime-adapters/contracts"

/**
 * `template` with `{key}` replaced by `value`, kept left to right. The value
 * alone shortens when the row is narrow, at its own end, so the words around
 * it stay whole in either direction.
 */
function fill(template: string, key: string, value: string): ReactNode {
  const [before, after = ""] = template.split(`{${key}}`)
  return (
    <>
      {before ? <span className="flex-none">{before}</span> : null}
      <bdi dir="ltr" className="min-w-0 truncate">
        {value}
      </bdi>
      {after ? <span className="flex-none">{after}</span> : null}
    </>
  )
}

/** The node's address without its scheme: the host is what a person reads. */
function host(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}

/** Whether the node runs at the very origin the app already connects to. */
function runsAt(tailnet: TailnetState, origin: string): boolean {
  if (tailnet.state !== "running" || !tailnet.url) return false
  try {
    return new URL(tailnet.url).origin === new URL(origin).origin
  } catch {
    return false
  }
}

/**
 * The gateway's own Tailscale node as a settings row: on the tailnet at its
 * address, starting, waiting for a sign-in with the way to give it, not on a
 * tailnet, or failed and why. Nothing until the gateway has answered, and
 * nothing when the app already connects to the node's address, which the
 * Server row shows. Text takes the size of the group it sits in.
 */
export function GatewayTailnetRow({
  tailnet,
  origin,
  dictionary,
}: {
  tailnet: TailnetState | undefined
  /** The deployment origin the app connects to. */
  origin: string
  dictionary: Dictionary
}) {
  if (!tailnet || runsAt(tailnet, origin)) return null
  const copy = dictionary.nativeApp.settings
  const status =
    tailnet.state === "running"
      ? tailnet.url
        ? fill(copy.tailnetRunning, "url", host(tailnet.url))
        : copy.tailnetRunningBare
      : tailnet.state === "starting"
        ? copy.tailnetStarting
        : tailnet.state === "needs_login"
          ? copy.tailnetWaiting
          : tailnet.state === "off"
            ? copy.tailnetOff
            : tailnet.error
              ? fill(copy.tailnetFailed, "error", tailnet.error)
              : copy.tailnetFailedBare
  return (
    <div className="flex min-h-11 flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3 py-1.5">
      <span className="flex-none">{copy.tailnet}</span>
      <span className="flex min-w-0 items-center gap-2">
        <span
          role="status"
          className={cn(
            "flex min-w-0 whitespace-pre select-text",
            tailnet.state === "failed"
              ? "text-destructive"
              : "text-muted-foreground"
          )}
        >
          {typeof status === "string" ? (
            <span className="min-w-0 truncate">{status}</span>
          ) : (
            status
          )}
        </span>
        {tailnet.state === "needs_login" && tailnet.loginUrl ? (
          <TailnetSignInLink
            href={tailnet.loginUrl}
            className={cn(
              buttonVariants({ variant: "ghost", size: "sm" }),
              "-me-2.5 h-7 flex-none text-[length:inherit] text-primary"
            )}
          >
            {dictionary.workspace.tailnetConnect}
          </TailnetSignInLink>
        ) : null}
      </span>
    </div>
  )
}
