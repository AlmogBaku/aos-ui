"use client"

import { Menu } from "@base-ui/react/menu"
import {
  useState,
  type ComponentProps,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from "react"

import { feel } from "@/host"
import { cn } from "@/lib/utils"

import styles from "./menu-popup.module.css"

export type MenuPopupEntry = {
  id: string
  label: string
  icon: ReactNode
  disabled?: boolean
  /** Appended to the accessible name and shown as the title when disabled. */
  disabledReason?: string
  /** Names the item where `label` alone leaves out what it acts on. */
  accessibleName?: string
  destructive?: boolean
  onSelect?: () => void
  /** Renders the item as another element, e.g. an Assistant UI action primitive. */
  render?: ReactElement
  nativeButton?: boolean
}

export type MenuPopupEntries = {
  /** Says what a choice does, where the items name only what it is made of. */
  heading?: string
  items: readonly MenuPopupEntry[]
  /** Set apart below a separator, so a destructive action is never a misclick. */
  destructive?: MenuPopupEntry | null
}

function MenuPopupItem({ entry }: { entry: MenuPopupEntry }) {
  const reason = entry.disabled ? entry.disabledReason : undefined
  return (
    <Menu.Item
      className={cn(styles.item, entry.destructive && styles.itemDestructive)}
      disabled={entry.disabled}
      aria-label={
        reason
          ? `${entry.accessibleName ?? entry.label}, ${reason}`
          : entry.accessibleName
      }
      title={reason}
      onClick={entry.onSelect}
      render={entry.render}
      nativeButton={entry.nativeButton}
    >
      {entry.icon}
      {entry.label}
    </Menu.Item>
  )
}

/**
 * Whether something else took the focus while the menu faded out, such as the
 * rename dialog one of its items opened. It keeps it.
 */
function movedOn() {
  const focused = document.activeElement
  return (
    focused !== null &&
    focused !== document.body &&
    !focused.closest('[role="menu"]')
  )
}

/** Where a menu opens the way the iPhone's own do. */
const isPhone = () =>
  typeof window.matchMedia === "function" &&
  window.matchMedia("(pointer: coarse) and (max-width: 40rem)").matches

/** Room the lifted row keeps from the screen's sides, short of its dot. */
const LIFT_INSET = 4
/** Room its menu keeps from it. */
const LIFT_GAP = 8
const LIFT_RADIUS = 20
/** What is taller than this share of the screen leaves no room for its menu. */
const LIFT_MOST = 0.45

export type Lift = { left: number; top: number; width: number; height: number }

function liftOf(element: HTMLElement | null): Lift | null {
  if (!element || !isPhone()) return null
  const box = element.getBoundingClientRect()
  // It sank under the finger and springs back, so its own size is what counts.
  const { offsetWidth, offsetHeight } = element
  if (!offsetHeight || offsetHeight > window.innerHeight * LIFT_MOST)
    return null
  const top = Math.max((box.top + box.bottom - offsetHeight) / 2, 0)
  const height = Math.min(top + offsetHeight, window.innerHeight) - top
  const middle = (box.left + box.right) / 2
  const left = Math.max(middle - offsetWidth / 2, LIFT_INSET)
  const right = Math.min(
    middle + offsetWidth / 2,
    window.innerWidth - LIFT_INSET
  )
  return { left, top, width: right - left, height }
}

/**
 * Keeps a closed menu from rendering its popup at all. Every row owns a menu,
 * and a closed Base UI portal still renders on each row update, so the popup
 * mounts when the menu opens and unmounts once Base UI finishes closing it,
 * the same moment its portal stops rendering. Spread `rootProps` on the Root;
 * `onOpen` runs before the popup mounts. A menu a long press opens names what it
 * `held`: that lifts off a phone's page, and `lift` goes to its `MenuPopup`.
 */
export function useMenuPopupMount(
  onOpen?: () => void,
  held?: RefObject<HTMLElement | null>
) {
  const [mounted, setMounted] = useState(false)
  const [lift, setLift] = useState<Lift | null>(null)
  return {
    mounted,
    lift,
    rootProps: {
      onOpenChange: (open: boolean, eventDetails: { isCanceled: boolean }) => {
        if (!open) return
        onOpen?.()
        if (eventDetails.isCanceled) return
        feel(held ? "lift" : "tick")
        if (held) {
          setLift(liftOf(held.current))
        }
        setMounted(true)
      },
      onOpenChangeComplete: (open: boolean) => {
        if (!open) setMounted(false)
      },
    },
  }
}

/** The whole screen but for the lifted row, which so stays sharp and bright. */
function around({ left, top, width, height }: Lift) {
  const r = Math.min(LIFT_RADIUS, height / 2, width / 2)
  const arc = (x: number, y: number) => `a${r} ${r} 0 0 1 ${x} ${y}`
  return `path(evenodd, "M0 0H${window.innerWidth}V${window.innerHeight}H0Z M${left + r} ${top}h${width - 2 * r}${arc(r, r)}v${height - 2 * r}${arc(-r, r)}h${2 * r - width}${arc(-r, -r)}v${2 * r - height}${arc(r, -r)}z")`
}

/**
 * What a long press does to the page on a phone: it blurs and darkens, and the
 * held row stays as it was, over a shadow of its own.
 */
function LiftedPage({ lift }: { lift: Lift | null }) {
  return (
    <Menu.Backdrop className={styles.lifted}>
      <div
        className={styles.page}
        style={lift ? { clipPath: around(lift) } : undefined}
      />
      {lift ? (
        <div
          className={styles.shadow}
          style={{ ...lift, borderRadius: LIFT_RADIUS }}
        />
      ) : null}
    </Menu.Backdrop>
  )
}

/**
 * One popup shell for every menu trigger: a pointer context menu and a visible
 * overflow button offer the same items in the same order. `dir` is a plain
 * string so this component carries no locale dependency.
 */
export function MenuPopup({
  entries,
  dir,
  finalFocus,
  align = "end",
  held,
  lift = null,
  morphs = false,
}: {
  entries: MenuPopupEntries
  dir: "ltr" | "rtl"
  finalFocus?: Extract<
    ComponentProps<typeof Menu.Popup>["finalFocus"],
    (...args: never[]) => unknown
  >
  /** The trigger's edge the popup lines up with. */
  align?: "start" | "end"
  /** What a long press lifts off a phone's page; the menu opens beside it. */
  held?: RefObject<HTMLElement | null>
  lift?: Lift | null
  /** On a phone the menu grows out of its button and takes its place. */
  morphs?: boolean
}): ReactElement {
  const [phone] = useState(isPhone)
  const covers = morphs && phone
  return (
    <Menu.Portal>
      {held && phone ? <LiftedPage lift={lift} /> : null}
      <Menu.Positioner
        // Only what lifted has a place of its own; else the finger's is used.
        anchor={lift ? held : undefined}
        sideOffset={
          covers ? ({ anchor }) => -anchor.height : lift ? LIFT_GAP : 6
        }
        align={lift ? "start" : align}
        alignOffset={lift ? LIFT_GAP : 0}
        className={styles.positioner}
      >
        <Menu.Popup
          className={styles.popup}
          dir={dir}
          finalFocus={
            finalFocus &&
            ((closeType) => (movedOn() ? false : finalFocus(closeType)))
          }
        >
          <Menu.Group>
            {entries.heading ? (
              <Menu.GroupLabel className={styles.heading}>
                {entries.heading}
              </Menu.GroupLabel>
            ) : null}
            {entries.items.map((entry) => (
              <MenuPopupItem key={entry.id} entry={entry} />
            ))}
          </Menu.Group>
          {entries.items.length > 0 && entries.destructive ? (
            <Menu.Separator className={styles.separator} />
          ) : null}
          {entries.destructive ? (
            <MenuPopupItem entry={entries.destructive} />
          ) : null}
        </Menu.Popup>
      </Menu.Positioner>
    </Menu.Portal>
  )
}
