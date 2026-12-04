import { render, screen } from "@testing-library/react"
import { describe, expect, it } from "vitest"

import { File } from "./file"

describe("File", () => {
  // A file a user message attached, live or from history, is a link to bytes
  // the gateway keeps to itself: the chip names the file and fetches nothing.
  it("names a file held behind an attachment link and offers no download", () => {
    render(
      <File
        type="file"
        data="hgw-attachment:att-9"
        filename="brief.pdf"
        mimeType="application/pdf"
        status={{ type: "complete" }}
      />
    )

    expect(screen.getByText("brief.pdf")).toBeVisible()
    expect(screen.queryByRole("link")).toBeNull()
  })
})
