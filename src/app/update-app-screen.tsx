import { currentHost } from "@/host"
import type { Locale } from "@/lib/i18n/config"
import type { Dictionary } from "@/lib/i18n/dictionary"

import { AppUpdateStatus } from "./app-update"
import { NativeScreen } from "./native-screen"

/**
 * What the app shows once the gateway refused it for speaking another wire
 * version: no reload can help, since the bundle ships inside the app. On the
 * Mac it looks for a newer release and offers to install it.
 */
export function UpdateAppScreen({
  locale,
  dictionary,
}: {
  locale: Locale
  dictionary: Dictionary
}) {
  const copy = dictionary.nativeApp.update
  const host = currentHost()
  return (
    <NativeScreen locale={locale} title={copy.title} role="alert">
      <p className="mt-2 text-sm leading-6 text-muted-foreground">
        {copy.body}
      </p>
      {host.kind === "app" && host.updates ? (
        <AppUpdateStatus
          updates={host.updates}
          dictionary={dictionary}
          className="mt-5 flex items-center justify-between gap-3 text-sm"
        />
      ) : null}
      {host.kind === "app" ? (
        <p className="mt-4 text-xs text-muted-foreground">
          {copy.version.replace("{version}", host.appVersion)}
        </p>
      ) : null}
    </NativeScreen>
  )
}
