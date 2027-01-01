"use client"

import { createKeyboardDispatcher } from "@/lib/keyboard"
import type { Locale } from "@/lib/i18n/config"
import * as React from "react"
import { createPortal } from "react-dom"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"

import type { WorkspaceSurfaceRequests } from "@/components/assistant-ui/surface-requests"
import {
  toPaletteCommands,
  type WorkspaceCommand,
} from "@/components/workspace/workspace-commands"

import { CommandPalette, type KeyboardCommand } from "./command-palette"
import { KEYBOARD_UI_CATALOG } from "./keyboard-actions"
import {
  createFocusRegionCoordinator,
  focusRegion,
  observeKeyboardRegions,
} from "./focus-regions"
import { KeyboardReference } from "./keyboard-reference"
import { KeyboardShortcutsSettings } from "./keyboard-shortcuts-settings"
import {
  detectKeyboardPlatform,
  formatKeyboardBinding,
  type KeyboardPlatform,
} from "./keyboard-settings"
import { useKeyboardSettings } from "./use-keyboard-settings"
import workspaceStyles from "@/components/workspace/workspace-shell.module.css"

type WorkspaceKeyboardAgent = { readonly id: string; readonly name: string }
type WorkspaceKeyboardSession = {
  readonly sessionId: string
  readonly title: string
}

export type WorkspaceKeyboardProps = {
  locale: Locale
  rootRef: React.RefObject<HTMLElement | null>
  agents: readonly WorkspaceKeyboardAgent[]
  openSessions: readonly WorkspaceKeyboardSession[]
  olderSessions: readonly WorkspaceKeyboardSession[]
  selectedAgentId: string | null
  activeThreadId: string | null
  agentBuilderAvailable: boolean
  canCreateSession: boolean
  onSelectAgent: (agentId: string) => void | Promise<unknown>
  onOpenSession: (sessionId: string) => void | Promise<unknown>
  onCreateSession: (agentId: string) => void | Promise<unknown>
  onOpenAgentBuilder: () => void | Promise<unknown>
  /**
   * The workspace's slash commands: an entry twinning a built-in action lends
   * it its spelling, and the rest join the palette as actions of their own.
   */
  commands?: readonly WorkspaceCommand[] | undefined
  /** Requests to open the palette or the reference, as `/palette` makes. */
  surface?: WorkspaceSurfaceRequests | undefined
}

/** The built-in actions a slash command can twin, by their catalog id. */
const BUILT_IN_ACTION_IDS = new Set<string>(
  KEYBOARD_UI_CATALOG.map((action) => action.id)
)

const localCopy = {
  en: {
    commands: "Commands",
    openCommands: "Open Commands",
    commandDescription: "Search available workspace actions.",
    newAgent: "New Agent",
    newSession: "New Session",
    selectAgent: "Select Agent",
    openSession: "Open Session",
    focusAgents: "Focus Agents",
    focusSessions: "Focus Sessions",
    focusConversation: "Focus conversation",
    searchConversation: "Search in conversation",
    focusInspector: "Focus inspector",
    nextAgent: "Select next Agent",
    previousAgent: "Select previous Agent",
    nextSession: "Select next Session",
    previousSession: "Select previous Session",
    settings: "Keyboard Shortcuts",
  },
  he: {
    commands: "פקודות",
    openCommands: "פתיחת פקודות",
    commandDescription: "חיפוש פעולות זמינות בסביבת העבודה.",
    newAgent: "סוכן חדש",
    newSession: "שיחה חדשה",
    selectAgent: "בחירת סוכן",
    openSession: "פתיחת שיחה",
    focusAgents: "מיקוד בסוכנים",
    focusSessions: "מיקוד בשיחות",
    focusConversation: "מיקוד בשיחה",
    searchConversation: "חיפוש בשיחה",
    focusInspector: "מיקוד במפקח",
    nextAgent: "בחירת הסוכן הבא",
    previousAgent: "בחירת הסוכן הקודם",
    nextSession: "בחירת השיחה הבאה",
    previousSession: "בחירת השיחה הקודמת",
    settings: "קיצורי מקלדת",
  },
} as const

function runAction(action: (() => void | Promise<unknown>) | undefined) {
  try {
    void action?.()
  } catch {
    // The workspace owns user-facing action error reporting.
  }
}

function clampToViewport(value: number, size: number) {
  return Math.min(Math.max(value, 0), Math.max(size - 1, 0))
}

/**
 * Keyboard-invoked context menus carry no pointer, and a menu anchored to a
 * virtual 0,0 point lands off the control. Anchor it just inside the focused
 * element's logical-start edge instead.
 */
function contextMenuPoint(element: HTMLElement) {
  const view = element.ownerDocument.defaultView
  const rect = element.getBoundingClientRect()
  const rtl =
    (view?.getComputedStyle(element).direction ?? element.ownerDocument.dir) ===
    "rtl"
  return {
    clientX: clampToViewport(
      rtl ? rect.right - 1 : rect.left + 1,
      view?.innerWidth ?? 0
    ),
    clientY: clampToViewport(
      rect.top + rect.height / 2,
      view?.innerHeight ?? 0
    ),
  }
}

export function WorkspaceKeyboard({
  locale,
  rootRef,
  agents,
  openSessions,
  olderSessions,
  selectedAgentId,
  activeThreadId,
  agentBuilderAvailable,
  canCreateSession,
  onSelectAgent,
  onOpenSession,
  onCreateSession,
  onOpenAgentBuilder,
  commands: slashCommands = [],
  surface,
}: WorkspaceKeyboardProps) {
  const settings = useKeyboardSettings(locale)
  const [commandOpen, setCommandOpen] = React.useState(false)
  const [referenceOpen, setReferenceOpen] = React.useState(false)
  const [settingsOpen, setSettingsOpen] = React.useState(false)
  const [triggerHost, setTriggerHost] = React.useState<HTMLElement | null>(null)
  const [keyboardPlatform, setKeyboardPlatform] =
    React.useState<KeyboardPlatform>("windows")
  const coordinatorRef = React.useRef(createFocusRegionCoordinator())

  React.useEffect(() => {
    const root = rootRef.current
    if (!root) return
    // Assistant UI owns these elements; the attributes let F6 discover their
    // layout order without taking ownership of Tab or composer behavior.
    return observeKeyboardRegions(root)
  }, [rootRef])

  React.useEffect(() => {
    setTriggerHost(
      rootRef.current?.querySelector<HTMLElement>(
        "[data-keyboard-commands-host]"
      ) ?? null
    )
    setKeyboardPlatform(detectKeyboardPlatform())
  }, [rootRef])

  const execute = React.useCallback(
    (actionId: string) => {
      const root = rootRef.current
      if (actionId === "commands.open") setCommandOpen(true)
      else if (actionId === "settings.openKeyboard") setSettingsOpen(true)
      else if (actionId === "keyboard.reference") setReferenceOpen(true)
      else if (actionId === "workspace.focusNextPane")
        coordinatorRef.current.focusNext(root ?? document.body)
      else if (actionId === "workspace.focusPreviousPane")
        coordinatorRef.current.focusPrevious(root ?? document.body)
      else if (actionId === "workspace.focusAgents") focusRegion(root, "agents")
      else if (actionId === "workspace.focusSessions") {
        // The inspector lists the Sessions while the tab strip is hidden.
        if (!focusRegion(root, "sessions")) focusRegion(root, "inspector")
      } else if (actionId === "workspace.focusConversation") {
        if (!focusRegion(root, "transcript")) focusRegion(root, "conversation")
      } else if (actionId === "conversation.search") {
        if (activeThreadId)
          window.dispatchEvent(new Event("aos:conversation-search"))
      } else if (actionId === "workspace.focusInspector")
        focusRegion(root, "inspector")
      else if (actionId === "workspace.contextMenu") {
        const active = document.activeElement
        if (active instanceof HTMLElement)
          active.dispatchEvent(
            new MouseEvent("contextmenu", {
              bubbles: true,
              cancelable: true,
              ...contextMenuPoint(active),
            })
          )
      } else if (actionId === "workspace.newAgent")
        runAction(agentBuilderAvailable ? onOpenAgentBuilder : undefined)
      else if (actionId === "workspace.newSession")
        runAction(
          selectedAgentId && canCreateSession
            ? () => onCreateSession(selectedAgentId)
            : undefined
        )
      else if (actionId === "workspace.nextAgent")
        selectNeighbor(agents, selectedAgentId, 1, onSelectAgent)
      else if (actionId === "workspace.previousAgent")
        selectNeighbor(agents, selectedAgentId, -1, onSelectAgent)
      else if (actionId === "workspace.nextSession")
        selectNeighbor(
          openSessions,
          activeThreadId,
          1,
          onOpenSession,
          "sessionId"
        )
      else if (actionId === "workspace.previousSession")
        selectNeighbor(
          openSessions,
          activeThreadId,
          -1,
          onOpenSession,
          "sessionId"
        )
    },
    [
      activeThreadId,
      agentBuilderAvailable,
      agents,
      canCreateSession,
      onCreateSession,
      onOpenAgentBuilder,
      onOpenSession,
      onSelectAgent,
      openSessions,
      rootRef,
      selectedAgentId,
    ]
  )
  React.useEffect(() => {
    const dispatcher = createKeyboardDispatcher({
      catalog: KEYBOARD_UI_CATALOG,
      overrides: settings.overrides,
      owners: [
        {
          id: "workspace-keyboard",
          actions: new Set(KEYBOARD_UI_CATALOG.map((action) => action.id)),
          handle: (actionId) => {
            execute(actionId)
            return true
          },
        },
      ],
    })
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      // Base UI owns focus containment while a workspace dialog is open. Do
      // not let the global workspace dispatcher act through that modal. A
      // popover (`data-align`) is a dialog too, but one opened by hovering
      // takes no focus, so it counts only while the focus is inside it.
      const dialogs = document.querySelectorAll(
        '[role="dialog"]:not([hidden]), [role="alertdialog"]:not([hidden])'
      )
      for (const dialog of dialogs) {
        if (
          !dialog.hasAttribute("data-align") ||
          dialog.contains(document.activeElement)
        )
          return
      }
      dispatcher.dispatch(event)
    }
    window.addEventListener("keydown", handleKeyDown)
    return () => window.removeEventListener("keydown", handleKeyDown)
  }, [execute, settings.overrides])
  React.useEffect(
    () =>
      surface?.subscribe((kind) => {
        if (kind === "openPalette") execute("commands.open")
        else if (kind === "openKeyboardReference") execute("keyboard.reference")
      }),
    [execute, surface]
  )

  const commands = ((): KeyboardCommand[] => {
    const slashActions = toPaletteCommands(slashCommands, surface)
    const slashById = new Map(
      slashActions.map((command) => [command.id, command.slash])
    )
    const actionBinding = (id: string) => {
      const action = settings.effectiveBindings.find((item) => item.id === id)
      return action?.bindings[0]
        ? formatKeyboardBinding(action.bindings[0], locale, keyboardPlatform)
        : undefined
    }
    const unavailable = (
      id: string,
      title: string,
      reason?: string
    ): KeyboardCommand => ({
      id,
      title,
      unavailableReason: reason,
      onRun: reason ? undefined : () => execute(id),
      binding: actionBinding(id),
      slash: slashById.get(id),
    })
    const sessionsByThreadId = new Map<string, WorkspaceKeyboardSession>()
    for (const session of [...openSessions, ...olderSessions]) {
      if (!sessionsByThreadId.has(session.sessionId)) {
        sessionsByThreadId.set(session.sessionId, session)
      }
    }
    // One literal, not pushes onto an array: the commands' callbacks reach a
    // ref through execute, and the compiler treats handing such an array to a
    // method during render as reading the ref.
    return [
      unavailable(
        "workspace.focusAgents",
        localCopy[locale].focusAgents,
        agents.length
          ? undefined
          : locale === "he"
            ? "אין סוכנים זמינים"
            : "No Agents are available"
      ),
      unavailable(
        "workspace.focusSessions",
        localCopy[locale].focusSessions,
        openSessions.length
          ? undefined
          : locale === "he"
            ? "אין שיחות פתוחות"
            : "No open Sessions"
      ),
      unavailable(
        "workspace.focusConversation",
        localCopy[locale].focusConversation
      ),
      unavailable(
        "conversation.search",
        localCopy[locale].searchConversation,
        activeThreadId
          ? undefined
          : locale === "he"
            ? "אין שיחה פעילה"
            : "No active conversation"
      ),
      unavailable("workspace.focusInspector", localCopy[locale].focusInspector),
      ...(agentBuilderAvailable
        ? [unavailable("workspace.newAgent", localCopy[locale].newAgent)]
        : []),
      unavailable(
        "workspace.newSession",
        localCopy[locale].newSession,
        selectedAgentId && canCreateSession
          ? undefined
          : locale === "he"
            ? "בחרו סוכן זמין תחילה"
            : "Select an available Agent first"
      ),
      unavailable(
        "workspace.nextAgent",
        localCopy[locale].nextAgent,
        agents.length > 1
          ? undefined
          : locale === "he"
            ? "אין סוכן נוסף"
            : "No other Agent is available"
      ),
      unavailable(
        "workspace.previousAgent",
        localCopy[locale].previousAgent,
        agents.length > 1
          ? undefined
          : locale === "he"
            ? "אין סוכן נוסף"
            : "No other Agent is available"
      ),
      unavailable(
        "workspace.nextSession",
        localCopy[locale].nextSession,
        openSessions.length > 1
          ? undefined
          : locale === "he"
            ? "אין שיחה נוספת"
            : "No other Session is available"
      ),
      unavailable(
        "workspace.previousSession",
        localCopy[locale].previousSession,
        openSessions.length > 1
          ? undefined
          : locale === "he"
            ? "אין שיחה נוספת"
            : "No other Session is available"
      ),
      unavailable("settings.openKeyboard", localCopy[locale].settings),
      unavailable(
        "keyboard.reference",
        locale === "he" ? "מקשי קיצור" : "Keyboard reference"
      ),
      unavailable(
        "workspace.contextMenu",
        locale === "he" ? "פתיחת תפריט הקשר" : "Open context menu"
      ),
      ...agents.map((agent) => ({
        id: `agent:${agent.id}`,
        title: `${localCopy[locale].selectAgent}: ${agent.name}`,
        onRun: () => onSelectAgent(agent.id),
      })),
      ...slashActions.filter(({ id }) => !BUILT_IN_ACTION_IDS.has(id)),
      ...Array.from(sessionsByThreadId.values(), (session) => ({
        id: `session:${session.sessionId}`,
        title: `${localCopy[locale].openSession}: ${session.title}`,
        onRun: () => onOpenSession(session.sessionId),
      })),
    ]
  })()

  const commandBinding = settings.effectiveBindings.find(
    (action) => action.id === "commands.open"
  )?.bindings[0]
  return (
    <>
      {triggerHost
        ? createPortal(
            <button
              type="button"
              data-keyboard-commands-trigger="true"
              className={workspaceStyles.commandsTrigger}
              aria-label={`${localCopy[locale].commands}${commandBinding ? ` (${formatKeyboardBinding(commandBinding, locale, keyboardPlatform)})` : ""}`}
              title={localCopy[locale].openCommands}
              onClick={() => setCommandOpen(true)}
            >
              {commandBinding ? (
                <kbd className="text-[0.65rem]">
                  {formatKeyboardBinding(
                    commandBinding,
                    locale,
                    keyboardPlatform
                  )}
                </kbd>
              ) : null}
            </button>,
            triggerHost
          )
        : null}
      <CommandPalette
        open={commandOpen}
        locale={locale}
        commands={commands}
        onOpenChange={setCommandOpen}
      />
      <KeyboardReference
        open={referenceOpen}
        locale={locale}
        actions={settings.effectiveBindings}
        commands={slashCommands}
        onOpenChange={setReferenceOpen}
      />
      <Dialog open={settingsOpen} onOpenChange={setSettingsOpen}>
        <DialogContent className="max-h-[min(88svh,52rem)] max-w-3xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{localCopy[locale].settings}</DialogTitle>
            <DialogDescription>
              {localCopy[locale].commandDescription}
            </DialogDescription>
          </DialogHeader>
          <KeyboardShortcutsSettings
            locale={locale}
            effectiveBindings={settings.effectiveBindings}
            setBinding={settings.setBinding}
            resetBinding={settings.resetBinding}
            resetAll={settings.resetAll}
          />
        </DialogContent>
      </Dialog>
    </>
  )
}

function selectNeighbor<T extends { id?: string; sessionId?: string }>(
  items: readonly T[],
  selectedId: string | null,
  delta: 1 | -1,
  callback: (id: string) => void | Promise<unknown>,
  key: "id" | "sessionId" = "id"
) {
  if (items.length === 0) return
  const current = items.findIndex((item) => item[key] === selectedId)
  const next = items[(current + delta + items.length) % items.length]
  const id = next?.[key]
  if (id) runAction(() => callback(id))
}
