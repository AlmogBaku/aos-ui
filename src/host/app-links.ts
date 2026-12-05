import {
  buildWorkspacePathname,
  parseWorkspacePathname,
} from "@/lib/workspace-routing"

import { APP_LINK_SCHEME } from "./shell-contract"

/**
 * The workspace path a custom-scheme link names, or `undefined` to drop it.
 * A link carries an Agent and a Session and nothing else:
 * `aos:/<agent>/<session>` or `aos:///<agent>/<session>`, each id one
 * percent-encoded segment. A link naming a host (`aos://example/…`), a port,
 * credentials, a query (where an address could ride), a fragment, or any
 * other path is dropped, so a link can only navigate within the workspace and
 * never point the app anywhere.
 */
export function resolveAppLink(link: string): string | undefined {
  let url: URL
  try {
    url = new URL(link)
  } catch {
    return undefined
  }
  if (
    url.protocol !== `${APP_LINK_SCHEME}:` ||
    url.host !== "" ||
    url.username !== "" ||
    url.password !== "" ||
    url.search !== "" ||
    url.hash !== "" ||
    // `aos:a/b` has no root, and `aos://` with an empty path is no Session.
    !url.pathname.startsWith("/") ||
    url.pathname.startsWith("//")
  )
    return undefined
  const selection = parseWorkspacePathname(url.pathname)
  if (!selection?.agentId || !selection.sessionId) return undefined
  const pathname = buildWorkspacePathname(selection)
  // Only a path written the way the workspace writes its own, so one link
  // cannot name a Session two ways.
  return pathname === url.pathname ? pathname : undefined
}

/** The custom-scheme link that opens `pathname` in the app: `aos:/<agent>/<session>`. */
export function appLinkFor(pathname: string): string {
  return `${APP_LINK_SCHEME}:${pathname}`
}

/**
 * The custom-scheme link a tapped notification names, or `undefined` when its
 * data carries no Agent and Session. The gateway's APNs notification carries
 * both ids as top-level strings, which the notifications plugin hands over as
 * the tap's `data`; the link then goes through `resolveAppLink` like any other.
 */
export function notificationLink(tap: unknown): string | undefined {
  if (typeof tap !== "object" || tap === null) return undefined
  const data = (tap as { data?: unknown }).data
  if (typeof data !== "object" || data === null) return undefined
  const { agentId, sessionId } = data as Record<string, unknown>
  if (typeof agentId !== "string" || typeof sessionId !== "string")
    return undefined
  if (!agentId || !sessionId) return undefined
  return appLinkFor(buildWorkspacePathname({ agentId, sessionId }))
}
