import { ExternalLink } from "lucide-react"
import type { MouseEvent, ReactNode } from "react"

import { buttonVariants } from "@/components/ui/button"
import { SystemNotice } from "@/components/ui/system-notice"
import { currentHost } from "@/host"
import type { Locale } from "@/lib/i18n/config"
import type { Dictionary } from "@/lib/i18n/dictionary"
import { cn } from "@/lib/utils"
import type { TailnetState } from "@/runtime-adapters/contracts"

/**
 * The gateway node's Tailscale sign-in page: a new tab in a browser, the
 * system browser in the app, which opens `https:` links only.
 */
export function TailnetSignInLink({
  href,
  className,
  children,
}: {
  href: string
  className?: string
  children: ReactNode
}) {
  const open = (event: MouseEvent<HTMLAnchorElement>) => {
    const host = currentHost()
    if (host.kind !== "app") return
    event.preventDefault()
    host.openExternal(href)
  }
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={className}
      onClick={open}
    >
      {children}
    </a>
  )
}

/**
 * Tells the operator the gateway's Tailscale node waits for a sign-in, with
 * the way to give it; nothing in any other state. Only an operator runtime
 * reports the node, so a guest never sees it.
 */
export function TailnetNotice({
  tailnet,
  locale,
  dictionary,
}: {
  tailnet: TailnetState | undefined
  locale: Locale
  dictionary: Dictionary
}) {
  if (tailnet?.state !== "needs_login") return null
  const copy = dictionary.workspace
  return (
    <SystemNotice
      tone="info"
      title={copy.tailnetNotice}
      detail={copy.tailnetNoticeNote}
      locale={locale}
    >
      {tailnet.loginUrl ? (
        <TailnetSignInLink
          href={tailnet.loginUrl}
          className={cn(buttonVariants({ size: "sm" }))}
        >
          {copy.tailnetConnect}
          <ExternalLink aria-hidden="true" />
        </TailnetSignInLink>
      ) : null}
    </SystemNotice>
  )
}
