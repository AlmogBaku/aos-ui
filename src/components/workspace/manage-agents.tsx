"use client"

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react"
import { Switch } from "@base-ui/react/switch"
import { Plus, X } from "lucide-react"

import {
  resolveAgentIcons,
  visibilityPatch,
} from "@/components/agent-icons/allocation"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Skeleton } from "@/components/ui/skeleton"
import { getLocaleDirection, type Locale } from "@/lib/i18n/config"
import type { Dictionary } from "@/lib/i18n/dictionary"
import type {
  AgentCatalogEntry,
  AgentUpdate,
  WorkspaceAdapter,
} from "@/runtime-adapters/contracts"
import { WorkspaceAgentTile } from "./workspace-agent-tile"

/**
 * Manage Agents as a dialog: the Agent list, and the way to create one where
 * the runtime offers its creator.
 */
export function ManageAgents({
  open,
  onOpenChange,
  workspace,
  locale,
  dictionary,
  onVisibilityChanged,
  onNewAgent,
  onActionError,
  creatorAvailable = false,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  workspace: WorkspaceAdapter
  locale: Locale
  dictionary: Dictionary
  onVisibilityChanged: () => Promise<void>
  onNewAgent: () => Promise<void>
  onActionError: (error: unknown) => void
  creatorAvailable?: boolean
}) {
  const copy = dictionary.agentManagement
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        dir={getLocaleDirection(locale)}
        showCloseButton={false}
        className="flex max-h-[calc(100dvh-2rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-xl motion-reduce:data-open:animate-none motion-reduce:data-closed:animate-none"
        overlayClassName="motion-reduce:data-open:animate-none motion-reduce:data-closed:animate-none"
        finalFocus={() =>
          [
            ...document.querySelectorAll<HTMLElement>("[data-manage-agents]"),
          ].find((element) => element.checkVisibility?.() ?? true) ??
          document.querySelector<HTMLElement>(
            `button[aria-label="${dictionary.actions.openAgents}"]`
          )
        }
      >
        <DialogHeader className="gap-2 px-6 pe-16 pt-6 pb-5">
          <DialogTitle>{dictionary.workspace.manageAgents}</DialogTitle>
          <DialogDescription>{copy.description}</DialogDescription>
        </DialogHeader>
        <DialogClose
          render={
            <Button
              className="absolute end-3 top-3 size-11"
              variant="ghost"
              size="icon"
              aria-label={dictionary.actions.closePanel}
            />
          }
        >
          <X />
        </DialogClose>
        {/* Mounted with the dialog, so each opening reads the catalog afresh. */}
        <ManageAgentsList
          className="min-h-0 overflow-y-auto px-6"
          workspace={workspace}
          dictionary={dictionary}
          onVisibilityChanged={onVisibilityChanged}
          footer={(busy) =>
            creatorAvailable ? (
              <div className="flex flex-col items-end gap-2 border-t px-6 py-4">
                <Button
                  className="min-h-11"
                  disabled={busy}
                  onClick={() => {
                    onOpenChange(false)
                    void onNewAgent().catch(onActionError)
                  }}
                >
                  <Plus data-icon="inline-start" />
                  {dictionary.actions.newAgent}
                </Button>
              </div>
            ) : null
          }
        />
      </DialogContent>
    </Dialog>
  )
}

/**
 * The Agents the runtime lists, each with whether it shows in the workspace
 * and whether it may notify, where the runtime lets the operator change them.
 * Used by the Manage Agents dialog and by the app's Settings. It reads the
 * catalog when it mounts and whenever the runtime reports a change, and makes
 * one write at a time, each confirmed by a fresh read.
 */
export function ManageAgentsList({
  workspace,
  dictionary,
  onVisibilityChanged,
  className,
  footer,
}: {
  workspace: WorkspaceAdapter
  dictionary: Dictionary
  /** After a confirmed write, so whatever else lists Agents can read again. */
  onVisibilityChanged: () => Promise<void>
  className?: string
  /** Rendered after the list; `busy` while a write is in flight. */
  footer?: (busy: boolean) => ReactNode
}) {
  const [entries, setEntries] = useState<AgentCatalogEntry[] | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  /** Which write last failed, so its message names what was not saved. */
  const [updateFailed, setUpdateFailed] = useState<
    "visibility" | "mute" | null
  >(null)
  const [pending, setPending] = useState<string | null>(null)
  const lifetime = useRef<{ active: boolean; mutating: boolean } | null>(null)
  const generation = useRef(0)
  const copy = dictionary.agentManagement
  const updateMessage =
    updateFailed === "mute"
      ? copy.muteFailed
      : updateFailed
        ? copy.updateFailed
        : null

  useEffect(() => {
    const scope = { active: true, mutating: false }
    lifetime.current = scope
    return () => {
      scope.active = false
      generation.current += 1
    }
  }, [workspace])

  const load = useCallback(async () => {
    const scope = lifetime.current
    if (!scope?.active) return
    const request = ++generation.current
    try {
      const catalog = workspace.listAgentCatalog
        ? await workspace.listAgentCatalog()
        : (await workspace.listAgents()).flatMap((summary) =>
            summary.kind === "ready"
              ? [
                  {
                    summary,
                    visibility: summary.visibility ?? "visible",
                    selectable: summary.visibility !== "hidden",
                    editable: false,
                    avatarEditable: false,
                    muteEditable: false,
                  },
                ]
              : []
          )
      if (scope.active && request === generation.current) {
        setEntries(catalog.filter(({ summary }) => summary.role !== "creator"))
        setLoadFailed(false)
        if (!scope.mutating) setPending(null)
      }
    } catch {
      if (scope.active && request === generation.current) setLoadFailed(true)
    }
  }, [workspace])

  useEffect(() => {
    let active = true
    // A mutation owns its final read, so notification reads cannot race it.
    const refresh = () => {
      if (active && !lifetime.current?.mutating) void load()
    }
    refresh()
    let unsubscribe: (() => void) | undefined
    try {
      unsubscribe = workspace.subscribeAgentCatalog?.(refresh, () => {
        if (active) setLoadFailed(true)
      })
    } catch {
      void Promise.resolve().then(() => {
        if (active) setLoadFailed(true)
      })
    }
    return () => {
      active = false
      unsubscribe?.()
    }
  }, [load, workspace])

  const shownEntries = useMemo(
    () =>
      (entries ?? [])
        .filter((entry) => entry.visibility === "visible")
        .map(({ summary, avatarEditable }) => ({
          id: summary.id,
          avatar: summary.avatar,
          avatarEditable,
        })),
    [entries]
  )
  const icons = useMemo(() => resolveAgentIcons(shownEntries), [shownEntries])

  /** One write at a time, then the catalog this list and the rail read. */
  async function update(
    entry: AgentCatalogEntry,
    write: AgentUpdate,
    failure: "visibility" | "mute"
  ) {
    const agentId = entry.summary.id
    const scope = lifetime.current
    if (
      !workspace.updateAgent ||
      !scope?.active ||
      scope.mutating ||
      loadFailed
    )
      return
    scope.mutating = true
    generation.current += 1
    setPending(agentId)
    setUpdateFailed(null)
    try {
      await workspace.updateAgent(agentId, write)
      if (!scope.active) return
      await onVisibilityChanged()
    } catch {
      if (scope.active) setUpdateFailed(failure)
    } finally {
      // Reconcile even rejected mutations: providers may publish on failure.
      // Keep stale values locked if this read fails, until a successful retry.
      if (scope.active) await load()
      scope.mutating = false
      if (scope.active) setPending(null)
    }
  }

  return (
    <>
      <div className={className} aria-busy={entries === null && !loadFailed}>
        {loadFailed || updateFailed ? (
          <div
            role="alert"
            className="mb-4 flex flex-wrap items-center justify-between gap-3 text-sm text-destructive"
          >
            <div>
              {updateMessage ? <p>{updateMessage}</p> : null}
              {loadFailed ? <p>{copy.loadFailed}</p> : null}
            </div>
            {loadFailed ? (
              <Button
                variant="outline"
                disabled={pending !== null}
                onClick={() => void load()}
              >
                {copy.retry}
              </Button>
            ) : null}
          </div>
        ) : null}
        {entries === null && !loadFailed ? (
          <div role="status" className="space-y-4 pb-5">
            <span className="sr-only">{copy.loading}</span>
            {[0, 1, 2].map((key) => (
              <Skeleton
                key={key}
                className="h-16 w-full motion-reduce:animate-none"
              />
            ))}
          </div>
        ) : null}
        {entries?.length === 0 ? (
          <p className="pb-6 text-sm text-muted-foreground">
            {dictionary.empty.addAgentTitle}
          </p>
        ) : null}
        <ul className="divide-y divide-border">
          {entries?.map((entry) => (
            <li
              key={entry.summary.id}
              className="flex items-start gap-3 py-4 first:pt-0"
            >
              <WorkspaceAgentTile
                agent={{
                  ...entry.summary,
                  avatar: icons.get(entry.summary.id)?.token,
                }}
              />
              <div className="min-w-0 flex-1 sm:flex sm:items-center sm:gap-4">
                <div className="min-w-0 flex-1">
                  <bdi className="block text-sm font-medium wrap-anywhere">
                    {entry.summary.name}
                  </bdi>
                  {entry.summary.description ? (
                    <bdi className="mt-1 block text-sm leading-5 wrap-anywhere text-muted-foreground">
                      {entry.summary.description}
                    </bdi>
                  ) : null}
                </div>
                {(entry.editable || entry.muteEditable) &&
                workspace.updateAgent ? (
                  <div className="mt-2 grid sm:mt-0 sm:max-w-44">
                    {entry.editable ? (
                      <ManageSwitch
                        label={copy.showInWorkspace}
                        name={entry.summary.name}
                        checked={entry.visibility === "visible"}
                        disabled={pending !== null || loadFailed}
                        onCheckedChange={(checked) => {
                          const visibility = checked ? "visible" : "hidden"
                          // Hiding frees the Agent's icon; showing it again
                          // claims one no visible Agent shows. A runtime that
                          // cannot store avatars only moves visibility.
                          void update(
                            entry,
                            entry.avatarEditable
                              ? visibilityPatch(visibility, shownEntries)
                              : { visibility },
                            "visibility"
                          )
                        }}
                      />
                    ) : null}
                    {/* A hidden Agent keeps its mute for when it is shown. */}
                    {entry.muteEditable ? (
                      <ManageSwitch
                        label={copy.notifications}
                        name={entry.summary.name}
                        checked={entry.summary.muted !== true}
                        disabled={pending !== null || loadFailed}
                        onCheckedChange={(checked) =>
                          void update(entry, { muted: !checked }, "mute")
                        }
                      />
                    ) : null}
                  </div>
                ) : (
                  <p className="mt-2 text-xs text-muted-foreground sm:mt-0">
                    <span className="block">
                      {entry.visibility === "visible"
                        ? copy.shownInWorkspace
                        : copy.hiddenFromWorkspace}
                    </span>
                    <span className="mt-1 block">{copy.managedByProvider}</span>
                  </p>
                )}
              </div>
            </li>
          ))}
        </ul>
      </div>
      {footer?.(pending !== null)}
    </>
  )
}

/** One labelled switch in an Agent's row, named for the Agent it changes. */
function ManageSwitch({
  label,
  name,
  checked,
  disabled,
  onCheckedChange,
}: {
  label: string
  name: string
  checked: boolean
  disabled: boolean
  onCheckedChange: (checked: boolean) => void
}) {
  return (
    <div className="flex min-h-11 items-center justify-between gap-4 text-sm sm:gap-2">
      <span>{label}</span>
      <Switch.Root
        checked={checked}
        disabled={disabled}
        aria-label={`${label}: ${name}`}
        onCheckedChange={onCheckedChange}
        className="group inline-flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring data-disabled:cursor-wait data-disabled:opacity-60"
      >
        <span className="relative h-6 w-10 rounded-full bg-muted ring-1 ring-border transition-colors group-data-checked:bg-primary motion-reduce:transition-none">
          <Switch.Thumb className="absolute start-0.5 top-0.5 size-5 rounded-full bg-background shadow-sm transition-transform motion-reduce:transition-none data-checked:translate-x-4 rtl:data-checked:-translate-x-4" />
        </span>
      </Switch.Root>
    </div>
  )
}
