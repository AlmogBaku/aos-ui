import type { Locator } from "@playwright/test"

import { expect, type Page } from "./test"
import { collapseInspector, expandInspector } from "./support/inspector"
import { longPress } from "./support/long-press"

type SessionActionsCopy = {
  sessions: string
  openAgents: string
  agentDetails: string
  openSessions: string
  history: string
  archived: string
  openSession: string
  actions: string
  rename: string
  pin: string
  archive: string
  unarchive: string
  closeTab: string
  delete: string
  renameTitle: string
  sessionTitle: string
  save: string
  cancel: string
  deleteTitle: string
  deleteConfirm: string
  pinned: string
}

const english: SessionActionsCopy = {
  sessions: "Sessions",
  openAgents: "Back to Agents",
  agentDetails: "Agent details",
  openSessions: "Open sessions",
  history: "History",
  archived: "Archived",
  openSession: "Open session",
  actions: "Session actions",
  rename: "Rename",
  pin: "Pin",
  archive: "Archive",
  unarchive: "Unarchive",
  closeTab: "Close tab",
  delete: "Delete",
  renameTitle: "Rename session",
  sessionTitle: "Session title",
  save: "Save",
  cancel: "Cancel",
  deleteTitle: "Delete this session?",
  deleteConfirm: "Delete session",
  pinned: "Pinned",
}

/** Rows append status, selection, and state to their Session title. */
function rowName(copy: SessionActionsCopy, title: string) {
  return new RegExp(`^${copy.openSession}: ${title}(?:,|$)`, "i")
}

function rows(scope: Locator, copy: SessionActionsCopy) {
  return scope.getByRole("button", {
    name: new RegExp(`^${copy.openSession}: `, "i"),
  })
}

function menuItem(page: Page, name: string) {
  return page.getByRole("menuitem", { name, exact: true })
}

function rowMenu(scope: Locator, copy: SessionActionsCopy, title: string) {
  return scope.getByRole("button", {
    name: `${copy.actions}: ${title}`,
    exact: true,
  })
}

async function renameThroughDialog(
  page: Page,
  copy: SessionActionsCopy,
  currentTitle: string,
  nextTitle: string
) {
  const dialog = page.getByRole("dialog", { name: copy.renameTitle })
  const title = dialog.getByRole("textbox", { name: copy.sessionTitle })
  await expect(title).toHaveValue(currentTitle)
  await expect(title).toBeFocused()
  await expect(dialog.getByRole("button", { name: copy.cancel })).toBeVisible()
  await expect(dialog.getByRole("button", { name: copy.save })).toBeVisible()
  // The prefilled title arrives selected, so typing replaces all of it.
  await page.keyboard.type(nextTitle)
  await page.keyboard.press("Enter")
  await expect(dialog).toHaveCount(0)
}

async function exerciseDesktop(page: Page, copy: SessionActionsCopy) {
  const inspector = page.getByRole("complementary", { name: copy.agentDetails })
  const openSessions = inspector.getByRole("region", {
    name: copy.openSessions,
  })
  const history = inspector.getByRole("region", { name: copy.history })
  const archived = inspector.getByRole("region", { name: copy.archived })
  const tabActions = page.locator("[data-session-actions]")
  const tab = (title: string) =>
    page.getByRole("tab", { name: title, exact: true })

  // The open inspector lists the Sessions in place of the tab strip, so the
  // tab half of each action runs with it collapsed and the row half with it
  // shown.
  await collapseInspector(page)

  // A right click on a background tab offers the same items as its row.
  await tab("Launch review").click({ button: "right" })
  for (const item of [
    copy.rename,
    copy.pin,
    copy.archive,
    copy.closeTab,
    copy.delete,
  ]) {
    await expect(menuItem(page, item)).toBeVisible()
  }
  await menuItem(page, copy.rename).click()
  await renameThroughDialog(page, copy, "Launch review", "Launch review 2")
  await expect(tab("Launch review")).toHaveCount(0)
  await expect(tab("Launch review 2")).toBeVisible()

  // Archiving an open Session closes its tab and keeps the selection put.
  await tab("Competitive scan").click({ button: "right" })
  await menuItem(page, copy.archive).click()
  await expect(tab("Competitive scan")).toHaveCount(0)
  await expect(tab("Market brief")).toHaveAttribute("aria-selected", "true")

  await expandInspector(page)
  // The rename reached the Session's row as well as its tab.
  await expect(
    openSessions.getByRole("button", { name: rowName(copy, "Launch review 2") })
  ).toBeVisible()

  // Pinning a History row opens it: it leads Open sessions, and its tab is
  // checked once the strip is back.
  await rowMenu(history, copy, "Customer interviews").click()
  await menuItem(page, copy.pin).click()
  await expect(rows(openSessions, copy).first()).toHaveAccessibleName(
    new RegExp(`Customer interviews, ${copy.pinned}$`)
  )
  await expect(
    history.getByRole("button", { name: rowName(copy, "Customer interviews") })
  ).toHaveCount(0)

  // The archived Session waits under Archived until it is restored.
  await expect(archived).toBeVisible()
  const archivedRow = archived.getByText("Competitive scan", { exact: true })
  await expect(archivedRow).toBeHidden()
  await archived.getByRole("heading", { name: copy.archived }).click()
  await expect(archivedRow).toBeVisible()
  await rowMenu(archived, copy, "Competitive scan").click()
  await expect(menuItem(page, copy.unarchive)).toBeVisible()
  await menuItem(page, copy.unarchive).click()
  await expect(archived).toHaveCount(0)
  await expect(
    openSessions.getByRole("button", {
      name: rowName(copy, "Competitive scan"),
    })
  ).toBeVisible()

  // Deleting asks first, and only the confirmation removes the Session.
  const pricing = history.getByRole("button", {
    name: rowName(copy, "Pricing analysis"),
  })
  await rowMenu(history, copy, "Pricing analysis").click()
  await menuItem(page, copy.delete).click()
  const confirm = page.getByRole("alertdialog", { name: copy.deleteTitle })
  await expect(confirm).toContainText("Pricing analysis")
  await confirm.getByRole("button", { name: copy.cancel }).click()
  await expect(confirm).toHaveCount(0)
  await expect(pricing).toBeVisible()
  await rowMenu(history, copy, "Pricing analysis").click()
  await menuItem(page, copy.delete).click()
  await confirm.getByRole("button", { name: copy.deleteConfirm }).click()
  await expect(pricing).toHaveCount(0)

  await collapseInspector(page)
  // The pinned Session gained a tab, and the restored one is recent enough to
  // be active again, so it reopened its tab.
  await expect(tab(`Customer interviews, ${copy.pinned}`)).toBeVisible()
  await expect(tab("Competitive scan")).toBeVisible()

  // Archiving the active Session hands the selection to its neighbor without
  // opening a replacement draft.
  await rowMenu(tabActions, copy, "Market brief").click()
  await menuItem(page, copy.archive).click()
  await expect(tab("Market brief")).toHaveCount(0)
  await expect(tab("Launch review 2")).toHaveAttribute("aria-selected", "true")
  // The pinned Session, the renamed one, and the restored one remain.
  await expect(page.getByRole("tab")).toHaveCount(3)
}

async function exerciseMobile(page: Page, copy: SessionActionsCopy) {
  const drawer = page.getByRole("dialog", { name: copy.sessions })
  const openSessions = drawer.getByRole("region", { name: copy.openSessions })

  await page.getByRole("button", { name: copy.openAgents }).click()
  await page
    .getByRole("navigation", { name: "Agents" })
    .getByRole("button", { name: /^Aster,/ })
    .click()
  await expect(drawer).toBeVisible()

  // Touch offers the row menu through a long press, not an overflow button.
  await longPress(
    page,
    openSessions.getByRole("button", { name: rowName(copy, "Launch review") })
  )
  await menuItem(page, copy.rename).click()
  await renameThroughDialog(page, copy, "Launch review", "Launch review 2")
  await expect(
    openSessions.getByRole("button", { name: rowName(copy, "Launch review 2") })
  ).toBeVisible()
}

export async function exerciseSessionActions(page: Page, mobile: boolean) {
  await page.emulateMedia({ reducedMotion: "reduce" })
  await page.goto("/en/agent-aster/thread-aster-market")
  if (mobile) await exerciseMobile(page, english)
  else await exerciseDesktop(page, english)
}
