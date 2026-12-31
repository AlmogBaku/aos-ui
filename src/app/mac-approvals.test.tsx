import { act, cleanup, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, expect, it, vi } from "vitest"

import type { ShellMacQuestion, ShellPairedMac } from "@/host"
import { fakeShell, shellStatus } from "@/host/fake-shell.test-helpers"
import { createAppHost, setHostForTesting } from "@/host/host"
import { SHELL_COMMANDS } from "@/host/shell-contract"
import { en } from "@/lib/i18n/dictionaries/en"

import { MacApprovals, PairedMacs } from "./mac-approvals"

const copy = en.nativeApp.approvals
const asked: ShellMacQuestion = {
  macId: "mac-1",
  mac: "Studio",
  id: "question-1",
  agent: "Research",
  hours: 4,
  locked: false,
}

afterEach(() => {
  cleanup()
  setHostForTesting(undefined)
})

function iphone(macQuestions: ShellMacQuestion[]) {
  const shell = fakeShell({ macQuestions })
  setHostForTesting(createAppHost(shell.bridge, shellStatus({ os: "ios" })))
  render(
    <MacApprovals locale="en" dictionary={en} interval={10} doneFor={50} />
  )
  const sent = (command: string) =>
    shell.calls.filter((call) => call.command === command)
  return { shell, sent }
}
const press = (name: string) =>
  userEvent.setup().click(screen.getByRole("button", { name }))

it("asks about a waiting agent, and sends the answer once", async () => {
  const { sent } = iphone([asked])
  expect(
    await screen.findByRole("alertdialog", { name: "Let Research use Studio?" })
  ).toHaveTextContent("4 hours")
  await press(copy.allow)
  expect(sent(SHELL_COMMANDS.approvalsAnswer)).toEqual([
    expect.objectContaining({ args: { question: "question-1", yes: true } }),
  ])
  expect(
    screen.getByRole("alertdialog", { name: "Research can use Studio" })
  ).toBeVisible()
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull())
})

it("offers only a no while the Mac is locked", async () => {
  iphone([{ ...asked, locked: true }])
  expect(await screen.findByRole("alert")).toHaveTextContent(copy.locked)
  expect(screen.getByRole("button", { name: copy.allow })).toBeDisabled()
  expect(screen.getByRole("button", { name: copy.deny })).toBeEnabled()
})

it("pairs with a scanned Mac only once the person confirms", async () => {
  const { shell, sent } = iphone([])
  const link = "aos://pair-mac/?name=Studio&url=http://studio.ts.net&code=A"
  act(() => void shell.openLink("aos:/coder/session-1", link))
  await screen.findByRole("alertdialog", { name: "Pair with Studio?" })
  expect(sent(SHELL_COMMANDS.approvalsPair)).toEqual([])
  await press(copy.pair)
  expect(sent(SHELL_COMMANDS.approvalsPair)).toEqual([
    expect.objectContaining({ args: { link } }),
  ])
  expect(
    await screen.findByRole("alertdialog", { name: "Paired with Studio" })
  ).toBeVisible()
})

it.each([
  ["code", copy.pairCodeEnded],
  ["in-use", copy.pairInUse],
  ["the Mac did not answer", copy.pairFailed.replace("{mac}", "Studio")],
])("says why it could not pair: %s", async (macRefuses, said) => {
  const shell = fakeShell({ macRefuses })
  setHostForTesting(createAppHost(shell.bridge, shellStatus({ os: "ios" })))
  render(<MacApprovals locale="en" dictionary={en} />)
  const link = "aos://pair-mac/?name=Studio&url=http://studio.ts.net&code=A"
  act(() => void shell.openLink(link))
  await screen.findByRole("alertdialog", { name: "Pair with Studio?" })
  await press(copy.pair)
  expect(await screen.findByRole("alert")).toHaveTextContent(said)
})

it("says in Settings when a Mac no longer knows this iPhone", async () => {
  const shell = fakeShell()
  const host = createAppHost(shell.bridge, shellStatus({ os: "ios" }))
  const macs = vi.fn(async () => [] as ShellPairedMac[])
  render(
    <PairedMacs
      approvals={{ ...host.approvals!, macs }}
      dictionary={en}
      group={({ children }) => children}
    />
  )
  expect(await screen.findByText(copy.noMac)).toBeVisible()
  macs.mockResolvedValue([{ id: "mac-1", name: "Studio", state: "removed" }])
  expect(
    await screen.findByText(copy.macState.removed, {}, { timeout: 3500 })
  ).toBeVisible()
})
