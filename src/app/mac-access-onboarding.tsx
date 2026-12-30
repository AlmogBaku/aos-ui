import { useEffect, useRef } from "react"

import { Button } from "@/components/ui/button"
import type { AppMacAccess } from "@/host"
import type { Locale } from "@/lib/i18n/config"
import type { Dictionary } from "@/lib/i18n/dictionary"

import { MacPermissions, useMacAccess } from "./mac-access-permissions"
import { NativeScreen } from "./native-screen"
import type { StagePicture } from "./onboarding-stage"

/**
 * Onboarding's last step on a Mac, once a server is connected: whether agents
 * may ask to use this Mac. It can be passed over, and Settings › Computer use holds
 * the same choice afterwards, with what connects an agent. A Mac that is set
 * up already goes straight on.
 */
export function MacAccessOnboarding({
  locale,
  dictionary,
  access,
  onPicture,
  onDone,
}: {
  locale: Locale
  dictionary: Dictionary
  access: AppMacAccess
  /** Has onboarding's small Mac show what is allowed so far. */
  onPicture: (picture: StagePicture) => void
  onDone: () => void
}) {
  const { status, permitted, busy, failed, change, permit } =
    useMacAccess(access)
  const copy = dictionary.nativeApp.macAccess
  const text = copy.onboarding
  const enabled = status?.enabled === true
  const done = enabled && permitted

  // Before the person sets it up, the picture shows what it would be like.
  const agent = !enabled || status.permissions.control
  const clear = !enabled || status.permissions.screen
  useEffect(
    () => onPicture({ awake: true, reaching: false, agent, clear }),
    [onPicture, agent, clear]
  )

  // Only the first answer says it was set up before this step.
  const first = useRef(true)
  useEffect(() => {
    if (!status || !first.current) return
    first.current = false
    if (done) onDone()
  }, [status, done, onDone])

  return (
    <NativeScreen
      locale={locale}
      title={done ? text.doneTitle : enabled ? text.setupTitle : text.title}
      focusTitle
    >
      <p className="mt-2 text-sm leading-6 text-pretty text-muted-foreground">
        {done
          ? text.doneBody
          : !enabled
            ? text.body
            : status.permissions.control
              ? text.setupNext
              : text.setupBody}
      </p>
      {enabled ? (
        <div className="mt-5 divide-y divide-border overflow-hidden rounded-xl border border-border bg-background text-sm">
          <MacPermissions
            permissions={status.permissions}
            permit={permit}
            dictionary={dictionary}
            rowClassName="flex min-h-14 items-center justify-between gap-3 px-3 py-2.5"
          />
        </div>
      ) : null}
      {failed ? (
        <p role="alert" className="mt-3 text-sm text-destructive">
          {copy.failed}
        </p>
      ) : null}
      <div className="mt-5 flex flex-wrap gap-2">
        {done ? (
          <Button onClick={onDone}>{text.open}</Button>
        ) : (
          <>
            {enabled ? null : (
              <Button
                disabled={status === undefined || busy}
                onClick={() => void change(true)}
              >
                {text.start}
              </Button>
            )}
            <Button
              variant="ghost"
              // Alone, its words line up with the ones above it.
              className={enabled ? "-ms-2.5" : undefined}
              disabled={busy}
              onClick={onDone}
            >
              {enabled ? text.later : text.skip}
            </Button>
          </>
        )}
      </div>
    </NativeScreen>
  )
}
