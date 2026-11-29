import { currentHost } from "@/host"
import type { Locale } from "@/lib/i18n/config"
import type { Dictionary } from "@/lib/i18n/dictionary"

import { NativeScreen } from "./native-screen"

/**
 * What the app shows once the gateway refused it for speaking another wire
 * version: no reload can help, since the bundle ships inside the app.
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
      {host.kind === "app" ? (
        <p className="mt-4 text-xs text-muted-foreground">
          {copy.version.replace("{version}", host.appVersion)}
        </p>
      ) : null}
    </NativeScreen>
  )
}
