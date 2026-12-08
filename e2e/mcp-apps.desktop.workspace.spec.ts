import { expect, test, type FrameLocator, type Locator } from "./test"

const ready = (page: import("./test").Page) =>
  expect(
    page.getByRole("complementary", { name: "Agent details" })
  ).toBeVisible()

test("an MCP App renders through the double frame on its sandbox origin, talks to the host, enters full screen and returns inline three ways, and cannot leave its sandbox", async ({
  page,
}) => {
  const reached: string[] = []
  page.on("request", (request) => {
    if (new URL(request.url()).hostname === "files.invalid")
      reached.push(request.url())
  })
  await page.goto("/en/agent-aster/thread-aster-market")
  await ready(page)
  await page
    .getByRole("textbox", { name: "Message input" })
    .fill("Show me the mcp app")
  await page.getByRole("button", { name: "Send message" }).click()
  // The sandbox proxy is the outer frame; the App document is its only child.
  const sandbox = page.locator('iframe[aria-label="show_launch_board app"]')
  const app = page
    .frameLocator('iframe[aria-label="show_launch_board app"]')
    .frameLocator("iframe")
  const close = page.getByRole("button", { name: "Exit full screen" })

  await expect(app.getByRole("heading", { name: "Launch board" })).toBeVisible()
  // On the sandbox origin the view keeps its own storage, and the sandbox page
  // it shares that origin with reaches no host the view never declared.
  await expect(app.getByText("Storage: kept")).toBeVisible()
  await expect(app.getByText("Network: refused")).toBeVisible()
  await expect(app.getByText('{"board":"launch"}')).toBeVisible()
  await expect(app.getByText("3 of 5 launch tasks are done.")).toBeVisible()
  await expect(app.getByText("Display mode: inline")).toBeVisible()

  await app.getByRole("button", { name: "Refresh board" }).click()
  const refreshed = app.getByText("Board refreshed (1): 4 of 5 done.")
  await expect(refreshed).toBeVisible()

  await app.getByRole("button", { name: "Fullscreen" }).click()
  await expect(close).toBeVisible()
  await expect(app.getByText("Display mode: fullscreen")).toBeVisible()
  await close.click()
  await expect(close).toBeHidden()
  await expect(app.getByText("Display mode: inline")).toBeVisible()

  await app.getByRole("button", { name: "Fullscreen" }).click()
  await close.focus()
  await page.keyboard.press("Escape")
  await expect(close).toBeHidden()
  await expect(app.getByText("Display mode: inline")).toBeVisible()

  await app.getByRole("button", { name: "Fullscreen" }).click()
  await expect(close).toBeVisible()
  await app.getByRole("button", { name: "Inline view" }).click()
  await expect(close).toBeHidden()
  // The frame kept its document across every change: the App still holds
  // what it showed before the first full screen.
  await expect(refreshed).toBeVisible()

  await app.getByRole("button", { name: "Ask for a summary" }).click()
  await expect(app.getByText("Message sent")).toBeVisible()
  await expect(
    page.getByText("Summarize the launch board", { exact: true })
  ).toBeVisible()

  // The page frames only its sandbox origin, so taking the sandbox frame to
  // another address is refused, and the view, its page gone, is dropped.
  const refused = page.waitForEvent("console", (message) =>
    message.text().startsWith("Framing 'https://files.invalid/' violates")
  )
  await app.getByRole("button", { name: "Leave the sandbox" }).click()
  await refused
  await expect(page.getByText("The app could not be shown.")).toBeVisible()
  await expect(sandbox).toHaveCount(0)
  expect(reached).toEqual([])
})

/** Sends a message and waits for its run to finish. */
const send = async (page: import("./test").Page, text: string) => {
  await page.getByRole("textbox", { name: "Message input" }).fill(text)
  await page.getByRole("button", { name: "Send message" }).click()
  await expect(page.getByRole("button", { name: "Stop response" })).toBeHidden({
    timeout: 10_000,
  })
}

/**
 * The artifact view frame is the inner frame inside the sandbox proxy. The
 * message's frame is named for its file, and comes before the side panel's.
 */
const artifactFrame = (page: import("./test").Page, filename: string) =>
  page
    .locator(`iframe[aria-label="${filename}"]`)
    .first()
    .contentFrame()
    .locator("iframe")
    .contentFrame()

/** The view inside the side panel named for `filename`. */
const panelView = (page: import("./test").Page, filename: string) =>
  page
    .getByRole("complementary", { name: filename })
    .locator("iframe")
    .first()
    .contentFrame()
    .locator("iframe")
    .contentFrame()

/** Selects `part` of the first text in `element` that holds it, as a drag would. */
const selectPart = (element: Element, part: string) => {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const at = node.textContent?.indexOf(part) ?? -1
    if (at < 0) continue
    const range = document.createRange()
    range.setStart(node, at)
    range.setEnd(node, at + part.length)
    const selection = getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
    return
  }
  throw new Error(`No text holds ${part}`)
}

/** Comments on what is selected in `view` with `text`. */
const comment = async (view: FrameLocator, text: string) => {
  await view
    .getByRole("button", { name: "Comment on the selected text" })
    .click()
  await view.getByRole("textbox", { name: "Comment for the Agent" }).fill(text)
  await view.getByRole("button", { name: "Add comment" }).click()
}

/**
 * Edits `part` of `block` in `view`, which opens the passage's block in place,
 * a paragraph, a table cell or a list item, to read `typed`; Enter finishes it.
 */
const edit = async (
  page: import("./test").Page,
  view: FrameLocator,
  block: Locator,
  part: string,
  typed: string
) => {
  await block.evaluate(selectPart, part)
  await view
    .getByRole("button", { name: "Edit the passage that holds the selection" })
    .click()
  await expect(view.getByRole("toolbar", { name: "Formatting" })).toBeVisible()
  await page.keyboard.type(typed)
  await page.keyboard.press("Enter")
  await expect(view.getByRole("toolbar", { name: "Formatting" })).toBeHidden()
}

/** The message a view's send opened with `opener`, once it shows. */
const sent = async (
  page: import("./test").Page,
  view: FrameLocator,
  send: string,
  opener: string
) => {
  await view.getByRole("button", { name: send }).click()
  const line = page.getByText(opener, { exact: true })
  await expect(line).toBeVisible()
  return line.locator("xpath=..")
}

test("the artifact view shows report.pdf as a card that downloads, opens the side panel, goes full screen, and takes a comment named by its page", async ({
  page,
}) => {
  await page.goto("/en/agent-aster/thread-aster-market")
  await ready(page)

  await send(page, "Publish an artifact")
  const pdfFrame = artifactFrame(page, "report.pdf")
  // In its message the PDF is a card, without its pages.
  const card = pdfFrame.getByRole("button", { name: "View report.pdf" })
  await expect(card).toBeVisible()
  await expect(
    pdfFrame.getByText("Synthetic fixture file for AOS UI.")
  ).toHaveCount(0)

  // --- download ---
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    pdfFrame.getByRole("button", { name: "Download" }).click(),
  ])
  expect(download.suggestedFilename()).toBe("report.pdf")

  // --- pip ---
  await card.click()
  // The side panel, named for the file, renders the PDF's pages, while the
  // message keeps its card.
  const panel = page.getByRole("complementary", { name: "report.pdf" })
  const panelFrame = panelView(page, "report.pdf")
  await expect(
    panelFrame.getByText("Synthetic fixture file for AOS UI.")
  ).toBeVisible()
  await expect(card).toBeVisible()

  // Escape in the panel's view returns focus to the message's card.
  await panelFrame.getByRole("region", { name: "PDF preview" }).press("Escape")
  await expect(panel).toBeHidden()
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          document.activeElement?.querySelector(
            'iframe[aria-label="report.pdf"]'
          ) != null
      )
    )
    .toBe(true)

  // Open pip again and close with the panel's close button.
  await card.click()
  await panel.getByRole("button", { name: "Return to the message" }).click()
  await expect(panel).toBeHidden()

  // --- full screen ---
  // The view grows over the page under a header named for its file and
  // previews the PDF whole; the header's close control takes focus, and Esc
  // returns the view to its message.
  await pdfFrame.getByRole("button", { name: "Full screen" }).click()
  const exit = page.getByRole("button", { name: "Exit full screen" })
  await expect(exit).toBeFocused()
  await expect(page.getByRole("heading", { name: "report.pdf" })).toBeVisible()
  await expect(
    pdfFrame.getByText("Synthetic fixture file for AOS UI.")
  ).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(exit).toBeHidden()
  await expect(card).toBeVisible()

  // --- comment ---
  // A PDF takes a comment on its page, never an edit.
  await card.click()
  await panelFrame
    .getByText("Synthetic fixture file for AOS UI.")
    .evaluate(selectPart, "Synthetic fixture file")
  await expect(
    panelFrame.getByRole("button", { name: "Comment on the selected text" })
  ).toBeVisible()
  await expect(
    panelFrame.getByRole("button", {
      name: "Edit the passage that holds the selection",
    })
  ).toHaveCount(0)
  await comment(panelFrame, "Cite where this came from")
  await expect(
    await sent(page, panelFrame, "Send 1 comment", "Comments on report.pdf")
  ).toContainText(
    'c1 · page 1 "Synthetic fixture file" — Cite where this came from'
  )
})

test("the narrowest desktop window opens an artifact in the side panel beside a usable conversation", async ({
  page,
}) => {
  // 64rem of workspace inside the 1rem desktop gutters: the smallest window
  // the desktop layout takes.
  await page.setViewportSize({ width: 1056, height: 1000 })
  await page.goto("/en/agent-aster/thread-aster-market")
  await ready(page)

  await send(page, "Publish an artifact")
  await artifactFrame(page, "report.pdf")
    .getByRole("button", { name: "View report.pdf" })
    .click()
  await expect(
    panelView(page, "report.pdf").getByText(
      "Synthetic fixture file for AOS UI."
    )
  ).toBeVisible()
  await expect(
    page.getByRole("textbox", { name: "Message input" })
  ).toBeEditable()
})

test("the artifact view shows preview.png alone in its message", async ({
  page,
}) => {
  await page.goto("/en/agent-aster/thread-aster-market")
  await ready(page)

  await send(page, "Show a png artifact")
  const pngFrame = artifactFrame(page, "preview.png")
  // In its message the image shows alone, and opens the side panel.
  // A broken image would show its file card in its place.
  await expect(pngFrame.getByAltText("preview.png")).toBeVisible()
  await expect(pngFrame.getByRole("button", { name: "Download" })).toHaveCount(
    0
  )
})

test("the artifact view reads crm-pipeline.xlsx in its worker and shows its sheet as a grid in the side panel, whose cell takes an edit named by its sheet and address", async ({
  page,
}) => {
  await page.goto("/en/agent-aster/thread-aster-market")
  await ready(page)

  await send(page, "Show a spreadsheet artifact")
  await artifactFrame(page, "crm-pipeline.xlsx")
    .getByRole("button", { name: "View crm-pipeline.xlsx" })
    .click()
  // The sheet worker starts from the server's script inside the sandbox and
  // answers with the cells as Excel shows them.
  const view = panelView(page, "crm-pipeline.xlsx")
  const grid = view.getByRole("region", { name: "crm-pipeline.xlsx: Leads" })
  await expect(
    grid.getByRole("cell", { name: "Northwind Traders" })
  ).toBeVisible()
  await expect(grid.getByRole("cell", { name: "2026-11-14" })).toBeVisible()

  await edit(
    page,
    view,
    grid
      .getByRole("row", { name: /Northwind Traders/u })
      .getByRole("cell", { name: "40", exact: true }),
    "40",
    "45"
  )
  await expect(
    await sent(page, view, "Send 1 edit", "Edits on crm-pipeline.xlsx")
  ).toContainText('e1 · Leads!F2 "40" → "45"')
})

test("the artifact view draws sales-proposal.docx as pages in a frame that runs no script of the document's own and never leaves it, whose paragraph takes an edit in place", async ({
  page,
}) => {
  await page.goto("/en/agent-aster/thread-aster-market")
  await ready(page)

  await send(page, "Show a word document artifact")
  await artifactFrame(page, "sales-proposal.docx")
    .getByRole("button", { name: "View sales-proposal.docx" })
    .click()
  const view = panelView(page, "sales-proposal.docx")
  const word = view.frameLocator('iframe[title="Word document"]')
  await expect(word.getByText("Sales proposal")).toBeVisible()
  // The picture arrives as a data: address, the only one the view allows.
  await expect
    .poll(() =>
      word
        .getByRole("img")
        .first()
        .evaluate(
          (image: HTMLImageElement) => image.complete && image.naturalWidth > 0
        )
    )
    .toBe(true)
  // The embedded HTML part is never drawn, so its script never runs.
  await expect(word.getByText("embedded part")).toHaveCount(0)
  await expect(word.locator("iframe")).toHaveCount(0)

  // Its https link opens in a new tab, kept off the network here.
  await page
    .context()
    .route("https://example.invalid/**", (route) => route.fulfill())
  const opened = page.waitForEvent("popup")
  await word.getByRole("link", { name: "Read the pricing page" }).click()
  await expect(await opened).toHaveURL("https://example.invalid/pricing")
  // A link that is not https leaves the document in place.
  await word.getByRole("link", { name: "Run the macro" }).click()
  await expect(word.getByText("Sales proposal")).toBeVisible()
  // The policy runs only the frame's own scripts, so a script that reaches the
  // drawn page is refused.
  const refused = page.waitForEvent("console", (message) =>
    message.text().startsWith("Executing inline script violates")
  )
  await word.locator("body").evaluate((body) => {
    const script = document.createElement("script")
    script.textContent = "document.body.append('script ran')"
    body.append(script)
  })
  await refused
  await expect(word.getByText("script ran")).toHaveCount(0)

  // A paragraph is edited in place inside the document's own frame.
  await edit(
    page,
    view,
    word.locator("p", { hasText: "Payment is due within 30 days." }),
    "30",
    "45"
  )
  await expect(
    await sent(page, view, "Send 1 edit", "Edits on sales-proposal.docx")
  ).toContainText(
    'e1 · "Payment is due within 30 days." → "Payment is due within 45 days."'
  )
})

test("the artifact view runs test.html sandboxed with storage, opening its link in a new tab and refusing its fetch and its navigation", async ({
  page,
}) => {
  await page.goto("/en/agent-aster/thread-aster-market")
  await ready(page)

  await send(page, "Show an html artifact")
  // In its message the HTML is a card; the side panel runs its scripts in a
  // sandboxed iframe whose policy refuses the fetch the fixture tries.
  const reached: string[] = []
  page.on("request", (request) => {
    if (new URL(request.url()).hostname === "files.invalid")
      reached.push(request.url())
  })
  await artifactFrame(page, "test.html")
    .getByRole("button", { name: "View test.html" })
    .click()
  const htmlView = panelView(page, "test.html")
  const htmlInner = htmlView.frameLocator('iframe[title="HTML preview"]')
  // The file reads its storage before it says its scripts are on.
  await expect(htmlInner.getByText("scripts are on")).toBeVisible()
  await expect(htmlInner.getByText("fetch blocked")).toBeVisible()
  await expect(htmlInner.getByText("fetch allowed")).toBeHidden()
  // Its https link opens in a new tab, kept off the network here.
  await page
    .context()
    .route("https://example.invalid/**", (route) => route.fulfill())
  const opened = page.waitForEvent("popup")
  await htmlInner.getByRole("link", { name: "Open the report" }).click()
  await expect(await opened).toHaveURL("https://example.invalid/report")
  // The file may try to take its frame to another page, by script or by a
  // refresh; the view's frame-src refuses the load, the page stays where it
  // was, and the Preview tab shows the file again.
  const pageUrl = page.url()
  for (const leave of ["Leave by script", "Leave by refresh"]) {
    const refused = page.waitForEvent("console", (message) =>
      message.text().startsWith("Framing 'https://files.invalid/' violates")
    )
    await htmlInner.getByRole("button", { name: leave }).click()
    await refused
    expect(page.url()).toBe(pageUrl)
    await htmlView.getByRole("tab", { name: "Source" }).click()
    await htmlView.getByRole("tab", { name: "Preview" }).click()
    await expect(htmlInner.getByText("scripts are on")).toBeVisible()
  }
  expect(reached).toEqual([])
})

test("the artifact view comments on a Markdown passage widened to whole words, edits a paragraph, a table cell and a list item in place, and sends them as one message", async ({
  page,
}) => {
  await page.goto("/en/agent-aster/thread-aster-market")
  await ready(page)

  await send(page, "Show the markdown artifact")
  await artifactFrame(page, "enterprise-ai-brief.md")
    .getByRole("button", { name: "View enterprise-ai-brief.md" })
    .click()
  const view = panelView(page, "enterprise-ai-brief.md")
  await expect(view.getByText("Select text to comment or edit")).toBeVisible()
  const paragraph = view.locator("p", { hasText: "Investment is moving" })

  // A selection inside a word quotes the whole word.
  await paragraph.evaluate(selectPart, "ilot")
  await view
    .getByRole("button", { name: "Comment on the selected text" })
    .click()
  await expect(view.getByText("“pilots”")).toBeVisible()
  await view
    .getByRole("textbox", { name: "Comment for the Agent" })
    .fill("Name the two pilots")
  await view.getByRole("button", { name: "Add comment" }).click()

  await edit(page, view, paragraph, "12%", "9%")
  await edit(page, view, view.getByRole("cell", { name: "$40" }), "40", "45")
  await edit(
    page,
    view,
    view.getByRole("listitem").filter({ hasText: "onboarding credit" }),
    "annual",
    "yearly"
  )

  // Code takes a comment, never an edit.
  await view.locator("pre").evaluate(selectPart, "governedGrowth")
  await expect(
    view.getByRole("button", { name: "Comment on the selected text" })
  ).toBeVisible()
  await expect(
    view.getByRole("button", {
      name: "Edit the passage that holds the selection",
    })
  ).toHaveCount(0)

  // A selection across two cells stops at its own cell.
  await view.getByRole("row", { name: /Basic/u }).evaluate((row) => {
    const [plan, seats] = row.querySelectorAll("td")
    const range = document.createRange()
    range.setStart(plan!.firstChild!, 0)
    range.setEnd(seats!.firstChild!, 2)
    getSelection()!.removeAllRanges()
    getSelection()!.addRange(range)
  })
  await expect(
    view.getByRole("button", { name: "Comment on the selected text" })
  ).toBeVisible()
  await comment(view, "Check the seat count")

  // The message's opening line, and the message it opens.
  const opener = page.getByText(
    /^Comments and edits on enterprise-ai-brief\.md$/u
  )
  const message = opener.locator("xpath=..")
  await expect(opener).toHaveCount(0)
  await view
    .getByRole("button", { name: "Send 2 comments and 3 edits" })
    .click()
  await expect(opener).toBeVisible()
  await expect(message).toContainText('"pilots" — Name the two pilots')
  await expect(message).toContainText("12% uplift")
  await expect(message).toContainText("→")
  await expect(message).toContainText("9% uplift")
  await expect(message).toContainText("$45")
  await expect(message).toContainText("yearly plans")
  await expect(message).toContainText('"Basic" — Check the seat count')
  // What was sent no longer waits.
  await expect(view.getByRole("button", { name: /^Send / })).toHaveCount(0)
})

test("the artifact view comments on a slide of a deck that runs its own scripts, in its Review tab, through the frame's relay", async ({
  page,
}) => {
  await page.goto("/en/agent-aster/thread-aster-market")
  await ready(page)

  await send(page, "Show the presentation artifact")
  await artifactFrame(page, "lumen-q1-plan.html")
    .getByRole("button", { name: "View lumen-q1-plan.html" })
    .click()
  const view = panelView(page, "lumen-q1-plan.html")
  // The deck's own scripts keep Preview's clicks; the layer is on Review.
  await view.getByRole("tab", { name: /^Review/u }).click()
  await expect(view.getByText("Slide 1 of 4")).toBeVisible()
  const deck = view.frameLocator('iframe[title="HTML preview"]')
  await deck
    .locator("p", { hasText: "small-team launch" })
    .evaluate(selectPart, "small-team launch")
  await comment(view, "Name the month it starts")
  await expect(
    await sent(page, view, "Send 1 comment", "Comments on lumen-q1-plan.html")
  ).toContainText('c1 · "small-team launch" — Name the month it starts')
})
