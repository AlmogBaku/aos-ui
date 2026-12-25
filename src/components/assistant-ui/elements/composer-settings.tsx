"use client"

import { DirectionProvider } from "@base-ui/react/direction-provider"
import { Popover } from "@base-ui/react/popover"
import { Select } from "@base-ui/react/select"
import { Switch } from "@base-ui/react/switch"
import {
  CheckIcon,
  ChevronDownIcon,
  Loader2Icon,
  SlidersHorizontalIcon,
} from "lucide-react"
import { useId } from "react"

import type { ComposerSetting } from "@/components/assistant-ui/composer-features"
import {
  ModelSelectorStatus,
  SELECTOR_TRIGGER_CLASS,
  type ModelSelectorLabels,
} from "@/components/assistant-ui/elements/model-selector"
import type { LocaleDirection } from "@/lib/i18n/config"
import { cn } from "@/lib/utils"
import { ghostButton, paper } from "./voice-surfaces"

/** ACP's category for the option that decides what the Agent may do unasked. */
const MODE_CATEGORY = "mode"

type SelectSetting = Extract<ComposerSetting, { type: "select" }>
type BooleanSetting = Extract<ComposerSetting, { type: "boolean" }>

type SettingsProps = {
  direction: LocaleDirection
  labels: Pick<ModelSelectorLabels, "switching" | "retry">
}

/**
 * A select rather than the model's searchable roster: a setting has a handful
 * of choices, which the arrow keys reach without a search field to hold focus.
 */
function SettingPicker({
  setting,
  direction,
  labels,
  className,
}: SettingsProps & { setting: SelectSetting; className?: string }) {
  const selection = setting.selection ?? { status: "idle" }
  const pending = selection.status === "pending"
  const current = setting.options.find(
    ({ value }) => value === setting.currentValue
  )
  return (
    <DirectionProvider direction={direction}>
      <Select.Root
        modal={false}
        // Typing at the closed trigger picks too, which nobody meant to do.
        onValueChange={(value, details) => {
          if (value !== null && details.reason === "item-press")
            void setting.update(value)
        }}
        value={setting.currentValue}
      >
        <Select.Trigger
          aria-busy={pending || undefined}
          aria-label={setting.name}
          className={cn(SELECTOR_TRIGGER_CLASS, className)}
        >
          <span
            className={cn("truncate", pending && "text-muted-foreground")}
            dir="auto"
          >
            {current?.name ?? setting.currentValue}
          </span>
          {pending ? (
            <Loader2Icon
              aria-hidden
              className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none"
            />
          ) : (
            <ChevronDownIcon
              aria-hidden
              className="size-3.5 shrink-0 opacity-60"
            />
          )}
        </Select.Trigger>
        <Select.Portal>
          <Select.Positioner
            align="start"
            alignItemWithTrigger={false}
            className="isolate z-50"
            collisionPadding={8}
            side="top"
            sideOffset={6}
          >
            <Select.Popup
              className={cn(
                paper,
                "flex max-h-(--available-height) max-w-[min(20rem,var(--available-width))] min-w-40 flex-col rounded-xl outline-none"
              )}
              dir={direction}
            >
              <ModelSelectorStatus labels={labels} selection={selection} />
              <Select.List className="overflow-y-auto overscroll-contain p-1">
                {setting.options.map(({ value, name, description }) => (
                  <Select.Item
                    className="relative flex cursor-default flex-col justify-center rounded-lg py-1 ps-2 pe-8 text-sm outline-none select-none data-highlighted:bg-accent data-highlighted:text-accent-foreground data-selected:font-medium [@media(pointer:coarse)]:min-h-11"
                    key={value}
                    label={name}
                    value={value}
                  >
                    <Select.ItemText>{name}</Select.ItemText>
                    {description ? (
                      <span className="text-xs font-normal text-muted-foreground">
                        {description}
                      </span>
                    ) : null}
                    <Select.ItemIndicator className="absolute end-2">
                      <CheckIcon aria-hidden className="size-4" />
                    </Select.ItemIndicator>
                  </Select.Item>
                ))}
              </Select.List>
            </Select.Popup>
          </Select.Positioner>
        </Select.Portal>
      </Select.Root>
    </DirectionProvider>
  )
}

function SettingSwitch({
  setting,
  labelledBy,
}: {
  setting: BooleanSetting
  labelledBy: string
}) {
  const pending = setting.selection?.status === "pending"
  return (
    <Switch.Root
      aria-busy={pending || undefined}
      aria-labelledby={labelledBy}
      checked={setting.currentValue}
      // The hit area stays large on touch while the track keeps its size.
      className="group/switch grid h-11 shrink-0 place-items-center rounded-md px-1.5 outline-none focus-visible:ring-2 focus-visible:ring-ring/40 @min-[64rem]/workspace:h-7"
      onCheckedChange={(checked) => void setting.update(checked)}
    >
      <span
        className={cn(
          "flex h-4.5 w-8 items-center rounded-full bg-muted-foreground/60 p-0.5 transition-colors group-data-checked/switch:bg-primary motion-reduce:transition-none",
          pending && "opacity-60"
        )}
      >
        <Switch.Thumb className="size-3.5 rounded-full bg-background transition-[margin] motion-reduce:transition-none data-checked:ms-3.5" />
      </span>
    </Switch.Root>
  )
}

function SettingRow({
  setting,
  direction,
  labels,
}: SettingsProps & { setting: ComposerSetting }) {
  const nameId = useId()
  return (
    <div>
      <div className="flex min-w-0 items-center justify-between gap-3 px-3">
        <div className="min-w-0 py-1">
          <p className="text-xs font-medium" dir="auto" id={nameId}>
            {setting.name}
          </p>
          {setting.description ? (
            <p className="text-xs text-muted-foreground" dir="auto">
              {setting.description}
            </p>
          ) : null}
        </div>
        {setting.type === "boolean" ? (
          <SettingSwitch labelledBy={nameId} setting={setting} />
        ) : (
          <SettingPicker
            className="max-w-1/2 shrink-0"
            direction={direction}
            labels={labels}
            setting={setting}
          />
        )}
      </div>
      {/* A picker reports its own state in its popup; a switch has none. */}
      {setting.type === "boolean" ? (
        <ModelSelectorStatus
          labels={labels}
          selection={setting.selection ?? { status: "idle" }}
        />
      ) : null}
    </div>
  )
}

/**
 * The Session's settings beside the model. The mode has a picker of its own in
 * the composer; the rest, of which a runtime may send many, share one panel.
 */
export function ComposerSettings({
  settings,
  title,
  ...shared
}: SettingsProps & {
  settings: readonly ComposerSetting[]
  title: string
}) {
  const mode = settings.find(
    (setting): setting is SelectSetting =>
      setting.type === "select" && setting.category === MODE_CATEGORY
  )
  const rest = settings.filter((setting) => setting !== mode)
  return (
    <>
      {mode ? (
        // The mode decides what runs unasked, so a narrow rail cuts the model's
        // name before this one.
        <SettingPicker
          className="shrink-0 @max-[40rem]/workspace:max-w-26"
          setting={mode}
          {...shared}
        />
      ) : null}
      {rest.length ? (
        <Popover.Root>
          <Popover.Trigger
            aria-label={title}
            className={cn(
              ghostButton,
              "size-11 shrink-0 @min-[64rem]/workspace:size-8"
            )}
          >
            <SlidersHorizontalIcon aria-hidden className="size-3.5" />
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Positioner
              align="start"
              className="isolate z-50"
              collisionPadding={8}
              side="top"
              sideOffset={6}
            >
              <Popover.Popup
                className={cn(
                  paper,
                  "flex max-h-(--available-height) w-80 max-w-(--available-width) flex-col gap-1 overflow-y-auto rounded-xl py-2 outline-none"
                )}
                dir={shared.direction}
              >
                <Popover.Title className="px-3 pb-1 text-xs text-muted-foreground">
                  {title}
                </Popover.Title>
                {rest.map((setting) => (
                  <SettingRow
                    key={setting.configId}
                    setting={setting}
                    {...shared}
                  />
                ))}
              </Popover.Popup>
            </Popover.Positioner>
          </Popover.Portal>
        </Popover.Root>
      ) : null}
    </>
  )
}
