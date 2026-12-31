import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { expect, it, vi } from "vitest"

import { en } from "@/lib/i18n/dictionaries/en"

import { MobileSessionMenu } from "./mobile-session-menu"

it("offers for the open conversation what its row offers, but not marking it unread", async () => {
  const user = userEvent.setup()
  const onTogglePin = vi.fn()
  const session = {
    sessionId: "s1",
    title: "Roadmap",
    status: "idle" as const,
    updatedAt: "2026-09-08T09:00:00.000Z",
  }
  render(
    <MobileSessionMenu
      session={session}
      locale="en"
      dictionary={en}
      availability={{
        rename: true,
        archive: true,
        delete: true,
        pin: true,
        unread: true,
      }}
      handlers={{
        onRename: vi.fn(),
        onTogglePin,
        onToggleUnread: vi.fn(),
        onToggleArchive: vi.fn(),
        onCopyLink: vi.fn(),
        onDelete: vi.fn(),
      }}
      onNewSession={vi.fn()}
    >
      Researcher
    </MobileSessionMenu>
  )
  await user.click(screen.getByRole("button", { name: "Conversation menu" }))
  expect(
    (await screen.findAllByRole("menuitem")).map((item) => item.textContent)
  ).toEqual([
    en.actions.newSession,
    en.actions.searchConversation,
    en.actions.rename,
    en.actions.pinSession,
    en.actions.archiveSession,
    en.actions.copySessionLink,
    en.actions.deleteSession,
  ])
  await user.click(
    screen.getByRole("menuitem", { name: en.actions.pinSession })
  )
  expect(onTogglePin).toHaveBeenCalledWith(session)
})
