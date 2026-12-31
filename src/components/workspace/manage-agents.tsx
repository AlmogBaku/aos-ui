"use client"

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
} from "react"
import { Menu } from "@base-ui/react/menu"
import { Switch } from "@base-ui/react/switch"
import {
  DndContext,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type Announcements,
  type DragEndEvent,
} from "@dnd-kit/core"
import {
  restrictToFirstScrollableAncestor,
  restrictToVerticalAxis,
} from "@dnd-kit/modifiers"
import {
  SortableContext,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable"
import { CSS } from "@dnd-kit/utilities"
import {
  AlignLeft,
  Archive,
  ArchiveRestore,
  Bell,
  BellOff,
  ChevronRight,
  Ellipsis,
  Eye,
  EyeOff,
  GripVertical,
  Pencil,
  Plus,
  X,
} from "lucide-react"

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
import {
  MenuPopup,
  useMenuPopupMount,
  type MenuPopupEntry,
} from "@/components/ui/menu-popup"
import { Skeleton } from "@/components/ui/skeleton"
import { cn } from "@/lib/utils"
import { getLocaleDirection, type Locale } from "@/lib/i18n/config"
import type { Dictionary } from "@/lib/i18n/dictionary"
import type {
  AgentCatalogEntry,
  AgentUpdate,
  WorkspaceAdapter,
} from "@/runtime-adapters/contracts"
import {
  listOrder,
  moveInOrder,
  orderAgents,
  positionWrites,
} from "./agent-order"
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
    <Dialog
      open={open}
      onOpenChange={(next, details) => {
        // Escape during a drag cancels the drag, not the dialog: the list
        // marks that key handled, and it travels on to the drag's own listener.
        if (
          !next &&
          details.reason === "escape-key" &&
          details.event.defaultPrevented
        ) {
          details.cancel()
          details.allowPropagation()
          return
        }
        onOpenChange(next)
      }}
    >
      <DialogContent
        dir={getLocaleDirection(locale)}
        showCloseButton={false}
        className="flex max-h-[calc(100dvh-2rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-xl motion-reduce:data-open:animate-none motion-reduce:data-closed:animate-none"
        overlayClassName="motion-reduce:data-open:animate-none motion-reduce:data-closed:animate-none"
        finalFocus={() =>
          [
            ...document.querySelectorAll<HTMLElement>("[data-manage-agents]"),
          ].find((element) => element.checkVisibility?.() ?? true) ??
          document.querySelector<HTMLElement>("[data-open-navigator]")
        }
      >
        <DialogHeader className="gap-2 px-6 pe-16 pt-6 pb-4">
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
 * The Agents the runtime lists, in the workspace's order, each with whether
 * it shows in the workspace and whether it may notify, where the runtime lets
 * the operator change them, and a handle to reorder each Agent whose
 * position the runtime can store. Used by the Manage Agents dialog and by the app's
 * Settings. It reads the catalog when it mounts and whenever the runtime
 * reports a change, and makes one change at a time, each confirmed by a fresh
 * read. Hidden Agents follow visible ones as it opens; while it stays open a
 * row moves only when the operator moves it. Archived Agents leave the list
 * for a collapsed group at its end, where each can be unarchived.
 */
export function ManageAgentsList({
  workspace,
  dictionary,
  onVisibilityChanged,
  className,
  footer,
  phone = false,
}: {
  workspace: WorkspaceAdapter
  dictionary: Dictionary
  /** After a confirmed write, so whatever else lists Agents can read again. */
  onVisibilityChanged: () => Promise<void>
  className?: string
  /** Rendered after the list; `busy` while a write is in flight. */
  footer?: (busy: boolean) => ReactNode
  /** Draws the phone's list rows, each opening a menu of what can change. */
  phone?: boolean
}) {
  const [entries, setEntries] = useState<AgentCatalogEntry[] | null>(null)
  /** The ids in the order this list shows, fixed as it opens; see `listOrder`. */
  const [order, setOrder] = useState<string[] | null>(null)
  const [dragging, setDragging] = useState(false)
  const [loadFailed, setLoadFailed] = useState(false)
  /** Which write last failed, so its message names what was not saved. */
  const [updateFailed, setUpdateFailed] = useState<Failure | null>(null)
  const [pending, setPending] = useState<string | null>(null)
  const lifetime = useRef<{ active: boolean; mutating: boolean } | null>(null)
  const generation = useRef(0)
  const copy = dictionary.agentManagement
  const updateMessage = updateFailed
    ? {
        visibility: copy.updateFailed,
        mute: copy.muteFailed,
        order: copy.reorderFailed,
        name: copy.nameFailed,
        description: copy.descriptionFailed,
        archive: copy.archiveFailed,
        unarchive: copy.unarchiveFailed,
      }[updateFailed]
    : null
  /** The field open for editing, one at a time across the list. */
  const [editing, setEditing] = useState<{
    id: string
    field: TextField
  } | null>(null)
  /** Text being saved, shown in place until the catalog confirms or refuses it. */
  const [saving, setSaving] = useState<{
    id: string
    field: TextField
    value: string
  } | null>(null)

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
      const catalog: AgentCatalogEntry[] = workspace.listAgentCatalog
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
                    positionEditable: false,
                    displayNameEditable: false,
                    descriptionEditable: false,
                    archiveEditable: false,
                  },
                ]
              : []
          )
      if (scope.active && request === generation.current) {
        const listed = catalog.filter(
          ({ summary }) => summary.role !== "creator"
        )
        setEntries(listed)
        // Archived Agents keep no place in the order: they are listed apart.
        setOrder((previous) =>
          listOrder(
            listed.flatMap(({ summary, visibility, archived }) =>
              archived
                ? []
                : [
                    {
                      id: summary.id,
                      position: summary.position,
                      hidden: visibility !== "visible",
                    },
                  ]
            ),
            previous
          )
        )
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
        .filter((entry) => entry.visibility === "visible" && !entry.archived)
        .map(({ summary, avatarEditable }) => ({
          id: summary.id,
          avatar: summary.avatar,
          avatarEditable,
        })),
    [entries]
  )
  const icons = useMemo(() => resolveAgentIcons(shownEntries), [shownEntries])

  /**
   * One write at a time, then the catalog this list and the rail read.
   * `onSaved` runs once a confirmed write has been read back.
   */
  async function update(
    entry: AgentCatalogEntry,
    write: AgentUpdate,
    failure: Exclude<Failure, "order">,
    onSaved?: () => void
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
    let saved = false
    try {
      await workspace.updateAgent(agentId, write)
      saved = true
      if (!scope.active) return
      await onVisibilityChanged()
    } catch {
      if (scope.active) setUpdateFailed(failure)
    } finally {
      // Reconcile even rejected mutations: providers may publish on failure.
      // Keep stale values locked if this read fails, until a successful retry.
      if (scope.active) await load()
      scope.mutating = false
      if (scope.active) {
        setPending(null)
        setSaving(null)
        if (saved) onSaved?.()
      }
    }
  }

  /**
   * Archives or unarchives an Agent, a write sent alone. Nothing moves until
   * the runtime confirms it, so a refusal leaves the row where it was. The
   * row then changes group, so focus goes to the Archived group's toggle, or
   * to the row's own menu once that group is gone.
   */
  function setArchived(entry: AgentCatalogEntry, archived: boolean) {
    const name = entry.summary.name
    void update(entry, { archived }, archived ? "archive" : "unarchive", () => {
      setKeyboardAnnouncement(
        archived ? copy.archived(name) : copy.unarchived(name)
      )
      setFocusAfter({ id: entry.summary.id })
    })
  }
  /** Where focus goes once an archival has moved a row out from under it. */
  const [focusAfter, setFocusAfter] = useState<{ id: string } | null>(null)
  const archivedToggle = useRef<HTMLButtonElement>(null)
  const listRoot = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!focusAfter) return
    const target =
      archivedToggle.current ??
      listRoot.current?.querySelector<HTMLElement>(
        `[data-agent-actions="${globalThis.CSS.escape(focusAfter.id)}"]`
      )
    target?.focus()
  }, [focusAfter])
  const [archivedOpen, setArchivedOpen] = useState(false)

  function setVisible(entry: AgentCatalogEntry, visible: boolean) {
    const visibility = visible ? "visible" : "hidden"
    // Hiding frees the Agent's icon; showing it again claims one no visible
    // Agent shows. A runtime that cannot store avatars only moves visibility.
    void update(
      entry,
      entry.avatarEditable
        ? visibilityPatch(visibility, shownEntries)
        : { visibility },
      "visibility"
    )
  }

  /** Stores an edited name or description, showing it while it saves. */
  function saveText(entry: AgentCatalogEntry, field: TextField, value: string) {
    setEditing(null)
    const current =
      field === "name" ? entry.summary.name : (entry.summary.description ?? "")
    if (value === current) return
    setSaving({ id: entry.summary.id, field, value })
    void update(
      entry,
      field === "name" ? { displayName: value } : { description: value },
      field
    )
  }

  const byId = useMemo(
    () => new Map((entries ?? []).map((entry) => [entry.summary.id, entry])),
    [entries]
  )
  const archivedRows = useMemo(
    () =>
      orderAgents(
        (entries ?? [])
          .filter((entry) => entry.archived)
          .map((entry) => ({ entry, position: entry.summary.position }))
      ).map(({ entry }) => entry),
    [entries]
  )
  const rows = useMemo(
    () =>
      (order ?? []).flatMap((id) => {
        const entry = byId.get(id)
        return entry ? [entry] : []
      }),
    [byId, order]
  )
  const ids = useMemo(() => rows.map(({ summary }) => summary.id), [rows])
  /** Where the hidden Agents listed after every shown one begin, if they do. */
  const hiddenFrom = useMemo(() => {
    let start = rows.length
    while (start > 0 && rows[start - 1]?.visibility !== "visible") start -= 1
    return start > 0 && start < rows.length ? start : -1
  }, [rows])

  /**
   * Moves a row, then stores the new order as each moved Agent's position,
   * one write at a time. A refused write puts the rows back where they were.
   */
  async function commitOrder(
    previous: readonly string[],
    next: readonly string[]
  ) {
    const scope = lifetime.current
    if (!workspace.updateAgent || !scope?.active || scope.mutating) return
    // An Agent whose position the runtime cannot store keeps the one it has.
    const writes = positionWrites(
      next,
      (id) => byId.get(id)?.summary.position
    ).filter(({ agentId }) => byId.get(agentId)?.positionEditable)
    setOrder([...next])
    if (writes.length === 0) return
    scope.mutating = true
    generation.current += 1
    setPending(writes[0]?.agentId ?? null)
    setUpdateFailed(null)
    let wrote = false
    try {
      for (const { agentId, position } of writes) {
        await workspace.updateAgent(agentId, { position })
        wrote = true
        if (!scope.active) return
      }
      await onVisibilityChanged()
    } catch {
      if (scope.active) {
        setOrder([...previous])
        setUpdateFailed("order")
        // Earlier writes landed: whatever else lists Agents reads them.
        if (wrote) void onVisibilityChanged().catch(() => undefined)
      }
    } finally {
      if (scope.active) await load()
      scope.mutating = false
      if (scope.active) setPending(null)
    }
  }

  const writable = Boolean(workspace.updateAgent)
  const reorderable =
    writable && rows.filter((entry) => entry.positionEditable).length > 1
  const sensors = useSensors(
    // A few pixels of travel first, so a tap on the handle is not a drag.
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } })
  )
  const nameAt = (id: unknown) => byId.get(String(id))?.summary.name ?? ""
  const placeOf = (id: unknown) => ids.indexOf(String(id)) + 1
  // The drag starts over its own row: only a change of row is a move.
  const announcedOver = useRef<unknown>(null)
  const announcements: Announcements = {
    onDragStart: ({ active }) => {
      announcedOver.current = active.id
      return copy.reorderPickedUp(
        nameAt(active.id),
        placeOf(active.id),
        ids.length
      )
    },
    onDragOver: ({ active, over }) => {
      if (!over || over.id === announcedOver.current) return undefined
      announcedOver.current = over.id
      return copy.reorderMoved(nameAt(active.id), placeOf(over.id), ids.length)
    },
    onDragEnd: ({ active, over }) =>
      copy.reorderDropped(
        nameAt(active.id),
        placeOf(over?.id ?? active.id),
        ids.length
      ),
    onDragCancel: ({ active }) => copy.reorderCancelled(nameAt(active.id)),
  }
  const drop = ({ active, over }: DragEndEvent) => {
    setDragging(false)
    if (!over) return
    const from = ids.indexOf(String(active.id))
    const to = ids.indexOf(String(over.id))
    if (from < 0 || to < 0 || from === to || loadFailed) return
    void commitOrder(ids, moveInOrder(ids, from, to))
  }

  /**
   * The keyboard's move, which the list runs itself: a dialog keeps arrow
   * keys from reaching a document listener such as the drag library's. Space
   * or Enter picks the row up and drops it, the arrows move it, and Escape
   * puts it back. It is stored only when it is dropped somewhere new.
   */
  const [lifted, setLifted] = useState<{
    id: string
    from: readonly string[]
  } | null>(null)
  const [keyboardAnnouncement, setKeyboardAnnouncement] = useState("")
  const handleKey = (id: string, event: KeyboardEvent<HTMLButtonElement>) => {
    const plain =
      !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey
    const name = nameAt(id)
    if (plain && (event.key === " " || event.key === "Enter")) {
      event.preventDefault()
      if (lifted?.id === id) {
        setLifted(null)
        setKeyboardAnnouncement(
          copy.reorderDropped(name, placeOf(id), ids.length)
        )
        if (ids.join() !== lifted.from.join())
          void commitOrder(lifted.from, ids)
      } else if (!lifted && pending === null && !loadFailed) {
        setLifted({ id, from: ids })
        setKeyboardAnnouncement(
          copy.reorderPickedUp(name, placeOf(id), ids.length)
        )
      }
    } else if (
      lifted?.id === id &&
      plain &&
      (event.key === "ArrowUp" || event.key === "ArrowDown")
    ) {
      event.preventDefault()
      event.stopPropagation()
      const from = ids.indexOf(id)
      const to = from + (event.key === "ArrowUp" ? -1 : 1)
      if (to < 0 || to >= ids.length) return
      setOrder(moveInOrder(ids, from, to))
      setKeyboardAnnouncement(copy.reorderMoved(name, to + 1, ids.length))
    } else if (lifted?.id === id && event.key === "Escape") {
      // Kept from the dialog and the settings window, which close on Escape.
      event.preventDefault()
      event.stopPropagation()
      setLifted(null)
      setOrder([...lifted.from])
      setKeyboardAnnouncement(copy.reorderCancelled(name))
    }
  }
  /** Leaving a lifted row puts it back, as Escape does. */
  const handleBlur = (id: string) => {
    if (lifted?.id !== id) return
    setLifted(null)
    setOrder([...lifted.from])
    setKeyboardAnnouncement(copy.reorderCancelled(nameAt(id)))
  }

  // Escape ends a drag before anything around the list hears it: marking it
  // handled keeps the dialog, or the settings window, open.
  useEffect(() => {
    if (!dragging) return
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") event.preventDefault()
    }
    window.addEventListener("keydown", onKeyDown, true)
    return () => window.removeEventListener("keydown", onKeyDown, true)
  }, [dragging])
  const visibilityColumn =
    writable && (entries ?? []).some((entry) => entry.editable)
  const muteColumn =
    writable && (entries ?? []).some((entry) => entry.muteEditable)
  const actionsColumn = writable && rows.some((entry) => entry.archiveEditable)

  return (
    <>
      <div
        ref={listRoot}
        className={cn("@container bg-inherit", className)}
        aria-busy={entries === null && !loadFailed}
      >
        {loadFailed || updateFailed ? (
          <div
            role="alert"
            className="mb-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive"
          >
            <div className="min-w-0 flex-1">
              {updateMessage ? <p>{updateMessage}</p> : null}
              {loadFailed ? <p>{copy.loadFailed}</p> : null}
            </div>
            {loadFailed ? (
              <Button
                variant="outline"
                size="sm"
                disabled={pending !== null}
                onClick={() => void load()}
              >
                {copy.retry}
              </Button>
            ) : null}
          </div>
        ) : null}
        {entries === null && !loadFailed ? (
          <div role="status" className="divide-y divide-border pb-2">
            <span className="sr-only">{copy.loading}</span>
            {[0, 1, 2].map((key) => (
              <div
                key={key}
                className={cn(
                  "flex items-center gap-3",
                  phone ? "py-2.5" : "py-2"
                )}
              >
                <Skeleton
                  className={cn(
                    "shrink-0 motion-reduce:animate-none",
                    phone ? "size-10 rounded-full" : "size-8 rounded-lg"
                  )}
                />
                <div className="flex-1 space-y-2">
                  <Skeleton className="h-3.5 w-28 motion-reduce:animate-none" />
                  <Skeleton className="h-3 w-44 max-w-full motion-reduce:animate-none" />
                </div>
              </div>
            ))}
          </div>
        ) : null}
        {entries?.length === 0 ? (
          <p className="py-8 text-center text-sm text-muted-foreground">
            {dictionary.empty.addAgentTitle}
          </p>
        ) : null}
        {/* The switches carry these names themselves; the header only lets a
            wide list show each label once instead of on every row. */}
        {!phone && entries?.length && (visibilityColumn || muteColumn) ? (
          <div
            aria-hidden="true"
            className="sticky top-0 z-10 hidden items-end gap-3 border-b border-border bg-inherit pt-1 pb-2 text-xs leading-4 font-medium text-muted-foreground @xs:flex"
          >
            <span className="flex-1" />
            {visibilityColumn ? (
              <span className="w-14 text-center">{copy.visibleColumn}</span>
            ) : null}
            {muteColumn ? (
              <span className="w-14 text-center">
                {copy.notificationsColumn}
              </span>
            ) : null}
            {actionsColumn ? (
              <span className="w-9 [@media(pointer:coarse)]:w-11" />
            ) : null}
          </div>
        ) : null}
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          modifiers={alongList}
          accessibility={{
            announcements,
            screenReaderInstructions: { draggable: copy.reorderInstructions },
          }}
          onDragStart={() => setDragging(true)}
          onDragCancel={() => setDragging(false)}
          onDragEnd={drop}
        >
          <SortableContext items={ids} strategy={verticalListSortingStrategy}>
            <ul
              className={cn("bg-inherit", !phone && "divide-y divide-border")}
            >
              {rows.map((entry, index) => {
                const hidden = entry.visibility !== "visible"
                const controls =
                  writable && (entry.editable || entry.muteEditable)
                const id = entry.summary.id
                const locked = pending !== null || loadFailed
                const shownText = (field: TextField) =>
                  saving?.id === id && saving.field === field
                    ? saving.value
                    : field === "name"
                      ? entry.summary.name
                      : (entry.summary.description ?? "")
                const name = shownText("name")
                const description = shownText("description")
                const textProps = (field: TextField) => ({
                  editing: editing?.id === id && editing.field === field,
                  saving: saving?.id === id && saving.field === field,
                  disabled: locked,
                  onEdit: () => setEditing({ id, field }),
                  onCancel: () => setEditing(null),
                  onSave: (value: string) => saveText(entry, field, value),
                })
                return (
                  <SortableAgentRow
                    key={id}
                    id={id}
                    groupLabel={
                      index === hiddenFrom ? copy.hiddenGroup : undefined
                    }
                    handleLabel={
                      reorderable && entry.positionEditable
                        ? copy.reorderHandle(entry.summary.name)
                        : undefined
                    }
                    roleDescription={copy.reorderRole}
                    disabled={locked}
                    lifted={lifted?.id === entry.summary.id}
                    onHandleKeyDown={(event) =>
                      handleKey(entry.summary.id, event)
                    }
                    onHandleBlur={() => handleBlur(entry.summary.id)}
                    phone={phone}
                  >
                    {phone ? (
                      <PhoneAgentRow
                        entry={entry}
                        icon={icons.get(id)?.token}
                        name={name}
                        description={description}
                        dictionary={dictionary}
                        writable={writable}
                        onEdit={(field) => setEditing({ id, field })}
                        onMute={(muted) =>
                          void update(entry, { muted }, "mute")
                        }
                        onShow={(shown) => setVisible(entry, shown)}
                        onArchive={() => setArchived(entry, true)}
                        disabled={locked}
                        saving={saving?.id === id}
                        editor={
                          editing?.id === id ? (
                            <InlineText
                              key={editing.field}
                              {...textProps(editing.field)}
                              value={
                                editing.field === "name" ? name : description
                              }
                              multiline={editing.field === "description"}
                              maxLength={
                                editing.field === "name"
                                  ? NAME_LIMIT
                                  : DESCRIPTION_LIMIT
                              }
                              editLabel=""
                              fieldLabel={
                                editing.field === "name"
                                  ? copy.nameField(entry.summary.name)
                                  : copy.descriptionField(entry.summary.name)
                              }
                              required={
                                editing.field === "name"
                                  ? copy.nameRequired
                                  : undefined
                              }
                              charactersLeft={copy.charactersLeft}
                              className="mx-0 px-2 py-1.5 text-base leading-6"
                            />
                          ) : null
                        }
                      />
                    ) : (
                      <>
                        <WorkspaceAgentTile
                          size={32}
                          agent={{
                            ...entry.summary,
                            avatar: icons.get(entry.summary.id)?.token,
                          }}
                        />
                        <div className="flex min-w-0 flex-1 flex-col gap-1 @xs:flex-row @xs:items-center @xs:gap-3">
                          <div className="flex min-h-8 min-w-0 flex-1 flex-col items-start justify-center gap-0.5">
                            {writable && entry.displayNameEditable ? (
                              <InlineText
                                {...textProps("name")}
                                value={name}
                                maxLength={NAME_LIMIT}
                                editLabel={copy.editName(entry.summary.name)}
                                fieldLabel={copy.nameField(entry.summary.name)}
                                required={copy.nameRequired}
                                charactersLeft={copy.charactersLeft}
                                className={cn(
                                  "font-medium",
                                  hidden && "text-muted-foreground"
                                )}
                              />
                            ) : (
                              <p
                                className={cn(
                                  "max-w-full truncate text-sm leading-5 font-medium",
                                  hidden && "text-muted-foreground"
                                )}
                              >
                                <bdi>{name}</bdi>
                              </p>
                            )}
                            {writable && entry.descriptionEditable ? (
                              <InlineText
                                {...textProps("description")}
                                value={description}
                                multiline
                                maxLength={DESCRIPTION_LIMIT}
                                placeholder={copy.addDescription}
                                editLabel={copy.editDescription(
                                  entry.summary.name
                                )}
                                fieldLabel={copy.descriptionField(
                                  entry.summary.name
                                )}
                                charactersLeft={copy.charactersLeft}
                                className="text-muted-foreground"
                              />
                            ) : description ? (
                              <p className="line-clamp-1 text-sm leading-5 wrap-anywhere text-muted-foreground @md:line-clamp-2">
                                <bdi>{description}</bdi>
                              </p>
                            ) : null}
                          </div>
                          {controls ? (
                            <div className="flex flex-col @xs:flex-row @xs:gap-3">
                              {entry.editable ? (
                                <ManageSwitch
                                  label={copy.showInWorkspace}
                                  name={entry.summary.name}
                                  checked={!hidden}
                                  disabled={pending !== null || loadFailed}
                                  onCheckedChange={(checked) =>
                                    setVisible(entry, checked)
                                  }
                                />
                              ) : visibilityColumn ? (
                                <span className="hidden w-14 @xs:block" />
                              ) : null}
                              {/* A hidden Agent keeps its mute for when it is shown. */}
                              {entry.muteEditable ? (
                                <ManageSwitch
                                  label={copy.notifications}
                                  name={entry.summary.name}
                                  checked={entry.summary.muted !== true}
                                  disabled={pending !== null || loadFailed}
                                  onCheckedChange={(checked) =>
                                    void update(
                                      entry,
                                      { muted: !checked },
                                      "mute"
                                    )
                                  }
                                />
                              ) : muteColumn ? (
                                <span className="hidden w-14 @xs:block" />
                              ) : null}
                            </div>
                          ) : (
                            <p className="text-xs leading-4 text-muted-foreground @xs:text-end">
                              <span className="block">
                                {hidden
                                  ? copy.hiddenFromWorkspace
                                  : copy.shownInWorkspace}
                              </span>
                              <span className="mt-0.5 block">
                                {copy.managedByProvider}
                              </span>
                            </p>
                          )}
                        </div>
                        {writable && entry.archiveEditable ? (
                          <AgentActionsMenu
                            agentId={id}
                            label={copy.agentActions(entry.summary.name)}
                            archiveLabel={copy.archive}
                            archiveName={copy.archiveAgent(entry.summary.name)}
                            disabled={locked}
                            onArchive={() => setArchived(entry, true)}
                          />
                        ) : actionsColumn ? (
                          <span className="hidden w-9 shrink-0 @xs:block [@media(pointer:coarse)]:w-11" />
                        ) : null}
                      </>
                    )}
                  </SortableAgentRow>
                )
              })}
            </ul>
          </SortableContext>
        </DndContext>
        {archivedRows.length > 0 ? (
          <ArchivedAgents
            toggleRef={archivedToggle}
            label={copy.archivedGroup(archivedRows.length)}
            open={archivedOpen}
            onOpenChange={setArchivedOpen}
            phone={phone}
          >
            {archivedRows.map((entry) => (
              <li
                key={entry.summary.id}
                className="flex items-start gap-3 py-2 @xs:items-center"
              >
                <WorkspaceAgentTile
                  size={phone ? 40 : 32}
                  className={cn(
                    "shrink-0 text-muted-foreground",
                    phone && "overflow-hidden rounded-full! [&>rect]:[rx:50%]"
                  )}
                  agent={{ ...entry.summary, avatar: undefined }}
                />
                {/* Narrow, the button goes under the text, as the switches do. */}
                <div className="flex min-w-0 flex-1 flex-col items-start gap-2 @xs:flex-row @xs:items-center @xs:gap-3">
                  <div className="flex min-h-8 w-full min-w-0 flex-1 flex-col justify-center gap-0.5">
                    <p
                      className={cn(
                        "wrap-anywhere text-muted-foreground",
                        phone
                          ? "text-base leading-5 font-semibold"
                          : "text-sm leading-5 font-medium"
                      )}
                    >
                      <bdi>{entry.summary.name}</bdi>
                    </p>
                    {entry.summary.description ? (
                      <p className="text-sm leading-5 wrap-anywhere text-muted-foreground">
                        <bdi>{entry.summary.description}</bdi>
                      </p>
                    ) : null}
                  </div>
                  {writable && entry.archiveEditable ? (
                    <Button
                      variant="outline"
                      className="min-h-9 shrink-0 [@media(pointer:coarse)]:min-h-11"
                      aria-label={copy.unarchiveAgent(entry.summary.name)}
                      data-agent-actions={entry.summary.id}
                      disabled={pending !== null || loadFailed}
                      aria-busy={pending === entry.summary.id || undefined}
                      onClick={() => setArchived(entry, false)}
                    >
                      <ArchiveRestore data-icon="inline-start" />
                      {copy.unarchive}
                    </Button>
                  ) : null}
                </div>
              </li>
            ))}
          </ArchivedAgents>
        ) : null}
        {phone && writable && rows.length > 0 ? (
          <p className="px-4 pt-5 pb-2 text-center text-[0.8125rem] text-muted-foreground">
            {reorderable ? copy.phoneHintReorder : copy.phoneHint}
          </p>
        ) : null}
        <span className="sr-only" role="status" aria-live="assertive">
          {keyboardAnnouncement}
        </span>
      </div>
      {footer?.(pending !== null)}
    </>
  )
}

type Failure =
  | "visibility"
  | "mute"
  | "order"
  | "name"
  | "description"
  | "archive"
  | "unarchive"
type TextField = "name" | "description"

/** The longest name and description a runtime stores. */
const NAME_LIMIT = 256
const DESCRIPTION_LIMIT = 4096

// Rows only travel up and down, and never past the list: a row beyond its end
// would make the list longer, which then scrolls after the row without end.
const alongList = [restrictToVerticalAxis, restrictToFirstScrollableAncestor]

/**
 * One Agent's row, with a drag handle where the list can be reordered: a
 * pointer drags it, and a keyboard picks it up with Space or Enter, moves it
 * with the arrow keys, and drops it with Space or Enter again.
 */
function SortableAgentRow({
  id,
  groupLabel,
  handleLabel,
  roleDescription,
  disabled,
  lifted,
  onHandleKeyDown,
  onHandleBlur,
  phone,
  children,
}: {
  id: string
  /** Heads the row when it starts the hidden Agents listed last. */
  groupLabel?: string
  /** Absent where the list cannot be reordered, which leaves no handle. */
  handleLabel: string | undefined
  roleDescription: string
  disabled: boolean
  /** Picked up by the keyboard, and moved by the arrow keys. */
  lifted: boolean
  onHandleKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void
  onHandleBlur: () => void
  phone: boolean
  children: ReactNode
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id,
    disabled: handleLabel === undefined || (disabled && !lifted),
    attributes: { roleDescription },
  })
  // React moves a keyed row's node as it changes place, which drops focus:
  // the handle of a lifted row takes it back once the row lands.
  const handle = useRef<HTMLButtonElement | null>(null)
  const moving = useRef(false)
  useLayoutEffect(() => {
    if (!lifted || !handle.current) return
    if (document.activeElement !== handle.current) handle.current.focus()
    moving.current = false
  })
  const raised = isDragging || lifted
  return (
    <li
      data-heads-group={groupLabel === undefined ? undefined : ""}
      className="bg-inherit"
    >
      {groupLabel !== undefined ? (
        <p
          className={cn(
            "text-muted-foreground",
            phone
              ? "pt-4 pb-0 text-[0.8125rem] leading-5 font-semibold"
              : "pt-5 pb-1 text-xs leading-4 font-medium"
          )}
        >
          {groupLabel}
        </p>
      ) : null}
      {/* What moves is the Agent alone; the heading above it stays. */}
      <div
        ref={setNodeRef}
        style={{ transform: CSS.Translate.toString(transform), transition }}
        className={cn(
          "bg-inherit motion-reduce:transition-none!",
          phone
            ? // The line starts under the text, as in the phone's other lists.
              "relative flex items-center after:absolute after:start-12.5 after:-end-4 after:bottom-0 after:border-b-[0.5px] after:border-border in-[li:has(+[data-heads-group])]:after:hidden in-[li:last-child]:after:hidden"
            : "flex items-start gap-3 py-2 @xs:items-center",
          raised &&
            "relative z-20 -mx-2 rounded-lg bg-background px-2 shadow-lg ring-2 shadow-foreground/10 ring-primary/60"
        )}
      >
        {handleLabel !== undefined ? (
          <button
            ref={(node) => {
              handle.current = node
              setActivatorNodeRef(node)
            }}
            type="button"
            aria-label={handleLabel}
            {...attributes}
            {...listeners}
            aria-pressed={lifted || isDragging}
            onKeyDown={(event) => {
              if (event.key === "ArrowUp" || event.key === "ArrowDown")
                moving.current = lifted
              onHandleKeyDown(event)
            }}
            onKeyUp={() => {
              moving.current = false
            }}
            onBlur={() => {
              if (!moving.current) onHandleBlur()
            }}
            title={handleLabel}
            className={cn(
              "-ms-1 -me-2 flex min-h-8 w-8 shrink-0 cursor-grab touch-none items-center justify-center self-start rounded-md text-muted-foreground transition-colors outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-disabled:cursor-wait aria-disabled:opacity-60 motion-reduce:transition-none @xs:self-center [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:w-10",
              // Last on the phone, after everything the row says.
              phone && "order-last ms-0 -me-2.5 self-center opacity-60",
              raised && "cursor-grabbing bg-muted text-foreground"
            )}
          >
            <GripVertical aria-hidden="true" className="size-4.5" />
          </button>
        ) : null}
        {children}
      </div>
    </li>
  )
}

type PhoneAgentHandlers = {
  onEdit: (field: TextField) => void
  onMute: (muted: boolean) => void
  onShow: (shown: boolean) => void
  onArchive: () => void
}

/** What the phone's row menu offers for an Agent the runtime lets change. */
function phoneActions(
  entry: AgentCatalogEntry,
  dictionary: Dictionary,
  { onEdit, onMute, onShow, onArchive }: PhoneAgentHandlers
): MenuPopupEntry[] {
  const copy = dictionary.agentManagement
  const { muted } = entry.summary
  const hidden = entry.visibility !== "visible"
  const items: (MenuPopupEntry | false)[] = [
    entry.displayNameEditable && {
      id: "rename",
      label: dictionary.actions.rename,
      icon: <Pencil aria-hidden="true" />,
      onSelect: () => onEdit("name"),
    },
    entry.descriptionEditable && {
      id: "describe",
      label: copy.describe,
      icon: <AlignLeft aria-hidden="true" />,
      onSelect: () => onEdit("description"),
    },
    entry.muteEditable && {
      id: "mute",
      label: muted
        ? dictionary.actions.unmuteNotifications
        : dictionary.actions.muteNotifications,
      icon: muted ? (
        <Bell aria-hidden="true" />
      ) : (
        <BellOff aria-hidden="true" />
      ),
      onSelect: () => onMute(!muted),
    },
    entry.editable && {
      id: "visibility",
      label: hidden
        ? dictionary.actions.showAgent
        : dictionary.actions.hideAgent,
      icon: hidden ? <Eye aria-hidden="true" /> : <EyeOff aria-hidden="true" />,
      onSelect: () => onShow(hidden),
    },
    entry.archiveEditable && {
      id: "archive-agent",
      label: copy.archive,
      icon: <Archive aria-hidden="true" />,
      onSelect: onArchive,
    },
  ]
  return items.filter((item) => item !== false)
}

/**
 * The phone's row: the Agent at the size of its other lists, with everything
 * that can change behind one touch. Editing its name or description puts the
 * field in the text's place.
 */
function PhoneAgentRow({
  entry,
  icon,
  name,
  description,
  dictionary,
  writable,
  disabled,
  saving,
  editor,
  ...handlers
}: PhoneAgentHandlers & {
  entry: AgentCatalogEntry
  icon: string | undefined
  name: string
  description: string
  dictionary: Dictionary
  writable: boolean
  disabled: boolean
  saving: boolean
  editor: ReactNode
}) {
  const trigger = useRef<HTMLButtonElement>(null)
  const [dir, setDir] = useState<"ltr" | "rtl">("ltr")
  const popup = useMenuPopupMount(() =>
    setDir(
      trigger.current?.closest("[dir]")?.getAttribute("dir") === "rtl"
        ? "rtl"
        : "ltr"
    )
  )
  const hidden = entry.visibility !== "visible"
  const actions = writable ? phoneActions(entry, dictionary, handlers) : []
  const face = (
    <WorkspaceAgentTile
      size={40}
      className="shrink-0 overflow-hidden rounded-full! text-muted-foreground [&>rect]:[rx:50%]"
      agent={{ ...entry.summary, avatar: icon }}
    />
  )
  const text = (
    <span className="flex min-w-0 flex-1 flex-col">
      <span className="flex items-center gap-1.5">
        <bdi
          className={cn(
            "truncate text-base leading-5",
            hidden && "text-muted-foreground"
          )}
        >
          {name}
        </bdi>
        {entry.summary.muted ? (
          <BellOff
            role="img"
            aria-label={dictionary.status.muted}
            className="size-3.5 shrink-0 text-muted-foreground"
          />
        ) : null}
      </span>
      {description || !actions.length ? (
        <span className="truncate text-sm leading-4.5 text-muted-foreground">
          <bdi>
            {description || dictionary.agentManagement.managedByProvider}
          </bdi>
        </span>
      ) : null}
    </span>
  )
  const row = "flex min-w-0 flex-1 items-center gap-2.5 py-2.5 text-start"
  if (editor)
    return (
      <div className={row}>
        {face}
        {editor}
      </div>
    )
  if (!actions.length)
    return (
      <div className={row}>
        {face}
        {text}
      </div>
    )
  return (
    <Menu.Root {...popup.rootProps}>
      <Menu.Trigger
        ref={trigger}
        type="button"
        disabled={disabled}
        aria-busy={saving || undefined}
        data-agent-actions={entry.summary.id}
        className={cn(
          row,
          "rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring active:bg-muted data-popup-open:bg-muted",
          saving && "opacity-60"
        )}
      >
        {face}
        {text}
      </Menu.Trigger>
      {popup.mounted ? (
        <MenuPopup
          dir={dir}
          entries={{ items: actions }}
          // The field a choice opens takes the focus itself.
          finalFocus={() => trigger.current ?? false}
        />
      ) : null}
    </Menu.Root>
  )
}

/**
 * A row's further actions, behind the overflow button the Session rows use,
 * so they stay out of the switches' way. It offers Archive, which the
 * runtime can undo, so it asks for no confirmation.
 */
function AgentActionsMenu({
  agentId,
  label,
  archiveLabel,
  archiveName,
  disabled,
  onArchive,
}: {
  agentId: string
  label: string
  archiveLabel: string
  archiveName: string
  disabled: boolean
  onArchive: () => void
}) {
  const trigger = useRef<HTMLButtonElement>(null)
  // The list takes its direction from the dialog or window around it.
  const [dir, setDir] = useState<"ltr" | "rtl">("ltr")
  const popup = useMenuPopupMount(() =>
    setDir(
      trigger.current?.closest("[dir]")?.getAttribute("dir") === "rtl"
        ? "rtl"
        : "ltr"
    )
  )
  return (
    <Menu.Root {...popup.rootProps}>
      <Menu.Trigger
        ref={trigger}
        disabled={disabled}
        aria-label={label}
        title={label}
        data-agent-actions={agentId}
        render={
          <Button
            variant="ghost"
            size="icon"
            className="-me-1.5 size-9 shrink-0 self-start text-muted-foreground hover:text-foreground @xs:self-center [@media(pointer:coarse)]:-me-2 [@media(pointer:coarse)]:h-11"
          />
        }
      >
        <Ellipsis aria-hidden="true" />
      </Menu.Trigger>
      {popup.mounted ? (
        <MenuPopup
          dir={dir}
          entries={{
            items: [
              {
                id: "archive-agent",
                label: archiveLabel,
                accessibleName: archiveName,
                icon: <Archive aria-hidden="true" />,
                onSelect: onArchive,
              },
            ],
          }}
        />
      ) : null}
    </Menu.Root>
  )
}

/**
 * The archived Agents, listed after every other one behind a toggle that
 * starts closed: they are out of the way until someone looks for them.
 */
function ArchivedAgents({
  toggleRef,
  label,
  open,
  onOpenChange,
  phone,
  children,
}: {
  toggleRef: Ref<HTMLButtonElement>
  label: string
  open: boolean
  onOpenChange: (open: boolean) => void
  phone: boolean
  children: ReactNode
}) {
  const listId = useId()
  const list = useRef<HTMLUListElement>(null)
  // Opening reveals rows below the fold in a scrolling list: bring them in.
  useEffect(() => {
    if (open) list.current?.scrollIntoView?.({ block: "nearest" })
  }, [open])
  return (
    <div className={cn("py-2", phone ? "pt-1" : "border-t border-border")}>
      <button
        ref={toggleRef}
        type="button"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => onOpenChange(!open)}
        className={cn(
          "-mx-1.5 flex min-h-9 items-center gap-1.5 rounded-md px-1.5 text-xs leading-4 font-medium text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none [@media(pointer:coarse)]:min-h-11",
          phone && "text-[0.8125rem] font-semibold"
        )}
      >
        <ChevronRight
          aria-hidden="true"
          className={cn(
            "size-3.5 transition-transform motion-reduce:transition-none rtl:-scale-x-100",
            open && "rotate-90 rtl:-rotate-90"
          )}
        />
        {label}
      </button>
      <ul
        ref={list}
        id={listId}
        hidden={!open}
        className="divide-y divide-border"
      >
        {children}
      </ul>
    </div>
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
    <div className="flex min-h-9 items-center justify-between gap-4 text-sm @xs:w-14 @xs:justify-center [@media(pointer:coarse)]:min-h-11">
      <span className="@xs:hidden">{label}</span>
      <Switch.Root
        checked={checked}
        disabled={disabled}
        aria-label={`${label}: ${name}`}
        onCheckedChange={onCheckedChange}
        className="group inline-flex h-9 w-14 shrink-0 cursor-pointer items-center justify-center rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring data-disabled:cursor-wait data-disabled:opacity-60 [@media(pointer:coarse)]:h-11"
      >
        <span className="app-switch-track">
          <Switch.Thumb className="app-switch-thumb" />
        </span>
      </Switch.Root>
    </div>
  )
}

/**
 * An Agent's name or description, which a click, a tap, or Enter turns into
 * a field in the same place. Enter or leaving the field saves the trimmed
 * text; Escape puts it back, and is kept from the dialog and the settings
 * window, which close on Escape. A name cannot be blank: the field says so
 * and sends nothing.
 */
function InlineText({
  value,
  editing,
  saving,
  disabled,
  multiline = false,
  maxLength,
  placeholder,
  editLabel,
  fieldLabel,
  required,
  charactersLeft,
  className,
  onEdit,
  onCancel,
  onSave,
}: {
  value: string
  editing: boolean
  saving: boolean
  disabled: boolean
  multiline?: boolean
  maxLength: number
  /** Shown in place of an empty value, which invites adding one. */
  placeholder?: string
  editLabel: string
  fieldLabel: string
  /** Where set, a blank value is refused with this message. */
  required?: string
  charactersLeft: (count: number) => string
  className?: string
  onEdit: () => void
  onCancel: () => void
  onSave: (value: string) => void
}) {
  const [draft, setDraft] = useState(value)
  const [refused, setRefused] = useState(false)
  const field = useRef<HTMLInputElement & HTMLTextAreaElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  /** Set once the edit ends, so the blur that follows saves nothing again. */
  const settled = useRef(false)
  const wasEditing = useRef(false)
  const messageId = `${useId()}-message`

  useLayoutEffect(() => {
    if (editing && !wasEditing.current) {
      settled.current = false
      setDraft(value)
      setRefused(false)
      const node = field.current
      if (node) {
        node.focus()
        // A name is usually replaced whole; a description is added to.
        if (multiline)
          node.setSelectionRange(node.value.length, node.value.length)
        else node.select()
      }
    } else if (!editing && wasEditing.current) {
      // The field gives focus back to what opened it, so keyboard flow holds.
      if (field.current === null && document.activeElement === document.body)
        trigger.current?.focus()
    }
    wasEditing.current = editing
  }, [editing, multiline, value])

  // A description wraps onto as many lines as it needs while it is edited.
  useLayoutEffect(() => {
    const node = field.current
    if (!editing || !multiline || !node) return
    node.style.height = "auto"
    node.style.height = `${node.scrollHeight}px`
  }, [draft, editing, multiline])

  const finish = (save: boolean) => {
    if (settled.current) return
    const next = draft.trim()
    if (save && required !== undefined && next === "") {
      setRefused(true)
      return
    }
    settled.current = true
    if (save) onSave(next)
    else onCancel()
  }

  const left = Math.max(0, maxLength - draft.length)
  // The count appears only near the limit, where it helps.
  const nearLimit = left <= Math.max(8, Math.round(maxLength * 0.15))
  const message = refused ? required : nearLimit ? charactersLeft(left) : null
  // A touch screen gets a taller target, the same in both states, so the row
  // does not move as the field opens.
  const text =
    "-mx-1.5 w-full rounded-md px-1.5 text-sm leading-5 wrap-anywhere [@media(pointer:coarse)]:py-1"

  if (editing) {
    const shared = {
      ref: field,
      value: draft,
      maxLength,
      // A blank name shows the one it had, which leaving the field restores.
      placeholder: required !== undefined ? value : undefined,
      "aria-label": fieldLabel,
      "aria-invalid": refused || undefined,
      "aria-describedby": message ? messageId : undefined,
      className: cn(
        text,
        "block bg-background ring-1 ring-ring outline-none focus-visible:ring-2 aria-invalid:ring-destructive",
        multiline && "resize-none overflow-hidden",
        className,
        // Text being written reads at full strength, whatever the row shows.
        "text-foreground"
      ),
      onChange: (
        event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>
      ) => {
        setDraft(event.target.value)
        if (refused) setRefused(false)
      },
      onKeyDown: (
        event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>
      ) => {
        if (event.nativeEvent.isComposing) return
        if (event.key === "Enter" && !event.shiftKey) {
          event.preventDefault()
          finish(true)
        } else if (event.key === "Escape") {
          // Kept from the dialog and the settings window, which close on Escape.
          event.preventDefault()
          event.stopPropagation()
          finish(false)
        }
      },
      // Leaving a blank name puts the old one back rather than saving it.
      onBlur: () =>
        required !== undefined && draft.trim() === ""
          ? finish(false)
          : finish(true),
    }
    return (
      <div className="w-full min-w-0">
        {multiline ? <textarea rows={1} {...shared} /> : <input {...shared} />}
        {message ? (
          <p
            id={messageId}
            role={refused ? "alert" : undefined}
            className={cn(
              "mt-1 text-xs leading-4",
              refused ? "text-destructive" : "text-muted-foreground"
            )}
          >
            {message}
          </p>
        ) : null}
      </div>
    )
  }

  return (
    <button
      ref={trigger}
      type="button"
      aria-label={editLabel}
      aria-busy={saving || undefined}
      disabled={disabled}
      onClick={onEdit}
      className={cn(
        text,
        "group/edit flex w-fit max-w-full cursor-text items-start gap-1.5 text-start transition-colors outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default motion-reduce:transition-none [@media(pointer:coarse)]:min-h-7!",
        saving && "opacity-60",
        className
      )}
    >
      {value ? (
        <bdi
          className={cn(
            "min-w-0",
            // A phone-wide list keeps each row to one line of each; the full
            // text is in the field the pencil opens.
            multiline ? "line-clamp-1 @md:line-clamp-2" : "truncate"
          )}
        >
          {value}
        </bdi>
      ) : (
        <span className="truncate text-muted-foreground/80">{placeholder}</span>
      )}
      <Pencil
        aria-hidden="true"
        className="mt-0.5 size-3.5 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover/edit:opacity-100 group-focus-visible/edit:opacity-100 group-disabled/edit:hidden motion-reduce:transition-none [@media(pointer:coarse)]:opacity-50"
      />
    </button>
  )
}
