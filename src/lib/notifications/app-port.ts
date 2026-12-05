import type { AppNotifications } from "@/host"

import type { BrowserNotificationPort } from "./browser-port"
import type { BrowserPermission } from "./policy"

/**
 * The native app's notification permission, as the workspace's switch reads
 * and asks for it: the OS's answer about this app, not the webview's. The
 * app's alerts arrive through APNs alone, so nothing is shown from the page;
 * a deployment that does not send through APNs leaves the app quiet.
 *
 * The OS answers asynchronously, so `getPermission` returns the last answer
 * and asks again; a different answer is reported as a permission change,
 * which is how a switch flipped in System Settings is noticed.
 */
export function createAppNotificationPort(
  notifications: Pick<AppNotifications, "permission" | "requestPermission">
): BrowserNotificationPort {
  let permission: BrowserPermission = "default"
  const listeners = new Set<() => void>()
  const settle = (next: BrowserPermission) => {
    if (next === permission) return
    permission = next
    for (const listener of [...listeners]) listener()
  }
  const refresh = () => {
    void notifications.permission().then(settle, () => undefined)
  }
  return {
    getPermission() {
      refresh()
      return permission
    },
    async requestPermission() {
      permission = await notifications.requestPermission()
      return permission
    },
    show: () => ({ close() {} }),
    subscribePermissionChanges(listener) {
      listeners.add(listener)
      refresh()
      return () => listeners.delete(listener)
    },
  }
}
