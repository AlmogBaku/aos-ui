import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, expect, it, vi } from "vitest"
import { en } from "@/lib/i18n/dictionaries/en"
import { he } from "@/lib/i18n/dictionaries/he"
import { FixtureWorkspace } from "@/runtime-adapters/fixture/fixture-workspace"
import { ManageAgents, ManageAgentsList } from "./manage-agents"

afterEach(cleanup)

it.each([
  ["en", "Shown in workspace", "Hidden from workspace", "Managed by provider"],
  ["he", "מוצג בסביבת העבודה", "מוסתר מסביבת העבודה", "מנוהל על ידי הספק"],
] as const)(
  "distinguishes shown and hidden read-only Agents in %s, leaving out the creator and unavailable creation",
  async (locale, shown, hidden, ownership) => {
    const workspace = new FixtureWorkspace()
    // The provider lists its creator in the same catalog as every Agent.
    const catalog = await workspace.listAgentCatalog()
    vi.spyOn(workspace, "listAgentCatalog").mockResolvedValue(
      catalog.map((entry) => ({
        ...entry,
        editable: false,
        muteEditable: false,
      }))
    )
    renderDialog(workspace, locale, { creatorAvailable: false })
    await screen.findByText("Aster")
    for (const entry of catalog) {
      if (entry.summary.role === "creator") continue
      const row = screen.getByText(entry.summary.name).closest("li")!
      expect(within(row).getByText(ownership)).toBeVisible()
      expect(
        within(row).getByText(entry.visibility === "visible" ? shown : hidden)
      ).toBeVisible()
      expect(within(row).queryByRole("switch")).toBeNull()
    }
    expect(screen.queryByText("Agent Creator")).toBeNull()
    const dictionary = locale === "he" ? he : en
    expect(
      screen.queryByRole("button", { name: dictionary.actions.newAgent })
    ).toBeNull()
  }
)

it("preserves mutation failure after a successful catalog notification refresh", async () => {
  const user = userEvent.setup()
  const workspace = new FixtureWorkspace()
  let notify!: () => void
  vi.spyOn(workspace, "subscribeAgentCatalog").mockImplementation(
    (listener) => {
      notify = listener
      return () => true
    }
  )
  const update = vi
    .spyOn(workspace, "updateAgent")
    .mockRejectedValueOnce(new Error("Rejected"))
  renderCatalog(workspace)
  const toggle = await screen.findByRole("switch", {
    name: "Show in workspace: Aster",
  })
  await user.click(toggle)
  expect(await screen.findByRole("alert")).toHaveTextContent(
    en.agentManagement.updateFailed
  )
  await act(async () => {
    notify()
  })
  expect(screen.getByRole("alert")).toHaveTextContent(
    en.agentManagement.updateFailed
  )
  await user.click(toggle)
  await waitFor(() => expect(toggle).toHaveAttribute("aria-checked", "false"))
  expect(update).toHaveBeenCalledTimes(2)
  expect(screen.queryByRole("alert")).toBeNull()
})

it("locks the switch until a delayed authoritative catalog refresh completes", async () => {
  const user = userEvent.setup()
  const workspace = new FixtureWorkspace()
  vi.spyOn(workspace, "subscribeAgentCatalog").mockImplementation(
    () => () => true
  )
  const readCatalog = workspace.listAgentCatalog.bind(workspace)
  let resolveCatalog!: (
    catalog: Awaited<ReturnType<typeof readCatalog>>
  ) => void
  const delayedCatalog = new Promise<Awaited<ReturnType<typeof readCatalog>>>(
    (resolve) => {
      resolveCatalog = resolve
    }
  )
  const list = vi
    .spyOn(workspace, "listAgentCatalog")
    .mockResolvedValueOnce(await readCatalog())
    .mockImplementationOnce(() => delayedCatalog)
  const update = vi.spyOn(workspace, "updateAgent")
  renderCatalog(workspace)
  const toggle = await screen.findByRole("switch", {
    name: "Show in workspace: Aster",
  })
  await user.click(toggle)
  await waitFor(() => expect(list).toHaveBeenCalledTimes(2))
  expect(toggle).toHaveAttribute("aria-disabled", "true")
  await user.click(toggle)
  expect(update).toHaveBeenCalledTimes(1)
  await act(async () => {
    resolveCatalog(await readCatalog())
  })
  await waitFor(() => expect(toggle).toHaveAttribute("aria-checked", "false"))
  expect(toggle).not.toHaveAttribute("aria-disabled", "true")
  await user.click(toggle)
  await waitFor(() => expect(toggle).toHaveAttribute("aria-checked", "true"))
  expect(update).toHaveBeenNthCalledWith(
    2,
    "agent-aster",
    expect.objectContaining({ visibility: "visible" })
  )
})

it("hiding sends {visibility: hidden, avatar: null}; showing sends visible with an avatar no visible Agent shows", async () => {
  const user = userEvent.setup()
  const workspace = new FixtureWorkspace({
    agents: [
      { kind: "ready", id: "agent-a", name: "Alpha", avatar: "ring/blue" },
      { kind: "ready", id: "agent-b", name: "Bravo", avatar: "disc/rose" },
      { kind: "ready", id: "agent-c", name: "Charlie", visibility: "hidden" },
    ],
  })
  const update = vi.spyOn(workspace, "updateAgent")
  renderCatalog(workspace)

  await user.click(
    await screen.findByRole("switch", { name: "Show in workspace: Alpha" })
  )
  await waitFor(() =>
    expect(update).toHaveBeenCalledWith("agent-a", {
      visibility: "hidden",
      avatar: null,
    })
  )
  const charlie = await screen.findByRole("switch", {
    name: "Show in workspace: Charlie",
  })
  await waitFor(() => expect(charlie).not.toHaveAttribute("aria-disabled"))
  await user.click(charlie)
  await waitFor(() => expect(update).toHaveBeenCalledTimes(2))

  const [agentId, patch] = update.mock.calls[1]
  expect(agentId).toBe("agent-c")
  expect(patch.visibility).toBe("visible")
  const shown = (await workspace.listAgentCatalog())
    .filter((entry) => entry.visibility === "visible")
    .filter((entry) => entry.summary.id !== "agent-c")
    .map((entry) => entry.summary.avatar)
  expect(typeof patch.avatar).toBe("string")
  expect(shown).not.toContain(patch.avatar)
})

/** The Agent list on its own, as the dialog and the app's Settings mount it. */
function renderCatalog(workspace = new FixtureWorkspace()) {
  const onVisibilityChanged = vi.fn(async () => {})
  const view = render(
    <ManageAgentsList
      workspace={workspace}
      dictionary={en}
      onVisibilityChanged={onVisibilityChanged}
    />
  )
  return { onVisibilityChanged, unmount: view.unmount }
}

/** The Manage Agents dialog, open, with its creation hand-off. */
function renderDialog(
  workspace = new FixtureWorkspace(),
  locale: "en" | "he" = "en",
  { creatorAvailable = true } = {}
) {
  const onVisibilityChanged = vi.fn(async () => {})
  const onNewAgent = vi.fn(async () => {})
  const onOpenChange = vi.fn()
  render(
    <ManageAgents
      open
      onOpenChange={onOpenChange}
      workspace={workspace}
      locale={locale}
      dictionary={locale === "he" ? he : en}
      onVisibilityChanged={onVisibilityChanged}
      onNewAgent={onNewAgent}
      creatorAvailable={creatorAvailable}
      onActionError={vi.fn()}
    />
  )
  return { onVisibilityChanged, onNewAgent, onOpenChange }
}

it("does not reconcile a completed mutation after the workspace unmounts", async () => {
  const user = userEvent.setup()
  const workspace = new FixtureWorkspace()
  let finish!: () => void
  vi.spyOn(workspace, "updateAgent").mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve
      })
  )
  const reads = vi.spyOn(workspace, "listAgentCatalog")
  const { unmount, onVisibilityChanged } = renderCatalog(workspace)
  await user.click(
    await screen.findByRole("switch", { name: "Show in workspace: Aster" })
  )
  unmount()
  await act(async () => {
    finish()
  })
  expect(onVisibilityChanged).not.toHaveBeenCalled()
  expect(reads).toHaveBeenCalledOnce()
})

it("keeps a stale switch locked after reconciliation fails until catalog retry succeeds", async () => {
  const user = userEvent.setup()
  const workspace = new FixtureWorkspace()
  vi.spyOn(workspace, "subscribeAgentCatalog").mockImplementation(
    () => () => true
  )
  const initial = await workspace.listAgentCatalog()
  vi.spyOn(workspace, "listAgentCatalog")
    .mockResolvedValueOnce(initial)
    .mockRejectedValueOnce(new Error("Read failed"))
  const update = vi.spyOn(workspace, "updateAgent")
  renderCatalog(workspace)
  const toggle = await screen.findByRole("switch", {
    name: "Show in workspace: Aster",
  })
  await user.click(toggle)
  expect(await screen.findByRole("alert")).toHaveTextContent(
    en.agentManagement.loadFailed
  )
  expect(toggle).toHaveAttribute("aria-disabled", "true")
  await user.click(toggle)
  expect(update).toHaveBeenCalledOnce()
  await user.click(screen.getByRole("button", { name: "Try again" }))
  await waitFor(() => expect(toggle).toHaveAttribute("aria-checked", "false"))
  expect(toggle).not.toHaveAttribute("aria-disabled", "true")
})

it("waits for provider confirmation and retains the switch state on failure", async () => {
  const user = userEvent.setup()
  const workspace = new FixtureWorkspace()
  let reject!: (error: Error) => void
  vi.spyOn(workspace, "updateAgent").mockImplementation(
    () =>
      new Promise((_, rejectPromise) => {
        reject = rejectPromise
      })
  )
  const { onVisibilityChanged } = renderCatalog(workspace)
  const toggle = await screen.findByRole("switch", {
    name: "Show in workspace: Aster",
  })
  await user.click(toggle)
  expect(toggle).toHaveAttribute("aria-checked", "true")
  expect(toggle).toHaveAttribute("aria-disabled", "true")
  reject(new Error("Provider rejected the update"))
  expect(await screen.findByRole("alert")).toHaveTextContent(
    en.agentManagement.updateFailed
  )
  expect(toggle).toHaveAttribute("aria-checked", "true")
  expect(onVisibilityChanged).not.toHaveBeenCalled()
})

it("offers a notifications switch only where the runtime stores a mute, and mutes through it", async () => {
  const user = userEvent.setup()
  const workspace = new FixtureWorkspace()
  const read = workspace.listAgentCatalog.bind(workspace)
  vi.spyOn(workspace, "listAgentCatalog").mockImplementation(async () =>
    (await read()).map((entry) =>
      entry.summary.id === "agent-mica"
        ? { ...entry, muteEditable: false }
        : entry
    )
  )
  const updateAgent = vi.spyOn(workspace, "updateAgent")
  renderCatalog(workspace)

  const aster = await screen.findByRole("switch", {
    name: "Notifications: Aster",
  })
  expect(aster).toHaveAttribute("aria-checked", "true")
  expect(
    screen.queryByRole("switch", { name: "Notifications: Mica" })
  ).toBeNull()
  await user.click(aster)
  expect(updateAgent).toHaveBeenCalledExactlyOnceWith("agent-aster", {
    muted: true,
  })
  await waitFor(() => expect(aster).toHaveAttribute("aria-checked", "false"))
})

it("recovers catalog loading errors", async () => {
  const user = userEvent.setup()
  const workspace = new FixtureWorkspace()
  vi.spyOn(workspace, "listAgentCatalog").mockRejectedValueOnce(
    new Error("Unavailable")
  )
  renderCatalog(workspace)
  expect(await screen.findByRole("alert")).toHaveTextContent(
    en.agentManagement.loadFailed
  )
  await user.click(screen.getByRole("button", { name: "Try again" }))
  await screen.findByRole("switch", { name: "Show in workspace: Aster" })
  expect(screen.queryByRole("alert")).toBeNull()
})

it("supports Hebrew switch labels and keyboard toggling, then hands off creation", async () => {
  const user = userEvent.setup()
  const { onVisibilityChanged, onNewAgent, onOpenChange } = renderDialog(
    undefined,
    "he"
  )
  const toggle = await screen.findByRole("switch", {
    name: "הצגה בסביבת העבודה: Aster",
  })
  toggle.focus()
  await user.keyboard(" ")
  await waitFor(() => expect(toggle).toHaveAttribute("aria-checked", "false"))
  expect(onVisibilityChanged).toHaveBeenCalledOnce()
  await user.click(screen.getByRole("button", { name: "סוכן חדש" }))
  expect(onOpenChange).toHaveBeenCalledWith(false)
  expect(onNewAgent).toHaveBeenCalledOnce()
})
