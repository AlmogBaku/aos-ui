import {
  expect,
  test as base,
  type ConsoleMessage,
  type FrameLocator,
  type Locator,
  type Page,
} from "@playwright/test"

type BrowserErrorGuard = {
  assertNoBrowserErrors: void
}

function describeConsoleError(message: ConsoleMessage) {
  const location = message.location()
  const source = location.url
    ? ` (${location.url}:${location.lineNumber}:${location.columnNumber})`
    : ""
  return `${message.text()}${source}`
}

function isExpectedConsoleError(message: string) {
  return (
    message.includes("net::ERR_NETWORK_CHANGED") ||
    (message.includes("Failed to fetch dynamically imported module") &&
      message.includes("127.0.0.1")) ||
    // The artifact view's HTML fixture tries a fetch its policy refuses;
    // Chrome reports the refusal as console errors, which is the expected
    // behavior.
    message.includes("https://files.invalid/") ||
    // The script the Word test adds to the drawn page, which the Word frame's
    // nonce policy, the only one in the app, refuses.
    message.startsWith(
      "Executing inline script violates the following Content Security Policy directive 'script-src 'nonce-"
    )
  )
}

function watchBrowserErrors(page: Page) {
  const errors: string[] = []

  page.on("console", (message) => {
    const error = describeConsoleError(message)
    if (message.type() === "error" && !isExpectedConsoleError(error)) {
      errors.push(error)
    }
  })
  page.on("pageerror", (error) => {
    const message = error.stack ?? error.message
    if (!isExpectedConsoleError(message)) errors.push(message)
  })

  return errors
}

export const test = base.extend<BrowserErrorGuard>({
  assertNoBrowserErrors: [
    async ({ page }, use) => {
      const errors = watchBrowserErrors(page)
      await use()
      expect(errors, "unexpected browser errors").toEqual([])
    },
    { auto: true },
  ],
})

export { expect }
export type { FrameLocator, Locator, Page }
