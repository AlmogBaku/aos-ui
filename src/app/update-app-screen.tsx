import { currentHost, type OlderSide } from "@/host"
import type { Locale } from "@/lib/i18n/config"
import type { Dictionary } from "@/lib/i18n/dictionary"

import { AppUpdateStatus } from "./app-update"
import { NativeScreen } from "./native-screen"

/**
 * What the app shows once the gateway refused it for speaking another wire
 * major: no reload can help, since the bundle ships inside the app. When the
 * app is the older side, the Mac looks for a newer release and offers to
 * install it; when the deployment is, only its operator can help.
 */
export function UpdateAppScreen({
  older,
  locale,
  dictionary,
}: {
  older: OlderSide
  locale: Locale
  dictionary: Dictionary
}) {
  const copy = dictionary.nativeApp.update
  const host = currentHost()
  const appIsOlder = older === "app"
  return (
    <NativeScreen
      locale={locale}
      title={appIsOlder ? copy.title : copy.deploymentTitle}
      role="alert"
    >
      <p className="mt-2 text-sm leading-6 text-muted-foreground">
        {appIsOlder ? copy.body : copy.deploymentBody}
      </p>
      {appIsOlder && host.kind === "app" && host.updates ? (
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
