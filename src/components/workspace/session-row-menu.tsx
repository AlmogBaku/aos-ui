"use client"

import { ContextMenu } from "@base-ui/react/context-menu"
import { Menu } from "@base-ui/react/menu"
import {
  AppWindow,
  Archive,
  ArchiveRestore,
  Ellipsis,
  GitFork,
  Link,
  Mail,
  MailOpen,
  Pencil,
  Pin,
  PinOff,
  Trash2,
  X,
} from "lucide-react"
import {
  useRef,
  type ComponentProps,
  type ReactElement,
  type ReactNode,
} from "react"

import { Button } from "@/components/ui/button"
import {
  MenuPopup,
  useMenuPopupMount,
  type MenuPopupEntries,
  type MenuPopupEntry,
} from "@/components/ui/menu-popup"
import { copyTextToClipboard } from "@/lib/clipboard"
import { getLocaleDirection, type Locale } from "@/lib/i18n/config"
import type { Dictionary } from "@/lib/i18n/dictionary"
import { appSessionLink, canOpenInApp } from "@/lib/app-handoff"
import { sessionLink } from "@/lib/session-link"
import type { SessionActionCapabilities } from "@/runtime-adapters/contracts"

import type { WorkspaceSession } from "./workspace-shell"

export type SessionRowMenuCopy = {
  sessionActions: string
  rename: string
  pin: string
  unpin: string
  markUnread: string
  markRead: string
  archive: string
  unarchive: string
  branch: string
  copyLink: string
  copyLinkFailed: string
  openInApp: string
  delete: string
  closeTab: string
  removeOpenSession: string
  /** Named on an action this runtime does not perform. */
  unavailable: string
}

export function sessionRowMenuCopy(dictionary: Dictionary): SessionRowMenuCopy {
  return {
    sessionActions: dictionary.actions.sessionActions,
    rename: dictionary.actions.rename,
    pin: dictionary.actions.pinSession,
    unpin: dictionary.actions.unpinSession,
    markUnread: dictionary.actions.markUnread,
    markRead: dictionary.activity.markRead,
    archive: dictionary.actions.archiveSession,
    unarchive: dictionary.actions.unarchiveSession,
    branch: dictionary.actions.branchSession,
    copyLink: dictionary.actions.copySessionLink,
    copyLinkFailed: dictionary.actions.copySessionLinkFailed,
    openInApp: dictionary.actions.openSessionInApp,
    delete: dictionary.actions.deleteSession,
    closeTab: dictionary.actions.closeTab,
    removeOpenSession: dictionary.mobileNavigation.removeOpenSession,
    unavailable: dictionary.actions.actionUnavailable,
  }
}

/**
 * Every item a Session row can offer. A missing handler removes its item, so a
 * surface only offers what it can actually carry out.
 */
export type SessionRowMenuHandlers = {
  onRename?: (session: WorkspaceSession) => void
  onTogglePin?: (session: WorkspaceSession) => void
  onToggleUnread?: (session: WorkspaceSession) => void
  onToggleArchive?: (session: WorkspaceSession) => void
  onFork?: (session: WorkspaceSession) => void
  onCopyLink?: (session: WorkspaceSession) => void
  onOpenInApp?: (session: WorkspaceSession) => void
  onDelete?: (session: WorkspaceSession) => void
  onCloseTab?: (session: WorkspaceSession) => void
  onRemoveOpenSession?: (session: WorkspaceSession) => void
}

export type SessionRowMenuProps = {
  session: WorkspaceSession
  copy: SessionRowMenuCopy
  locale: Locale
  /** Runtime-declared actions, or `null` until the runtime has answered. */
  availability?: SessionActionCapabilities | null
  handlers: SessionRowMenuHandlers
}

type MenuEntry = {
  id: string
  label: string
  icon: ReactNode
  /** False when the runtime does not declare this action. */
  available: boolean
  run: () => void
}

type MenuEntries = {
  items: MenuEntry[]
  destructive: MenuEntry | null
}

/**
 * Runtime-owned actions stay hidden until the runtime answers, so the menu
 * never offers an action nobody has confirmed. Once it answers, an undeclared
 * action stays visible but disabled and says why.
 */
function sessionMenuEntries({
  session,
  copy,
  availability,
  handlers,
}: SessionRowMenuProps): MenuEntries {
  const items: MenuEntry[] = []

  if (availability) {
    const { onRename, onTogglePin, onToggleUnread, onToggleArchive } = handlers
    if (onRename) {
      items.push({
        id: "rename",
        label: copy.rename,
        icon: <Pencil aria-hidden="true" />,
        available: availability.rename,
        run: () => onRename(session),
      })
    }
    if (onTogglePin) {
      items.push({
        id: "pin",
        label: session.pinned ? copy.unpin : copy.pin,
        icon: session.pinned ? (
          <PinOff aria-hidden="true" />
        ) : (
          <Pin aria-hidden="true" />
        ),
        available: availability.pin,
        run: () => onTogglePin(session),
      })
    }
    if (onToggleUnread) {
      items.push({
        id: "mark-unread",
        label: session.unread ? copy.markRead : copy.markUnread,
        icon: session.unread ? (
          <MailOpen aria-hidden="true" />
        ) : (
          <Mail aria-hidden="true" />
        ),
        available: availability.unread,
        run: () => onToggleUnread(session),
      })
    }
    if (onToggleArchive) {
      items.push({
        id: "archive",
        label: session.archived ? copy.unarchive : copy.archive,
        icon: session.archived ? (
          <ArchiveRestore aria-hidden="true" />
        ) : (
          <Archive aria-hidden="true" />
        ),
        available: availability.archive,
        run: () => onToggleArchive(session),
      })
    }
  }

  // Only a runtime that forks is handed a fork, and the connection said so
  // before any row showed, so no further answer is awaited.
  if (handlers.onFork) {
    const onFork = handlers.onFork
    items.push({
      id: "fork",
      label: copy.branch,
      icon: <GitFork aria-hidden="true" />,
      available: true,
      run: () => onFork(session),
    })
  }
  if (handlers.onCopyLink) {
    const onCopyLink = handlers.onCopyLink
    items.push({
      id: "copy-link",
      label: copy.copyLink,
      icon: <Link aria-hidden="true" />,
      available: true,
      run: () => onCopyLink(session),
    })
  }
  if (handlers.onOpenInApp) {
    const onOpenInApp = handlers.onOpenInApp
    items.push({
      id: "open-in-app",
      label: copy.openInApp,
      icon: <AppWindow aria-hidden="true" />,
      available: true,
      run: () => onOpenInApp(session),
    })
  }
  if (handlers.onCloseTab) {
    const onCloseTab = handlers.onCloseTab
    items.push({
      id: "close-tab",
      label: copy.closeTab,
      icon: <X aria-hidden="true" />,
      available: true,
      run: () => onCloseTab(session),
    })
  }
  if (handlers.onRemoveOpenSession) {
    const onRemoveOpenSession = handlers.onRemoveOpenSession
    items.push({
      id: "remove-open-session",
      label: copy.removeOpenSession,
      icon: <X aria-hidden="true" />,
      available: true,
      run: () => onRemoveOpenSession(session),
    })
  }

  const onDelete = handlers.onDelete
  return {
    items,
    destructive:
      availability && onDelete
        ? {
            id: "delete",
            label: copy.delete,
            icon: <Trash2 aria-hidden="true" />,
            available: availability.delete,
            run: () => onDelete(session),
          }
        : null,
  }
}

/**
 * Adds the link items to `handlers` for the Sessions of `agentId`. Copy
 * session URL copies the deployment's https link; the copy starts inside the
 * menu's selection, which is the gesture the clipboard needs, and a failure
 * reaches `onError` as `copy.copyLinkFailed`. Inside the app with no
 * deployment stored there is no link to copy, so that item is left out. Open
 * in app is offered only by a browser on a platform the app runs on.
 */
export function withSessionLinks(
  handlers: SessionRowMenuHandlers,
  agentId: string | null,
  copy: SessionRowMenuCopy,
  onError: (error: unknown) => void
): SessionRowMenuHandlers {
  if (!agentId) return handlers
  const linkTo = (sessionId: string) => sessionLink(agentId, sessionId)
  const next = { ...handlers }
  if (linkTo("") !== null) {
    next.onCopyLink = (session) => {
      const link = linkTo(session.sessionId)
      void (
        link === null
          ? Promise.reject(new Error("No deployment address is stored"))
          : copyTextToClipboard(link)
      ).catch(() => onError(new Error(copy.copyLinkFailed)))
    }
  }
  if (canOpenInApp()) {
    next.onOpenInApp = (session) =>
      globalThis.location.assign(appSessionLink(agentId, session.sessionId))
  }
  return next
}

/**
 * Carries the Session rules onto the shared popup: why an item is disabled,
 * and which one is destructive.
 */
function menuPopupEntries(
  entries: MenuEntries,
  copy: SessionRowMenuCopy
): MenuPopupEntries {
  const toPopupEntry = (
    entry: MenuEntry,
    destructive = false
  ): MenuPopupEntry => ({
    id: entry.id,
    label: entry.label,
    icon: entry.icon,
    disabled: !entry.available,
    disabledReason: copy.unavailable,
    destructive,
    onSelect: entry.run,
  })

  return {
    items: entries.items.map((entry) => toPopupEntry(entry)),
    destructive: entries.destructive
      ? toPopupEntry(entries.destructive, true)
      : null,
  }
}

/** What a Session's menu offers, for a menu that adds items of its own. */
export function sessionPopupEntries(menu: SessionRowMenuProps) {
  return menuPopupEntries(sessionMenuEntries(menu), menu.copy)
}

/** The row's own focusable control; the row wrapper cannot take focus. */
const ROW_CONTROL = '[role="tab"], button, [tabindex]:not([tabindex="-1"])'

/**
 * Opens the row menu from a right click or a long press. The row element is
 * the trigger, so the pointer target stays the whole row, and focus returns to
 * the row's control when the menu closes. A row is a control, so its text is
 * never selectable: a long press always means the menu.
 */
export function SessionRowContextMenu({
  children,
  ...menu
}: SessionRowMenuProps & { children: ReactElement }) {
  const triggerRef = useRef<HTMLDivElement>(null)
  const popup = useMenuPopupMount(undefined, triggerRef)
  const entries = sessionMenuEntries(menu)
  if (entries.items.length === 0 && !entries.destructive) return children

  return (
    <ContextMenu.Root {...popup.rootProps}>
      <ContextMenu.Trigger
        ref={triggerRef}
        render={children}
        className="select-none"
        data-lifts=""
      />
      {popup.mounted ? (
        <MenuPopup
          entries={menuPopupEntries(entries, menu.copy)}
          dir={getLocaleDirection(menu.locale)}
          held={triggerRef}
          lift={popup.lift}
          finalFocus={() =>
            triggerRef.current?.querySelector<HTMLElement>(ROW_CONTROL) ??
            triggerRef.current
          }
        />
      ) : null}
    </ContextMenu.Root>
  )
}

/** The always-visible overflow trigger for the same row menu. */
export function SessionRowMenuButton({
  className,
  size,
  ...menu
}: SessionRowMenuProps &
  Pick<ComponentProps<typeof Button>, "className" | "size">) {
  const popup = useMenuPopupMount()
  const entries = sessionMenuEntries(menu)
  if (entries.items.length === 0 && !entries.destructive) return null

  return (
    <Menu.Root {...popup.rootProps}>
      <Menu.Trigger
        render={<Button variant="ghost" size={size} className={className} />}
        aria-label={`${menu.copy.sessionActions}: ${menu.session.title}`}
        data-session-menu={menu.session.sessionId}
      >
        <Ellipsis aria-hidden="true" />
      </Menu.Trigger>
      {popup.mounted ? (
        <MenuPopup
          entries={menuPopupEntries(entries, menu.copy)}
          dir={getLocaleDirection(menu.locale)}
        />
      ) : null}
    </Menu.Root>
  )
}
