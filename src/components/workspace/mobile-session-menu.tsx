"use client"

import { Menu } from "@base-ui/react/menu"
import { ChevronDown, Plus, Search } from "lucide-react"
import type { ReactNode } from "react"

import { CONVERSATION_SEARCH_EVENT } from "@/components/assistant-ui/elements/conversation-search"
import { Button } from "@/components/ui/button"
import {
  MenuPopup,
  useMenuPopupMount,
  type MenuPopupEntry,
} from "@/components/ui/menu-popup"
import { getLocaleDirection, type Locale } from "@/lib/i18n/config"
import type { Dictionary } from "@/lib/i18n/dictionary"
import type { SessionActionCapabilities } from "@/runtime-adapters/contracts"

import {
  sessionPopupEntries,
  sessionRowMenuCopy,
  type SessionRowMenuHandlers,
} from "./session-row-menu"
import type { WorkspaceSession } from "./workspace-shell"

/**
 * The phone header's name, which opens what the person does with the
 * conversation in front of them. A phone has no keyboard shortcut for search
 * and no tab strip for a new Session, so both start here.
 */
export function MobileSessionMenu({
  session,
  locale,
  dictionary,
  availability,
  handlers,
  className,
  disabled,
  onNewSession,
  children,
}: {
  session?: WorkspaceSession
  locale: Locale
  dictionary: Dictionary
  availability?: SessionActionCapabilities | null
  handlers: SessionRowMenuHandlers
  className?: string
  /** A draft Agent has one interview, so its name opens nothing. */
  disabled?: boolean
  onNewSession: () => void
  children: ReactNode
}) {
  const popup = useMenuPopupMount()
  const items: MenuPopupEntry[] = [
    {
      id: "new-session",
      label: dictionary.actions.newSession,
      icon: <Plus aria-hidden="true" />,
      onSelect: onNewSession,
    },
  ]
  if (session) {
    items.push({
      id: "search",
      label: dictionary.actions.searchConversation,
      icon: <Search aria-hidden="true" />,
      onSelect: () =>
        window.dispatchEvent(new Event(CONVERSATION_SEARCH_EVENT)),
    })
  }
  // The conversation on screen is read as it shows, so its menu leaves out
  // marking it unread.
  const actions = session
    ? sessionPopupEntries({
        session,
        copy: sessionRowMenuCopy(dictionary),
        locale,
        availability,
        handlers: { ...handlers, onToggleUnread: undefined },
      })
    : { items: [], destructive: null }

  if (disabled) return children

  return (
    <Menu.Root {...popup.rootProps}>
      <Menu.Trigger
        render={<Button variant="ghost" className={className} />}
        aria-label={dictionary.actions.conversationMenu}
        data-morphs=""
      >
        {children}
        <ChevronDown aria-hidden="true" data-menu-chevron />
      </Menu.Trigger>
      {popup.mounted ? (
        <MenuPopup
          entries={{
            items: [...items, ...actions.items],
            destructive: actions.destructive,
          }}
          dir={getLocaleDirection(locale)}
          align="start"
          morphs
        />
      ) : null}
    </Menu.Root>
  )
}
