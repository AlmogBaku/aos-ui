import { appLinkFor } from "@/host/app-links"
import { isAppPage } from "@/host/detect"
import { stripLocaleFromPathname } from "@/lib/i18n/routing"
import {
  buildWorkspacePathname,
  parseWorkspacePathname,
} from "@/lib/workspace-routing"

/**
 * Handing a Session from the browser to the AOS app, which exists for macOS
 * and iOS alone. A browser cannot tell whether the app is installed, so the
 * hand-off is the operator's own choice: once from a Session's menu, or on
 * every fresh arrival while the preference is on.
 */

const PREFERENCE_KEY = "aos-ui.open-session-links-in-app"

type PreferenceStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">

/** iPadOS presents itself as a Mac, so the Mac covers it too. */
export function isAppPlatform(userAgent: string): boolean {
  return /\b(?:Macintosh|iPhone|iPad|iPod)\b/u.test(userAgent)
}

/** Whether this page may offer the hand-off: a browser on a platform the app runs on. */
export function canOpenInApp(scope: typeof globalThis = globalThis): boolean {
  return !isAppPage(scope) && isAppPlatform(scope.navigator?.userAgent ?? "")
}

/** The `aos:` link that opens this Session in the app. */
export function appSessionLink(agentId: string, sessionId: string): string {
  return appLinkFor(buildWorkspacePathname({ agentId, sessionId }))
}

const browserStorage = (): PreferenceStorage | undefined => {
  try {
    return globalThis.localStorage
  } catch {
    return undefined
  }
}

export function readOpenLinksInApp(
  storage: PreferenceStorage | undefined = browserStorage()
): boolean {
  try {
    return storage?.getItem(PREFERENCE_KEY) === "true"
  } catch {
    return false
  }
}

export function writeOpenLinksInApp(
  enabled: boolean,
  storage: PreferenceStorage | undefined = browserStorage()
) {
  try {
    if (enabled) storage?.setItem(PREFERENCE_KEY, "true")
    else storage?.removeItem(PREFERENCE_KEY)
  } catch {
    // A browser that refuses storage keeps the preference off.
  }
}

export type ArrivalInput = {
  pathname: string
  /** `PerformanceNavigationTiming.type` of this page load. */
  navigationType: string
  enabled: boolean
  platform: boolean
}

/**
 * The `aos:` link a page load should hand to the app, or undefined to stay.
 * Only a fresh navigation onto a Session hands off, so a reload or a step
 * back keeps the operator in the browser instead of bouncing them again.
 */
export function arrivalAppLink({
  pathname,
  navigationType,
  enabled,
  platform,
}: ArrivalInput): string | undefined {
  if (!enabled || !platform || navigationType !== "navigate") return undefined
  const selection = parseWorkspacePathname(stripLocaleFromPathname(pathname))
  if (!selection?.agentId || !selection.sessionId) return undefined
  return appSessionLink(selection.agentId, selection.sessionId)
}

/** Hands this page load to the app when `arrivalAppLink` says so. */
export function openArrivalInApp(scope: typeof globalThis = globalThis) {
  const entry = scope.performance?.getEntriesByType?.("navigation")[0] as
    | PerformanceNavigationTiming
    | undefined
  const link = arrivalAppLink({
    pathname: scope.location.pathname,
    // A browser that reports no navigation type stays put.
    navigationType: entry?.type ?? "unknown",
    enabled: readOpenLinksInApp(),
    platform: canOpenInApp(scope),
  })
  if (link) scope.location.assign(link)
}
