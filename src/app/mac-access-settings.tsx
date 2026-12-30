import {
  useEffect,
  useId,
  useRef,
  type ComponentType,
  type ReactNode,
} from "react"

import { Button } from "@/components/ui/button"
import {
  MAC_ACCESS_HOURS,
  type AppMacAccess,
  type MacAccessHours,
  type ShellMacAccess,
} from "@/host"
import { useCopyToClipboard } from "@/hooks/use-copy-to-clipboard"
import type { Dictionary } from "@/lib/i18n/dictionary"

import { MacPermissions, useMacAccess } from "./mac-access-permissions"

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
 * Settings › General on a Mac: the switch that lets agents ask to use it.
 * While it is on, the two permissions macOS has to give AOS, each with its own
 * Allow, and once both are given, what connects an agent.
 */
export function MacAccessSettings({
  access,
  dictionary,
  choiceRow: ChoiceRow,
  rowClassName,
  switchClassName,
}: {
  access: AppMacAccess
  dictionary: Dictionary
  /** The settings window's row with a list of choices. */
  choiceRow: ComponentType<{
    label: string
    value: string
    onChange: (value: string) => void
    children: ReactNode
  }>
  rowClassName: string
  switchClassName: string
}) {
  const copy = dictionary.nativeApp.macAccess
  const { status, permitted, busy, failed, change, setHours, permit } =
    useMacAccess(access)
  const id = useId()
  const switchRow = useRef<HTMLDivElement>(null)

  // Turning it on adds rows below the window's edge.
  const enabled = status?.enabled
  const wasEnabled = useRef(enabled)
  useEffect(() => {
    if (enabled && wasEnabled.current === false)
      switchRow.current
        ?.closest("section")
        ?.scrollIntoView?.({ block: "nearest" })
    wasEnabled.current = enabled
  }, [enabled])

  return (
    <>
      <div ref={switchRow} className={rowClassName}>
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
          <MacPermissions
            permissions={status.permissions}
            permit={permit}
            dictionary={dictionary}
            rowClassName={rowClassName}
          />
          {permitted ? (
            <ChoiceRow
              label={copy.limit}
              value={String(status.hours)}
              onChange={(value) =>
                void setHours(Number(value) as MacAccessHours)
              }
            >
              {MAC_ACCESS_HOURS.map((hours) => (
                <option key={hours} value={hours}>
                  {copy.hours[hours]}
                </option>
              ))}
            </ChoiceRow>
          ) : null}
          {!permitted ? null : status.url === null ? (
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
          {permitted ? (
            <CopyRow
              label={copy.terminal}
              hint={copy.terminalHint}
              text={status.terminal}
              copy={copy}
              className={rowClassName}
            />
          ) : null}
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
