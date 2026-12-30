import { Check } from "lucide-react"
import { useCallback, useEffect, useId, useState } from "react"

import { Button } from "@/components/ui/button"
import type {
  AppMacAccess,
  MacAccessHours,
  MacPermission,
  ShellMacAccess,
} from "@/host"
import type { Dictionary } from "@/lib/i18n/dictionary"

/** How often it looks whether macOS allows AOS yet, while it does not. */
const LOOK_AGAIN = 1500

/** Whether agents may ask to use this Mac, and what macOS still has to allow. */
export function useMacAccess(access: AppMacAccess) {
  const [status, setStatus] = useState<ShellMacAccess>()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)

  const permitted =
    status !== undefined &&
    status.permissions.control &&
    status.permissions.screen
  // The person answers macOS in System Settings, with this window in view.
  const waiting = status?.enabled === true && !permitted

  // Read again on focus: Tailscale may have been set up since.
  useEffect(() => {
    let active = true
    const read = () =>
      void access.status().then(
        (next) => {
          if (active) setStatus(next)
        },
        () => undefined
      )
    read()
    window.addEventListener("focus", read)
    const timer = waiting ? window.setInterval(read, LOOK_AGAIN) : undefined
    return () => {
      active = false
      window.clearInterval(timer)
      window.removeEventListener("focus", read)
    }
  }, [access, waiting])

  const save = useCallback(async (saved: Promise<ShellMacAccess>) => {
    setBusy(true)
    setFailed(false)
    try {
      setStatus(await saved)
    } catch {
      setFailed(true)
    }
    setBusy(false)
  }, [])
  const change = useCallback(
    (enabled: boolean) => save(access.set(enabled)),
    [access, save]
  )
  const setHours = useCallback(
    (hours: MacAccessHours) => save(access.setHours(hours)),
    [access, save]
  )

  const permit = useCallback(
    async (permission: MacPermission, settings: boolean) => {
      setFailed(false)
      try {
        await access.permit(permission, settings)
        setStatus(await access.status())
      } catch {
        setFailed(true)
      }
    },
    [access]
  )

  return { status, permitted, busy, failed, change, setHours, permit }
}

/** The two permissions macOS has to give AOS, one after the other. */
export function MacPermissions({
  permissions,
  permit,
  dictionary,
  rowClassName,
}: {
  permissions: ShellMacAccess["permissions"]
  permit: (permission: MacPermission, settings: boolean) => Promise<void>
  dictionary: Dictionary
  rowClassName: string
}) {
  const copy = dictionary.nativeApp.macAccess
  return (["control", "screen"] as const).map((permission) => (
    <PermissionRow
      key={permission}
      label={copy[permission]}
      hint={copy[`${permission}Hint`]}
      given={permissions[permission]}
      // One at a time: macOS can lose the second of two requests.
      ready={permission === "control" || permissions.control}
      permit={(settings) => permit(permission, settings)}
      copy={copy}
      openSettings={dictionary.nativeApp.settings.openSystemSettings.macos}
      className={rowClassName}
    />
  ))
}

/**
 * One permission. Allow brings up macOS's own prompt, and the shell guides the
 * person in System Settings (`src-tauri/src/mac_guide.rs`). The row then keeps
 * the way there, since they may have closed the prompt.
 */
function PermissionRow({
  label,
  hint,
  given,
  ready,
  permit,
  copy,
  openSettings,
  className,
}: {
  label: string
  hint: string
  given: boolean
  ready: boolean
  permit: (settings: boolean) => Promise<void>
  copy: Dictionary["nativeApp"]["macAccess"]
  openSettings: string
  className: string
}) {
  const [asked, setAsked] = useState(false)
  const id = useId()
  return (
    <div className={className}>
      <div className="min-w-0">
        <p id={id} className="font-medium">
          {label}
        </p>
        <p
          role="status"
          className="text-[0.6875rem] text-pretty text-muted-foreground"
        >
          {asked && !given ? copy.asked : hint}
        </p>
      </div>
      {given ? (
        <span className="flex flex-none items-center gap-1 text-muted-foreground">
          <Check aria-hidden="true" className="size-3.5 text-success" />
          {copy.permitted}
        </span>
      ) : (
        <Button
          size="sm"
          variant={asked ? "outline" : "default"}
          disabled={!ready}
          aria-describedby={id}
          onClick={() => {
            setAsked(true)
            void permit(asked)
          }}
        >
          {asked ? openSettings : copy.permit}
        </Button>
      )}
    </div>
  )
}
