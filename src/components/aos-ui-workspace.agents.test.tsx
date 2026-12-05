import { act, fireEvent, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"

import { createAppHost, setHostForTesting } from "@/host/host"
import { fakeShell, shellStatus } from "@/host/fake-shell.test-helpers"
import { en } from "@/lib/i18n/dictionaries/en"
import { he } from "@/lib/i18n/dictionaries/he"

import { useFakeClock } from "../../test/support/fake-clock"

import {
  deferred,
  renderedConversation,
  renderNavigation,
  renderWorkspace,
  resetWorkspaceBetweenTests,
  useCatalogRuntime,
  useFixtureBundle,
  type WorkspaceNavigation,
} from "./aos-ui-workspace.test-helpers"

vi.mock("react-router", () => import("./test-utils/window-router"))

resetWorkspaceBetweenTests()

/** The creator's own Session opens as a conversation under its name. */
const expectCreatorConversation = (nav: WorkspaceNavigation) => {
  expect(nav.selectedAgent?.name).toBe("Agent Creator")
  expect(renderedConversation(nav)).toBeTruthy()
}

describe("Agent management", () => {
  it("defaults to an ordinary Agent when the creator is listed first", async () => {
    window.history.replaceState({}, "", "/")
    const view = renderNavigation(() =>
      useCatalogRuntime({ creatorFirst: true })
    )

    await waitFor(() => expect(view.nav.selectedAgentId).toBe("agent-aster"))
  })

  it("resolves an explicit creator route when no ordinary Agents exist", async () => {
    window.history.replaceState({}, "", "/agent-builder")
    const view = renderNavigation(() =>
      useCatalogRuntime({ creatorOnly: true })
    )

    await waitFor(() => expectCreatorConversation(view.nav))
  })

  it("waits for a delayed catalog before resolving a creator route", async () => {
    const agentGate = deferred<void>()
    window.history.replaceState({}, "", "/agent-builder")
    const view = renderNavigation(() =>
      useCatalogRuntime({ creatorOnly: true, agentGate: agentGate.promise })
    )

    await act(
      () => new Promise<void>((resolve) => window.setTimeout(resolve, 0))
    )
    await act(async () => agentGate.resolve())

    await waitFor(() => expectCreatorConversation(view.nav))
  })

  it("mutes an Agent through the runtime's own update, and the rail reads it back", async () => {
    const view = renderNavigation(() => useFixtureBundle())
    await waitFor(() => expect(view.nav.selectedAgentId).toBe("agent-aster"))
    const updateAgent = vi.spyOn(view.runtime.workspace, "updateAgent")

    await act(() => view.nav.setAgentMuted("agent-lumen", true))

    expect(updateAgent).toHaveBeenCalledExactlyOnceWith("agent-lumen", {
      muted: true,
    })
    expect(
      view.nav.displayAgents.find(({ id }) => id === "agent-lumen")
    ).toMatchObject({ muted: true, muteEditable: true })
  })

  // Full mount: the hint crosses from the runtime's bundle through the
  // workspace to the rail's rows.
  it("tells the runtime which Agent the pointer rests on in the rail", async () => {
    const prepareNewSession = vi.fn()
    renderWorkspace(() => ({ ...useFixtureBundle(), prepareNewSession }))
    const row = await screen.findByRole("button", { name: /^Mica,/ })
    const clock = useFakeClock()

    fireEvent.pointerEnter(row, { pointerType: "mouse" })
    await clock.advance(1_000)

    expect(prepareNewSession.mock.calls).toEqual([["agent-mica"]])
  })

  // Full mount: hiding goes through the dialog, then reconciles the rail and
  // the conversation's empty roster, three parts only the workspace joins.
  it("shows hidden Agents and reconciles hiding the selected and last visible Agent", async () => {
    const user = userEvent.setup()
    renderWorkspace(useCatalogRuntime)
    await screen.findByRole("button", { name: /^Aster,/ })
    await user.click(screen.getByRole("button", { name: "Manage Agents" }))
    const dialog = await screen.findByRole("dialog", { name: "Manage Agents" })
    const switches = await within(dialog).findAllByRole("switch")
    expect(
      switches.some((item) => item.getAttribute("aria-checked") === "false")
    ).toBe(true)
    const pushState = vi.spyOn(window.history, "pushState")
    await user.click(
      within(dialog).getByRole("switch", { name: "Show in workspace: Aster" })
    )
    await user.keyboard("{Escape}")
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /^Mica,/ })).toHaveAttribute(
        "aria-current",
        "true"
      )
    )
    expect(screen.queryByRole("button", { name: /^Aster,/ })).toBeNull()
    // Losing the Agent on screen opens the next one at its New session.
    await waitFor(() => expect(window.location.pathname).toBe("/agent-mica"))
    // In place of the hidden Agent, so Back never returns to it.
    expect(pushState).not.toHaveBeenCalled()
    await user.click(screen.getByRole("button", { name: "Manage Agents" }))
    const reopened = await screen.findByRole("dialog", {
      name: "Manage Agents",
    })
    for (const toggle of await within(reopened).findAllByRole("switch", {
      checked: true,
      name: /^Show in workspace:/,
    })) {
      await user.click(toggle)
      await waitFor(() =>
        expect(toggle).toHaveAttribute("aria-checked", "false")
      )
    }
    await user.keyboard("{Escape}")
    const main = screen.getByRole("main", { name: "Conversation" })
    expect(
      within(main).getByRole("heading", {
        name: "Add an Agent to your workspace.",
      })
    ).toBeVisible()
    expect(within(main).queryByText("Agent Creator")).toBeNull()
    expect(
      within(main).getByRole("button", { name: "New Agent" })
    ).toBeVisible()
  })

  // Full mount: the shell's Manage Agents control reaches the host, which
  // only the workspace consults.
  it("opens the Mac app's Settings at Agents instead of the dialog", async () => {
    const shell = fakeShell()
    setHostForTesting(createAppHost(shell.bridge, shellStatus()))
    try {
      const user = userEvent.setup()
      renderWorkspace(useCatalogRuntime)
      await screen.findByRole("button", { name: /^Aster,/ })
      await user.click(screen.getByRole("button", { name: "Manage Agents" }))
      await waitFor(() =>
        expect(shell.calls).toContainEqual({
          command: "settings_open",
          args: { tab: "agents" },
        })
      )
      expect(screen.queryByRole("dialog", { name: "Manage Agents" })).toBeNull()
    } finally {
      setHostForTesting(undefined)
    }
  })

  // Full mount: the empty roster, the Manage Agents dialog's direction and
  // creation offer, and focus return span the workspace and the shell.
  it.each(["en", "he"] as const)(
    "renders a truly empty roster in %s and retains management",
    async (locale) => {
      const user = userEvent.setup()
      const dictionary = locale === "he" ? he : en
      renderWorkspace(
        () => useCatalogRuntime({ empty: true, readOnly: true }),
        { locale }
      )
      const heading =
        locale === "en"
          ? "Add an Agent to your workspace."
          : "הוסיפו סוכן לסביבת העבודה."
      await screen.findByRole("heading", { name: heading })
      const main = screen.getByRole("main", {
        name: dictionary.workspace.conversation,
      })
      expect(
        within(main).queryByRole("button", {
          name: dictionary.actions.newAgent,
        })
      ).toBeNull()
      await user.click(
        screen.getByRole("button", { name: dictionary.workspace.manageAgents })
      )
      const dialog = await screen.findByRole("dialog", {
        name: dictionary.workspace.manageAgents,
      })
      expect(dialog).toHaveAttribute("dir", locale === "he" ? "rtl" : "ltr")
      expect(
        within(dialog).queryByRole("button", {
          name: dictionary.actions.newAgent,
        })
      ).toBeNull()
      await user.keyboard("{Escape}")
      await waitFor(() =>
        expect(
          screen.getByRole("button", {
            name: dictionary.workspace.manageAgents,
          })
        ).toHaveFocus()
      )
    }
  )
})
