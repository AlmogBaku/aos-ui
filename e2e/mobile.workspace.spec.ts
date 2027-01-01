import { expect, test, type Page } from "./test"
import { exerciseAgentManagement } from "./agent-management"
import { exerciseMessageActions } from "./message-actions"
import { exerciseSessionActions } from "./session-actions"
import { exerciseSessionTabs } from "./session-tabs"
import { holdsFocus } from "./support/focus"

test("mobile Session tabs and identity in en", async ({ page }) => {
  await exerciseSessionTabs(page, true)
})
test("mobile Session rows rename, pin, and list archived in en", async ({
  page,
}) => {
  await exerciseSessionActions(page, true)
})
test("mobile message menu opens by long press in en", async ({ page }) => {
  await exerciseMessageActions(page, true)
})
test("mobile Manage Agents opens from the drawer and returns focus to it", async ({
  page,
}) => {
  await exerciseAgentManagement(page)
})

/**
 * A finger dragged across the screen, through CDP: Chromium delivers touch
 * events only from its own input pipeline. `whileHeld` runs before the lift.
 */
async function swipe(
  page: Page,
  y: number,
  fromX: number,
  toX: number,
  whileHeld: () => Promise<void> = async () => {}
) {
  const session = await page.context().newCDPSession(page)
  const touch = (type: "touchStart" | "touchMove" | "touchEnd", x: number) =>
    session.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: type === "touchEnd" ? [] : [{ x, y }],
    })
  await touch("touchStart", fromX)
  for (let step = 1; step <= 8; step += 1)
    await touch("touchMove", fromX + ((toX - fromX) * step) / 8)
  await whileHeld()
  await touch("touchEnd", toX)
  await session.detach()
}

for (const [locale, agents] of [
  ["en", "Agents"],
  ["he", "סוכנים"],
] as const) {
  test(`mobile Agents drawer follows a swipe off the conversation and back in ${locale}`, async ({
    page,
  }) => {
    await page.goto(`/${locale}/agent-aster/thread-aster-market`)
    await expect(page.getByRole("group", { name: /^Aster,/ })).toBeVisible()
    const { width, height } = page.viewportSize()!
    // The inline-start edge is the left one in LTR and the right one in RTL.
    const edge = locale === "he" ? width - 2 : 2
    const inward = locale === "he" ? -1 : 1
    const drawer = page.getByRole("dialog", { name: agents })

    // Toward the start there is nothing to go to.
    await swipe(page, height / 2, edge + inward * 300, edge + inward * 60)
    await expect(drawer).toHaveCount(0)

    // The drawer is out with the finger, before it lifts, and stays open.
    await swipe(page, height / 2, edge + inward * 60, edge + inward * 300, () =>
      expect(drawer).toBeVisible()
    )
    await expect(drawer).toBeVisible()

    // And the other way, the conversation comes back.
    await swipe(page, height / 2, edge + inward * 340, edge + inward * 60)
    await expect(drawer).toHaveCount(0)
  })
}

test("mobile Activity over a conversation answers a tap and leaves by a swipe", async ({
  page,
}) => {
  await page.goto("/en/agent-aster/thread-aster-market")
  const { height } = page.viewportSize()!
  const activity = page.getByRole("dialog", { name: "Activity" })
  const bell = page.getByRole("button", { name: /^Activity/ })
  await bell.tap()

  // A finger that only taps must not read as one that drags the page.
  await activity.getByRole("button", { name: "Notification settings" }).tap()
  await activity.getByRole("button", { name: "Back to Activity" }).tap()

  // Let go short of a third it stays; past it, it goes.
  await swipe(page, height * 0.8, 60, 120, () => page.waitForTimeout(150))
  await expect(activity).toBeVisible()
  await expect(bell).toBeHidden()
  await swipe(page, height * 0.8, 60, 340)
  await expect(activity).toHaveCount(0)
  await expect(bell).toBeVisible()
})

/** F6 lands on the transcript: inside the conversation, short of the composer. */
async function expectTranscriptFocus(page: Page) {
  const conversation = page.getByRole("main", { name: "Conversation" })
  await expect.poll(() => holdsFocus(conversation)).toBe(true)
  await expect(
    page.getByRole("textbox", { name: "Message input" })
  ).not.toBeFocused()
}

test("expanded reasoning remains independently scrollable", async ({
  page,
}) => {
  await page.goto("/en/agent-aster/thread-aster-market")
  // At 200% text scale the reasoning outgrows its capped panel.
  await page.locator("html").evaluate((element) => {
    element.style.fontSize = "200%"
  })

  // A settled turn folds the work it did, so its reasoning opens from there.
  await page
    .getByRole("button", { name: /^Worked/ })
    .first()
    .click()
  await page.getByRole("button", { name: "Reasoning" }).first().click()
  const reasoning = page.getByText(/^I’ll inspect the planning dataset/).first()
  await expect(reasoning).toBeVisible()

  /** The reasoning's own scroller and the thread's, innermost first. */
  const scrollers = (scroll: boolean) =>
    reasoning.evaluate((text, scroll) => {
      const found: HTMLElement[] = []
      for (
        let node = text.parentElement;
        node && found.length < 2;
        node = node.parentElement
      ) {
        if (/auto|scroll/.test(getComputedStyle(node).overflowY))
          found.push(node)
      }
      if (scroll && found[0]) found[0].scrollTop = found[0].scrollHeight
      return found.map((node) => node.scrollTop)
    }, scroll)

  // Opening the reasoning grows the thread, which follows its end for a
  // moment; measure the thread once it holds still.
  let threadScrollTop = Number.NaN
  await expect
    .poll(async () => {
      const [, now] = await scrollers(false)
      const settled = now === threadScrollTop
      threadScrollTop = now
      return settled
    })
    .toBe(true)
  await scrollers(true)
  await expect.poll(async () => (await scrollers(false))[0]).toBeGreaterThan(0)
  await expect
    .poll(async () => (await scrollers(false))[1])
    .toBe(threadScrollTop)
})

test("mobile F6 skips CSS-hidden Agents and inspector panes", async ({
  page,
}) => {
  await page.goto("/en/agent-aster/thread-aster-market")
  await expect(page.getByRole("tablist")).toBeHidden()
  await expect(page.getByRole("complementary", { name: "Agents" })).toBeHidden()
  await expect(
    page.getByRole("complementary", { name: "Agent details" })
  ).toBeHidden()

  const input = page.getByRole("textbox", { name: "Message input" })
  await page.getByRole("button", { name: "Back to Agents" }).focus()
  await page.keyboard.press("F6")
  await expectTranscriptFocus(page)
  await page.keyboard.press("F6")
  await expect(input).toBeFocused()
  await page.keyboard.press("F6")
  await expectTranscriptFocus(page)
})

test("mobile Return inserts a newline until Send is tapped", async ({
  page,
}) => {
  await page.goto("/en/agent-aster/thread-aster-market")
  const input = page.getByRole("textbox", { name: "Message input" })

  await input.focus()
  await page.keyboard.type("First line")
  await page.keyboard.press("Enter")
  await page.keyboard.type("Second line")

  await expect(input).toHaveValue("First line\nSecond line")
  await page.getByRole("button", { name: "Send message" }).click()
  await expect(input).toHaveValue("")
  await expect(
    page.getByText("First line\nSecond line", { exact: true })
  ).toBeVisible()
})

test("F6 reaches the remounted composer after a question resolves", async ({
  page,
}) => {
  await page.goto("/en/agent-aster/thread-aster-market")
  const input = page.getByRole("textbox", { name: "Message input" })
  await input.focus()
  await page.keyboard.type("Ask me a question")
  await page.getByRole("button", { name: "Send message" }).click()

  const questionComposer = page.getByRole("region", { name: "Questions" })
  await expect(questionComposer).toBeVisible()

  const option = questionComposer.getByRole("option", { name: "Product team" })
  await option.focus()
  await page.keyboard.press("Space")
  await questionComposer.getByRole("button", { name: "Send answer" }).click()

  await expect(questionComposer).not.toBeVisible()
  await expect(input).toBeVisible()

  await page.getByRole("button", { name: "Back to Agents" }).focus()
  await page.keyboard.press("F6")
  await page.keyboard.press("F6")
  await expect(input).toBeFocused()
})
