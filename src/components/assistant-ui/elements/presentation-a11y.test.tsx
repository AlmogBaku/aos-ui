import { cleanup, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it, vi } from "vitest"

import { ToolUiLocaleProvider } from "@/components/tool-ui"
import { Collapsible } from "@/components/ui/collapsible"

import { ImageContentFilterError, ImageGenerating, ImageZoom } from "./image"
import { CodeHeader } from "./markdown-text"
import { ReasoningTrigger } from "./reasoning"
import { ToolGroupTrigger } from "./tool-group.aui"

afterEach(cleanup)

describe("localized conversation presentation", () => {
  it("localizes tool-group and reasoning disclosures without changing numeric content", () => {
    render(
      <ToolUiLocaleProvider locale="he">
        <Collapsible>
          <ToolGroupTrigger count={2} active />
        </Collapsible>
        <Collapsible>
          <ReasoningTrigger duration={7} active />
        </Collapsible>
      </ToolUiLocaleProvider>
    )

    expect(screen.getByRole("button", { name: "2 קריאות לכלים" })).toBeVisible()
    expect(screen.getByRole("button", { name: "חשיבה (7 שנ׳)" })).toBeVisible()
  })

  it("localizes image generation states", () => {
    render(
      <ToolUiLocaleProvider locale="he">
        <ImageGenerating />
        <ImageContentFilterError />
      </ToolUiLocaleProvider>
    )

    expect(screen.getByRole("status")).toHaveTextContent("התמונה נוצרת…")
    expect(screen.getByText("לא ניתן ליצור את התמונה")).toBeVisible()
  })

  it("localizes markdown code copy feedback", async () => {
    vi.stubGlobal("isSecureContext", true)
    const user = userEvent.setup()
    render(
      <ToolUiLocaleProvider locale="he">
        <CodeHeader language="ts" code="const answer = 42" />
      </ToolUiLocaleProvider>
    )

    const copy = screen.getByRole("button", { name: "העתקת קוד" })
    await user.click(copy)
    expect(await screen.findByRole("button", { name: "הועתק" })).toBeVisible()
    vi.unstubAllGlobals()
  })
})

describe("image zoom accessibility", () => {
  it("uses a native button and managed dialog with localized focus restoration", async () => {
    const user = userEvent.setup()
    render(
      <ToolUiLocaleProvider locale="he">
        <ImageZoom src="data:image/png;base64,AA==" alt="Provider alt text">
          <span>Provider image</span>
        </ImageZoom>
      </ToolUiLocaleProvider>
    )

    const trigger = screen.getByRole("button", { name: "הגדלת התמונה" })
    expect(trigger.tagName).toBe("BUTTON")
    trigger.focus()
    await user.keyboard(" ")

    const dialog = await screen.findByRole("dialog", {
      name: "תצוגת תמונה מוגדלת",
    })
    expect(dialog).toBeVisible()
    expect(screen.getByAltText("Provider alt text")).toBeVisible()

    await user.click(screen.getByRole("button", { name: "סגירת התמונה" }))
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    expect(trigger).toHaveFocus()
  })
})
