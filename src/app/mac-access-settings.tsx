import { useEffect, useId, useState, type ReactNode } from "react"

import { Button } from "@/components/ui/button"
import type { AppMacAccess, ShellMacAccess } from "@/host"
import { useCopyToClipboard } from "@/hooks/use-copy-to-clipboard"
import type { Dictionary } from "@/lib/i18n/dictionary"

const DRIVER_PAGE = "https://cua.ai/docs/cua-driver"

/** What an agent's MCP settings take, in the form most of them share. */
const connectionOf = ({ url, key }: ShellMacAccess) =>
  JSON.stringify(
    {
      mcpServers: {
        mac: {
          type: "http",
          url,
          headers: { Authorization: `Bearer ${key}` },
        },
      },
    },
    null,
    2
  )

/**
 * Settings › General on a Mac: the switch that lets agents ask to use it, and
 * while it is on, what is missing or what to copy.
 */
export function MacAccessSettings({
  access,
  openExternal,
  dictionary,
  rowClassName,
  switchClassName,
}: {
  access: AppMacAccess
  openExternal: (url: string) => boolean
  dictionary: Dictionary
  rowClassName: string
  switchClassName: string
}) {
  const copy = dictionary.nativeApp.macAccess
  const [status, setStatus] = useState<ShellMacAccess>()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const id = useId()

  // Read again on focus: cua-driver or Tailscale may have been set up since.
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
    return () => {
      active = false
      window.removeEventListener("focus", read)
    }
  }, [access])

  const change = async (enabled: boolean) => {
    setBusy(true)
    setFailed(false)
    try {
      setStatus(await access.set(enabled))
    } catch {
      setFailed(true)
    }
    setBusy(false)
  }

  return (
    <>
      <div className={rowClassName}>
        <label htmlFor={id} className="font-medium">
          {copy.allow}
        </label>
        <input
          id={id}
          type="checkbox"
          role="switch"
          checked={status?.enabled ?? false}
          disabled={status === undefined || busy}
          onChange={(event) => void change(event.target.checked)}
          className={switchClassName}
        />
      </div>
      {failed ? (
        <p role="alert" className="px-3 py-2 text-destructive">
          {copy.failed}
        </p>
      ) : null}
      {status?.enabled ? (
        <>
          {status.driver ? null : (
            <div className={rowClassName}>
              <p>{copy.noDriver}</p>
              <Button
                size="sm"
                variant="outline"
                onClick={() => openExternal(DRIVER_PAGE)}
              >
                {copy.getDriver}
              </Button>
            </div>
          )}
          {status.url === null ? (
            <p className="px-3 py-2">{copy.noTailscale}</p>
          ) : (
            <CopyRow
              label={copy.connect}
              hint={copy.connectHint}
              text={connectionOf(status)}
              copy={copy}
              className={rowClassName}
            />
          )}
          <CopyRow
            label={copy.terminal}
            hint={copy.terminalHint}
            text={status.terminal}
            copy={copy}
            className={rowClassName}
          />
        </>
      ) : null}
    </>
  )
}

function CopyRow({
  label,
  hint,
  text,
  copy,
  className,
}: {
  label: string
  hint: ReactNode
  text: string
  copy: { copy: string; copied: string }
  className: string
}) {
  const { isCopied, copyToClipboard } = useCopyToClipboard()
  const id = useId()
  return (
    <div className={className}>
      <div>
        <p id={id} className="font-medium">
          {label}
        </p>
        <p className="text-[0.6875rem] text-muted-foreground">{hint}</p>
      </div>
      <Button
        size="sm"
        variant="outline"
        aria-describedby={id}
        onClick={() => copyToClipboard(text)}
      >
        <span role="status">{isCopied ? copy.copied : copy.copy}</span>
      </Button>
    </div>
  )
}
