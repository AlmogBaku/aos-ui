import { useEffect, useId, type ComponentType, type ReactNode } from "react"

import { Button } from "@/components/ui/button"
import {
  MAC_ACCESS_HOURS,
  type AppMacAccess,
  type MacAccessHours,
} from "@/host"
import { useCopyToClipboard } from "@/hooks/use-copy-to-clipboard"
import type { Dictionary } from "@/lib/i18n/dictionary"

import type { Locale } from "@/lib/i18n/config"
import type { WorkspaceAdapter } from "@/runtime-adapters/contracts"

import type { SettingsGroup } from "./app-notification-settings"
import { MacAgents } from "./mac-access-agents"
import { MacPhones } from "./mac-access-phones"
import { MacPermissions, useMacAccess } from "./mac-access-permissions"

/**
 * Settings › Computer use: the switch that lets agents ask to use it.
 * While it is on, the two permissions macOS has to give AOS, each with its own
 * Allow, and once both are given, the agents that connected and the iPhones
 * that may answer them.
 */
export function MacAccessSettings({
  access,
  workspace,
  onNeedsWorkspace,
  locale,
  dictionary,
  group: Group,
  choiceRow: ChoiceRow,
  rowClassName,
  switchClassName,
}: {
  access: AppMacAccess
  /** Lists the agents to connect; undefined until it is asked for. */
  workspace: WorkspaceAdapter | undefined
  onNeedsWorkspace: () => void
  locale: Locale
  dictionary: Dictionary
  /** The settings window's group of rows. */
  group: (
    props: Partial<Parameters<SettingsGroup>[0]> & { label?: string }
  ) => ReactNode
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
  const {
    status,
    permitted,
    busy,
    failed,
    change,
    setHours,
    permit,
    refresh,
    disconnect,
    unpair,
  } = useMacAccess(access)
  const id = useId()
  const agentsShown = status?.enabled === true && permitted
  useEffect(() => {
    if (agentsShown) onNeedsWorkspace()
  }, [agentsShown, onNeedsWorkspace])

  return (
    <>
      <Group label={copy.heading} footnote={copy.footnote}>
        <div className={rowClassName}>
          <label htmlFor={id}>{copy.allow}</label>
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
          </>
        ) : null}
      </Group>
      {agentsShown && status ? (
        <>
          <Group heading={dictionary.nativeApp.settings.agents}>
            <MacAgents
              agents={status.agents}
              server={{ name: status.name, url: status.url }}
              access={access}
              workspace={workspace}
              busy={busy}
              onInvited={refresh}
              disconnect={disconnect}
              locale={locale}
              dictionary={dictionary}
              rowClassName={rowClassName}
            />
          </Group>
          {status.url === null ? null : (
            <Group heading={copy.phones.heading}>
              <MacPhones
                phones={status.phones}
                access={access}
                busy={busy}
                onPaired={refresh}
                remove={unpair}
                dictionary={dictionary}
                rowClassName={rowClassName}
              />
            </Group>
          )}
          <Group label={copy.terminal}>
            <CopyRow
              label={copy.terminal}
              hint={copy.terminalHint}
              text={status.terminal}
              copy={copy}
              className={rowClassName}
            />
          </Group>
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
        <p id={id}>{label}</p>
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
