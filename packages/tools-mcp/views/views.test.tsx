import type { McpUiHostContext } from "@modelcontextprotocol/ext-apps"
import {
  ProtocolError,
  ProtocolErrorCode,
  type ReadResourceResult,
} from "@modelcontextprotocol/client"
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import type { PDFDocumentProxy } from "pdfjs-dist"
import { bundledLanguagesInfo } from "shiki/langs"
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest"
import { useState } from "react"
import { utils, write, type WorkSheet } from "xlsx"

import { Code } from "./artifact/code"
import { DOCX_FAILED, docxPolicy } from "./artifact/docx-frame"
import { AGENT_STORAGE, agentStorage } from "./artifact/html-preview"
import { PREVIEW_LIMITS, knownType, textFormat } from "./artifact/file"
import { keyAction } from "./artifact/zoom"
import { PdfPages, columnOf, drawnPages } from "./artifact/pdf-preview"
import type { SheetLimits } from "./artifact/sheet-workbook"
import { ArtifactView } from "./artifact-view"
import { ChartView } from "./chart-view"
import { VIEW_LABELS, viewLocale, type ViewLocale } from "./locale"
import { MapView } from "./map-view"
import { StatsView } from "./stats-view"
import { Tabs } from "./ui/tabs"
import { presentationValue, resultValue, type ViewApp } from "./view"
import {
  render_chartSchema,
  type PresentArtifactResult,
} from "../../../shared/presentation/tools"
import {
  ARTIFACT_VIEW_HOST_META,
  DOCX_RENDERER_FILE,
  GRAMMAR_RESOURCE_URI,
  OFFICE_RESOURCE_URI,
} from "../../../shared/presentation/views"

// The sheet worker's thread hop alone: jsdom starts no worker, so the workbook
// is read here, by the same reader the worker runs.
vi.mock("./artifact/sheet-worker", async () => {
  const { readWorkbook } = await import("./artifact/sheet-workbook")
  return {
    readSheets: async (_read: unknown, file: Blob, limits: SheetLimits) =>
      readWorkbook(await file.arrayBuffer(), limits),
  }
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const chart = {
  title: "Enterprise AI spend",
  type: "line",
  xKey: "quarter",
  series: [
    { key: "total", label: "Total AI spend" },
    { key: "genai", label: "GenAI spend" },
  ],
  data: [
    { quarter: "Q4’24", total: 300, genai: 220 },
    { quarter: "Q1’25", total: 365, genai: 275 },
  ],
} as const

const map = {
  title: "Interview coverage",
  locations: [
    { id: "london", label: "London", latitude: 51.5072, longitude: -0.1276 },
    {
      id: "tel-aviv",
      label: "Tel Aviv",
      latitude: 32.0853,
      longitude: 34.7818,
    },
  ],
}

/** Shiki's own grammar for `name`, as the server serves it at `uri`. */
async function grammar(uri: string, name: string) {
  const info = bundledLanguagesInfo.find(
    ({ id, aliases }) => id === name || aliases?.includes(name)
  )
  const grammars = info ? (await info.import()).default : []
  const text = JSON.stringify(
    grammars.find((grammar) => grammar.name === name) ?? grammars.at(-1)
  )
  return { contents: [{ uri, mimeType: "application/json", text }] }
}

/** How the page answers the view's read of a file address. */
type FileReads = (uri: string) => Promise<ReadResourceResult>

/**
 * A page that grants every request a view sends it, grammars included, and
 * answers its reads of file addresses with `readFile`.
 */
function fakeApp(readFile: FileReads = async () => ({ contents: [] })) {
  return {
    readServerResource: vi.fn<ViewApp["readServerResource"]>(
      async ({ uri }): Promise<ReadResourceResult> =>
        uri.startsWith(GRAMMAR_RESOURCE_URI)
          ? grammar(
              uri,
              uri.slice(GRAMMAR_RESOURCE_URI.length, -".json".length)
            )
          : readFile(uri)
    ),
    callServerTool: vi.fn<ViewApp["callServerTool"]>(async () => ({
      content: [],
      isError: true,
    })),
    sendMessage: vi.fn<ViewApp["sendMessage"]>(async () => ({})),
    waiting: vi.fn<ViewApp["waiting"]>(async ({ items }) => ({
      items: items ?? [],
    })),
    downloadFile: vi.fn(async () => ({})),
    openLink: vi.fn(async () => ({})),
    requestDisplayMode: vi.fn(async () => ({ mode: "inline" as const })),
    fitWidth: vi.fn(),
  } satisfies ViewApp
}

function props<T>(value: T, locale: ViewLocale = "en", readFile?: FileReads) {
  return { value, locale, labels: VIEW_LABELS[locale], app: fakeApp(readFile) }
}

/** The file at `uri` as the `aos-ui` server answers its read: base64 bytes. */
function fileRead(
  uri: string,
  body: string | Uint8Array,
  mimeType = "application/octet-stream"
): ReadResourceResult {
  return {
    contents: [{ uri, mimeType, blob: Buffer.from(body).toString("base64") }],
  }
}

/** A read the server, the gateway, or the page refused, naming `reason`. */
function refusedRead(reason?: string) {
  return new ProtocolError(
    ProtocolErrorCode.InternalError,
    "The file could not be read",
    reason === undefined ? undefined : { reason }
  )
}

/** The file addresses a view read, in order, without its grammars. */
const fileReads = (app: ReturnType<typeof fakeApp>) =>
  app.readServerResource.mock.calls
    .map(([{ uri }]) => uri)
    .filter((uri) => !uri.startsWith(GRAMMAR_RESOURCE_URI))

describe("the value a view draws", () => {
  const parsedChart = render_chartSchema.parse(chart)

  it("draws a valid tool input until a valid result replaces it", () => {
    expect(presentationValue(render_chartSchema, chart, undefined)).toEqual(
      parsedChart
    )
    const retitled = { ...chart, title: "Retitled" }
    expect(
      presentationValue(render_chartSchema, chart, {
        content: [],
        structuredContent: { ok: true, value: retitled },
      })
    ).toEqual(render_chartSchema.parse(retitled))
  })

  it("falls back to the JSON a text-only result ends with", () => {
    const result = {
      content: [
        {
          type: "text" as const,
          text: `Ready.\n\nStructured fallback:\n${JSON.stringify(chart)}`,
        },
      ],
    }
    expect(resultValue(result)).toEqual(chart)
    expect(presentationValue(render_chartSchema, { bad: 1 }, result)).toEqual(
      parsedChart
    )
  })

  it("draws nothing from an invalid input and an empty result", () => {
    expect(
      presentationValue(render_chartSchema, { bad: 1 }, { content: [] })
    ).toBeUndefined()
  })

  it("reads the host's locale tag", () => {
    expect(viewLocale("he-IL")).toBe("he")
    expect(viewLocale("en-US")).toBe("en")
    expect(viewLocale(undefined)).toBe("en")
  })
})

describe("chart view", () => {
  it("keeps the data available as a table", async () => {
    render(<ChartView {...props(render_chartSchema.parse(chart))} />)
    await userEvent.click(
      screen.getByRole("button", { name: "View chart data" })
    )
    expect(
      screen.getByRole("table", { name: "Enterprise AI spend data" })
    ).toBeVisible()
    expect(screen.getByRole("cell", { name: "365" })).toBeVisible()
  })

  it("labels the table in Hebrew and keeps provider labels", async () => {
    render(<ChartView {...props(render_chartSchema.parse(chart), "he")} />)
    await userEvent.click(
      screen.getByRole("button", { name: "הצגת נתוני התרשים" })
    )
    expect(
      screen.getByRole("table", { name: "Enterprise AI spend — נתוני תרשים" })
    ).toBeVisible()
    expect(
      screen.getByRole("columnheader", { name: "Total AI spend" })
    ).toBeVisible()
  })

  it("draws a pie chart with its table", async () => {
    const pie = render_chartSchema.parse({
      title: "Illustrative allocation",
      type: "pie",
      xKey: "category",
      series: [{ key: "value", label: "Share" }],
      data: [
        { category: "Research", value: 45 },
        { category: "Delivery", value: 55 },
      ],
    })
    render(<ChartView {...props(pie)} />)
    await userEvent.click(
      screen.getByRole("button", { name: "View chart data" })
    )
    expect(
      screen.getByRole("table", { name: "Illustrative allocation data" })
    ).toBeVisible()
  })
})

describe("map view", () => {
  it("keeps the locations available as a list", async () => {
    render(<MapView {...props(map)} />)
    await userEvent.click(
      screen.getByRole("button", { name: "View map locations" })
    )
    const list = screen.getByRole("list", {
      name: "Interview coverage locations",
    })
    expect(list).toHaveTextContent("London — 51.5072, -0.1276")
    expect(list).toHaveTextContent("Tel Aviv — 32.0853, 34.7818")
  })

  it("labels the list in Hebrew", async () => {
    render(<MapView {...props(map, "he")} />)
    await userEvent.click(
      screen.getByRole("button", { name: "הצגת מיקומי המפה" })
    )
    expect(
      screen.getByRole("list", { name: "Interview coverage — מיקומים" })
    ).toBeVisible()
  })
})

describe("artifact view", () => {
  const notes = { filename: "notes.txt" }

  /** What the page reports: the file's current address, by argument name. */
  function files(path: string) {
    return { "aos/files": { path } }
  }

  /** What the page reports while the view shows in the side panel. */
  const PIP: McpUiHostContext = { displayMode: "pip" }
  const OFFERED: McpUiHostContext = { availableDisplayModes: ["inline", "pip"] }

  /**
   * Shows one file the page grants, read as `body`, in the side panel unless
   * `context` says otherwise.
   */
  function showFile(
    file: PresentArtifactResult,
    body: string,
    context: McpUiHostContext = {}
  ) {
    const address = `https://aos.test/files/${file.filename}?token=one`
    const view = props(file, "en", async (uri) =>
      uri === address ? fileRead(uri, body) : { contents: [] }
    )
    const shown = (next: McpUiHostContext) => (
      <ArtifactView
        {...view}
        context={{ ...files(address), ...PIP, ...next }}
      />
    )
    const { rerender } = render(shown(context))
    return {
      app: view.app,
      address,
      rerender: (next: McpUiHostContext) => rerender(shown(next)),
    }
  }

  it.each([
    ["growth.ts", "typescript"],
    ["Card.tsx", "tsx"],
    ["build.js", "javascript"],
    ["build.mjs", "javascript"],
    ["config.yaml", "yaml"],
    ["config.yml", "yaml"],
    ["pyproject.toml", "toml"],
    ["main.py", "python"],
    ["main.go", "go"],
    ["main.rs", "rust"],
    ["deploy.sh", "bash"],
    ["schema.sql", "sql"],
    ["site.css", "css"],
    ["Dockerfile", "dockerfile"],
  ])("highlights %s as %s", (filename, language) => {
    expect(textFormat(knownType({ filename })!)).toEqual({
      format: "code",
      language,
    })
  })

  it.each([
    ["Markdown by its extension", { filename: "brief.md" }, "# Launch brief"],
    [
      "Markdown by its type",
      { filename: "brief", mimeType: "text/markdown" },
      "# Launch brief",
    ],
    [
      "Markdown by its extension beside a vague text type",
      { filename: "brief.md", mimeType: "text/x-unknown" },
      "# Launch brief",
    ],
  ])("lays out %s with its headings", async (_case, file, body) => {
    showFile(file, body)
    expect(
      await screen.findByRole("heading", { name: "Launch brief" })
    ).toBeVisible()
  })

  it("shows a workbook's sheet as a grid of column letters and row numbers, its tabs switching sheets, and a broken one as no preview", async () => {
    const user = userEvent.setup()
    const book = utils.book_new()
    const leads = [
      ["Lead", "Stage"],
      ["Acme", "Won"],
      ["Globex", "Open"],
    ]
    utils.book_append_sheet(book, utils.aoa_to_sheet(leads), "Leads")
    utils.book_append_sheet(book, utils.aoa_to_sheet([["Total", 2]]), "Summary")
    // One cell at E1, its used range starting there, as Excel records it.
    const archive: WorkSheet = { "!ref": "E1", E1: { t: "s", v: "Archived" } }
    utils.book_append_sheet(book, archive, "Archive")
    const bytes = new Uint8Array(
      write(book, { type: "array", bookType: "xlsx" })
    )
    const shown = (filename: string, body: Uint8Array) => {
      const address = `https://aos.test/files/${filename}?token=one`
      render(
        <ArtifactView
          {...props({ filename }, "en", async (uri) => fileRead(uri, body))}
          context={{ ...files(address), ...PIP }}
          sheetLimits={{ rows: 2, columns: 3 }}
        />
      )
    }
    shown("pipeline.xlsx", bytes)

    const leadsGrid = await screen.findByRole("region", {
      name: "pipeline.xlsx: Leads",
    })
    expect(
      within(leadsGrid).getByRole("columnheader", { name: "B" })
    ).toBeVisible()
    expect(
      within(leadsGrid).getByRole("rowheader", { name: "2" })
    ).toBeVisible()
    expect(within(leadsGrid).getByRole("cell", { name: "Acme" })).toBeVisible()
    expect(within(leadsGrid).queryByRole("cell", { name: "Globex" })).toBeNull()
    expect(
      within(leadsGrid).getByText(
        "Showing the first 2 rows and 3 columns. Download the file for the rest."
      )
    ).toBeVisible()
    await user.click(screen.getByRole("tab", { name: "Summary" }))
    const summary = screen.getByRole("region", {
      name: "pipeline.xlsx: Summary",
    })
    expect(within(summary).getByRole("cell", { name: "Total" })).toBeVisible()
    expect(within(summary).queryByText(/Showing the first/u)).toBeNull()
    // A sheet whose cells all lie past the column limit says so, never that
    // it is empty.
    await user.click(screen.getByRole("tab", { name: "Archive" }))
    expect(
      screen.getByText(
        "Showing the first 2 rows and 3 columns. Download the file for the rest."
      )
    ).toBeVisible()
    expect(screen.queryByText("This sheet is empty.")).toBeNull()

    cleanup()
    shown("broken.xlsx", bytes.slice(0, 40))
    expect(
      await screen.findByText("No preview is available for this file.")
    ).toBeVisible()
  })

  it("draws a Word document in a frame that runs only its own scripts, sends it the file once as it first loads, and shows no preview when it cannot", async () => {
    const docx = Uint8Array.of(0x50, 0x4b, 3, 4, 20, 0)
    const address = "https://aos.test/files/proposal.docx?token=one"
    const renderer = "/* the Word renderer */"
    let refuse = true
    const view = props({ filename: "proposal.docx" }, "en", async (uri) => {
      if (uri !== `${OFFICE_RESOURCE_URI}${DOCX_RENDERER_FILE}`)
        return uri === address ? fileRead(uri, docx) : { contents: [] }
      if (refuse) throw refusedRead()
      return {
        contents: [{ uri, mimeType: "text/javascript", text: renderer }],
      }
    })
    const shown = (next: McpUiHostContext = {}) => (
      <ArtifactView
        {...view}
        context={{ ...files(address), ...PIP, ...next }}
      />
    )
    // jsdom draws no frame, so a port stands in for the frame's window.
    const { port1: frameWindow } = new MessageChannel()
    const post = vi
      .spyOn(frameWindow, "postMessage")
      .mockImplementation(() => undefined)
    const contentWindow = vi
      .spyOn(HTMLIFrameElement.prototype, "contentWindow", "get")
      .mockReturnValue(frameWindow as unknown as Window)
    onTestFinished(() => contentWindow.mockRestore())

    // A renderer the server could not give shows no preview, and the next
    // view reads it again.
    render(shown())
    expect(
      await screen.findByText("No preview is available for this file.")
    ).toBeVisible()
    cleanup()
    refuse = false
    const { rerender } = render(shown())
    const frame = (await screen.findByTitle(
      "Word document"
    )) as HTMLIFrameElement
    expect(frame).toHaveAttribute("sandbox", "allow-scripts")
    const page = new DOMParser().parseFromString(frame.srcdoc, "text/html")
    const nonce = page.scripts[0]?.getAttribute("nonce") ?? ""
    expect(nonce).toMatch(/^[A-Za-z0-9+/]{22}==$/u)
    expect(
      page
        .querySelector('meta[http-equiv="Content-Security-Policy"]')
        ?.getAttribute("content")
    ).toBe(docxPolicy(nonce))
    expect(
      [...page.scripts].map((script) => script.getAttribute("nonce"))
    ).toEqual([nonce, nonce, nonce])
    expect(page.scripts[2]?.textContent).toBe(renderer)

    fireEvent.load(frame)
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
    const [[message]] = post.mock.calls as unknown as [[{ bytes: ArrayBuffer }]]
    expect(new Uint8Array(message.bytes)).toEqual(docx)
    // A render keeps the frame's page, and a later load sends nothing more.
    const srcdoc = frame.srcdoc
    rerender(shown({ theme: "dark" }))
    fireEvent.load(frame)
    await Promise.resolve()
    expect(frame.srcdoc).toBe(srcdoc)
    expect(post).toHaveBeenCalledTimes(1)

    fireEvent(
      window,
      new MessageEvent("message", {
        source: frameWindow,
        data: { type: DOCX_FAILED },
      })
    )
    expect(
      await screen.findByText("No preview is available for this file.")
    ).toBeVisible()
  })

  it.each([
    ["offers its comment layer once the server lists the file's threads", true],
    ["shows no comment layer where the server has no comment tools", false],
  ])("%s", async (_case, kept) => {
    const { app } = showFile(
      { filename: "brief.md", fileId: "2ac3018a4fdefe21" },
      "Investment is moving to pilots.",
      {
        toolInfo: {
          id: "call-1",
          tool: { name: "present_artifact", inputSchema: { type: "object" } },
        },
      }
    )
    if (kept)
      app.callServerTool.mockResolvedValue({
        content: [],
        structuredContent: { items: [] },
      })
    else
      app.callServerTool.mockRejectedValue(
        new Error("Tool comments_list not found")
      )
    expect(
      await screen.findByText("Investment is moving to pilots.")
    ).toBeVisible()
    await waitFor(() =>
      expect(app.callServerTool.mock.calls.map(([{ name }]) => name)).toEqual([
        "comments_list",
      ])
    )
    await waitFor(() =>
      expect(
        screen.queryByText("Select text to comment or edit") !== null
      ).toBe(kept)
    )
    expect(screen.queryByText("Comments unavailable")).toBeNull()
  })

  it("reads a declared type before the file name's", async () => {
    showFile({ filename: "brief.md", mimeType: "text/plain" }, "# Launch brief")
    expect(await screen.findByText("# Launch brief")).toBeVisible()
    expect(screen.queryByRole("heading", { name: "Launch brief" })).toBeNull()
  })

  it("keeps a Markdown file's raw HTML out of the view", async () => {
    showFile(
      { filename: "brief.md" },
      "Intro\n\n<button>Raw button</button>\n\n<script>window.ran = true</script>"
    )
    expect(await screen.findByText("Intro")).toBeVisible()
    expect(screen.queryByRole("button", { name: "Raw button" })).toBeNull()
    expect(document.querySelector("script")).toBeNull()
  })

  it("opens a Markdown link through the page, never in its frame", async () => {
    const { app } = showFile(
      { filename: "brief.md" },
      "[Roadmap](https://example.com/roadmap) and [mail](mailto:ops@example.com)"
    )
    const link = await screen.findByRole("link", { name: "Roadmap" })
    const navigated = !fireEvent.click(link)
    expect(navigated).toBe(true)
    expect(app.openLink).toHaveBeenCalledWith({
      url: "https://example.com/roadmap",
    })
    expect(screen.queryByRole("link", { name: "mail" })).toBeNull()
  })

  it("shows a CSV file as a table under its header row", async () => {
    showFile(
      { filename: "spend.csv" },
      'quarter,total\nQ1,365\n"Q2, est.",410\n'
    )
    expect(
      await screen.findByRole("columnheader", { name: "quarter" })
    ).toBeVisible()
    expect(screen.getByRole("columnheader", { name: "total" })).toBeVisible()
    expect(screen.getByRole("cell", { name: "Q2, est." })).toBeVisible()
  })

  it("indents JSON, keeping text that does not parse as it came", async () => {
    showFile({ filename: "config.json" }, '{"region":"eu","replicas":2}')
    const region = await screen.findByRole("region", { name: "config.json" })
    expect(region.textContent).toBe('{\n  "region": "eu",\n  "replicas": 2\n}')
    cleanup()
    showFile({ filename: "broken.json" }, '{"region":')
    expect(
      (await screen.findByRole("region", { name: "broken.json" })).textContent
    ).toBe('{"region":')
  })

  it("shows an HTML file's source, highlighted as HTML, from the keyboard, with a Copy of its own", async () => {
    const user = userEvent.setup()
    const html = "<h1>Launch plan</h1>"
    const { app } = showFile({ filename: "plan.html" }, html)
    await user.click(await screen.findByRole("tab", { name: "Preview" }))
    expect(screen.queryByRole("button", { name: "Copy" })).toBeNull()
    await user.keyboard("{ArrowRight}")
    const source = screen.getByRole("tab", { name: "Source" })
    expect(source).toHaveFocus()
    expect(source).toHaveAttribute("aria-selected", "true")
    const panel = screen.getByRole("tabpanel")
    expect(panel).toHaveTextContent(html)
    expect(screen.queryByTitle("HTML preview")).toBeNull()
    await waitFor(() => expect(panel.querySelector("span")).not.toBeNull())
    // After the file itself, the first read is its grammar.
    expect(app.readServerResource.mock.calls[1]?.[0].uri).toBe(
      `${GRAMMAR_RESOURCE_URI}html.json`
    )
    await user.click(within(panel).getByRole("button", { name: "Copy" }))
    expect(await navigator.clipboard.readText()).toBe(html)
  })

  // Each case names a grammar no other case loads, since a loaded grammar
  // stays loaded for the view's life.
  it.each([
    [
      "a file by its name, with the grammar it embeds",
      { filename: "feed.xml" },
      "<feed/>",
      ["xml", "java"],
    ],
    [
      "a file by its declared type",
      { filename: "deploy", mimeType: "text/x-shellscript" },
      "echo ready",
      ["bash"],
    ],
    [
      "a Markdown fence",
      { filename: "notes.md" },
      "```go\npackage main\n```",
      ["go"],
    ],
  ])(
    "highlights %s, reading only the grammars it needs",
    async (_case, file, body, names) => {
      const { app } = showFile(file, body)
      const region = await screen.findByRole("region", { name: file.filename })
      await waitFor(() => expect(region.querySelector("span")).not.toBeNull())
      expect(
        app.readServerResource.mock.calls.map(([{ uri }]) => uri).slice(1)
      ).toEqual(names.map((name) => `${GRAMMAR_RESOURCE_URI}${name}.json`))
    }
  )

  it("shows code past its limit as plain text, reading no grammar", () => {
    const { readServerResource } = fakeApp()
    render(
      <Code
        code="fn main() {}"
        language="rust"
        label="main.rs"
        read={readServerResource}
        limit={4}
      />
    )
    const region = screen.getByRole("region", { name: "main.rs" })
    expect(region.textContent).toBe("fn main() {}")
    expect(region.querySelector("span")).toBeNull()
    expect(readServerResource).not.toHaveBeenCalled()
  })

  it("colours code up to its limit leaving out its long lines, which stay plain", async () => {
    const { readServerResource } = fakeApp()
    // Coloured, the long line would split at each number and sign.
    const data = "1 + 2 + 3 + 4 + 5 + 6 + 7"
    render(
      <Code
        code={`fn main() {}\n${data}`}
        language="rust"
        label="main.rs"
        read={readServerResource}
        limit={12}
        lineLimit={20}
      />
    )
    const region = screen.getByRole("region", { name: "main.rs" })
    await waitFor(() => expect(region.querySelector("span")).not.toBeNull())
    expect(within(region).getByText(data)).toBeInTheDocument()
  })

  it("copies the file's text as it came", async () => {
    const user = userEvent.setup()
    const json = '{"region":"eu"}'
    showFile({ filename: "config.json" }, json)
    await user.click(await screen.findByRole("button", { name: "Copy" }))
    expect(await navigator.clipboard.readText()).toBe(json)
    expect(screen.getByRole("button", { name: "Copied" })).toBeVisible()
  })

  it("copies one Markdown code block on its own, and offers none for inline code", async () => {
    const user = userEvent.setup()
    showFile(
      { filename: "runbook.md" },
      "Run `deploy` twice.\n\n```bash\necho first\n```\n\n```\necho second\n```"
    )
    const copies = await screen.findAllByRole("button", { name: "Copy code" })
    expect(copies).toHaveLength(2)
    await user.click(copies[1]!)
    expect(await navigator.clipboard.readText()).toBe("echo second")
  })

  it("copies through a selection when the page withholds the clipboard", async () => {
    const user = userEvent.setup()
    const writeText = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockRejectedValue(
        new DOMException("Blocked by a permissions policy", "NotAllowedError")
      )
    let copied: string | undefined
    const execCommand = vi.fn(() => {
      const field = document.querySelector("textarea")
      copied = field?.value.slice(field.selectionStart, field.selectionEnd)
      return true
    })
    Object.defineProperty(document, "execCommand", {
      configurable: true,
      value: execCommand,
    })
    try {
      showFile({ filename: "notes.txt" }, "Launch notes")
      await user.click(await screen.findByRole("button", { name: "Copy" }))
      expect(
        await screen.findByRole("button", { name: "Copied" })
      ).toBeVisible()
      expect(execCommand).toHaveBeenCalledWith("copy")
      expect(copied).toBe("Launch notes")
    } finally {
      writeText.mockRestore()
      Reflect.deleteProperty(document, "execCommand")
    }
  })

  it("shows a file in its message as a card, unread, that opens the side panel only where offered", async () => {
    const user = userEvent.setup()
    const inline: McpUiHostContext = { displayMode: "inline" }
    const { app, address, rerender } = showFile(
      notes,
      "Quarterly notes",
      inline
    )
    expect(await screen.findByText("notes.txt")).toBeVisible()
    expect(screen.queryByRole("button", { name: "View notes.txt" })).toBeNull()
    expect(screen.queryByRole("button", { name: "Full screen" })).toBeNull()
    await user.click(screen.getByRole("button", { name: "Download" }))
    expect(app.downloadFile).toHaveBeenCalledWith({
      contents: [{ type: "resource_link", uri: address, name: "notes.txt" }],
    })

    rerender({ ...inline, ...OFFERED })
    await user.click(screen.getByRole("button", { name: "View notes.txt" }))
    expect(app.requestDisplayMode.mock.calls).toEqual([[{ mode: "pip" }]])
    expect(screen.queryByText("Quarterly notes")).toBeNull()
    expect(screen.queryByRole("button", { name: "Refresh" })).toBeNull()
    expect(fileReads(app)).toEqual([])

    rerender({ ...PIP, ...OFFERED })
    expect(await screen.findByText("Quarterly notes")).toBeVisible()
  })

  it.each([
    { natural: [400, 200], room: 600, drawn: 512 },
    { natural: [8, 8], room: 100, drawn: 100 },
  ])(
    "shows a $natural image in its message alone at $drawn wide in $room, opening the side panel on a press",
    async ({ natural: [width, height], room, drawn }) => {
      const { app } = showFile({ filename: "preview.png" }, "", {
        displayMode: "inline",
        containerDimensions: { width: room, maxHeight: 6000 },
        ...OFFERED,
      })
      const thumbnail = await screen.findByAltText("preview.png")
      Object.defineProperties(thumbnail, {
        naturalWidth: { value: width },
        naturalHeight: { value: height },
      })
      fireEvent.load(thumbnail)
      expect(app.fitWidth).toHaveBeenLastCalledWith(drawn)
      const image = screen.getByRole("button", { name: "View preview.png" })
      expect(image).toContainElement(thumbnail)
      expect(screen.getAllByRole("button")).toEqual([image])
      await userEvent.click(image)
      expect(app.requestDisplayMode.mock.calls).toEqual([[{ mode: "pip" }]])
    }
  )

  it("goes full screen where offered, previews the file whole there, and Esc returns it where it came from", async () => {
    const user = userEvent.setup()
    const modes: McpUiHostContext = {
      availableDisplayModes: ["inline", "fullscreen", "pip"],
    }
    const { app, rerender } = showFile(notes, "Quarterly notes", {
      displayMode: "inline",
      ...modes,
    })
    await user.click(screen.getByRole("button", { name: "Full screen" }))
    rerender({ displayMode: "fullscreen", ...modes })
    expect(await screen.findByText("Quarterly notes")).toBeVisible()
    expect(screen.queryByRole("button", { name: "Full screen" })).toBeNull()
    await user.keyboard("{Escape}")

    rerender({ displayMode: "pip", ...modes })
    await user.click(await screen.findByRole("button", { name: "Full screen" }))
    rerender({ displayMode: "fullscreen", ...modes })
    await user.keyboard("{Escape}")

    expect(app.requestDisplayMode.mock.calls).toEqual([
      [{ mode: "fullscreen" }],
      [{ mode: "inline" }],
      [{ mode: "fullscreen" }],
      [{ mode: "pip" }],
    ])
  })

  it.each([
    ["notes.txt", false],
    ["brief.md", false],
    ["page.html", false],
    ["report.pdf", true],
    ["brief.mp3", true],
  ])(
    "offers Open in new tab for %s only where the browser shows it itself: %s",
    (filename, offered) => {
      const { app, address } = showFile({ filename }, "", {
        displayMode: "inline",
      })
      const open = screen.queryByRole("button", { name: "Open in new tab" })
      expect(open !== null).toBe(offered)
      if (open) {
        fireEvent.click(open)
        expect(app.openLink).toHaveBeenCalledWith({ url: address })
      }
    }
  )

  it("reads audio only once asked to play it, then plays it whole from a data: address, and shows it in full screen without reading or starting it again", async () => {
    const user = userEvent.setup()
    const modes: McpUiHostContext = {
      availableDisplayModes: ["inline", "fullscreen", "pip"],
    }
    const { app, address, rerender } = showFile(
      { filename: "brief.mp3" },
      "ID3",
      { displayMode: "inline", ...modes }
    )
    await act(() => Promise.resolve())
    expect(fileReads(app)).toEqual([])
    expect(screen.queryByLabelText("Audio: brief.mp3")).toBeNull()

    await user.click(screen.getByRole("button", { name: "Play brief.mp3" }))
    const player =
      await screen.findByLabelText<HTMLAudioElement>("Audio: brief.mp3")
    expect(player).toHaveAttribute(
      "src",
      `data:audio/mpeg;base64,${btoa("ID3")}`
    )
    expect(player.autoplay).toBe(true)
    expect(fileReads(app)).toEqual([address])

    // Once it played, full screen shows it from the same read, waiting.
    fireEvent.play(player)
    rerender({ displayMode: "fullscreen", ...modes })
    const shown = screen.getByLabelText<HTMLAudioElement>("Audio: brief.mp3")
    expect(shown).not.toBe(player)
    expect(shown.autoplay).toBe(false)
    expect(screen.queryByRole("button", { name: "Play brief.mp3" })).toBeNull()
    await act(() => Promise.resolve())
    expect(fileReads(app)).toEqual([address])
  })

  it("reads media again on a new revision only once it was asked to play, in the side panel too", async () => {
    const user = userEvent.setup()
    const address = "https://aos.test/files/tour.mp4?token=one"
    const view = props({ filename: "tour.mp4" }, "en", async (uri) =>
      fileRead(uri, "ftyp")
    )
    const shown = (revision: string) => (
      <ArtifactView
        {...view}
        context={{ ...files(address), "aos/filesRevision": revision, ...PIP }}
      />
    )
    const { rerender } = render(shown("call-1"))
    rerender(shown("call-2"))
    await act(() => Promise.resolve())
    expect(fileReads(view.app)).toEqual([])
    // Nothing is read yet, so there is nothing to read again.
    expect(screen.queryByRole("button", { name: "Refresh" })).toBeNull()

    await user.click(screen.getByRole("button", { name: "Play tour.mp4" }))
    expect(await screen.findByLabelText("Video: tour.mp4")).toBeVisible()
    rerender(shown("call-3"))
    await waitFor(() => expect(fileReads(view.app)).toHaveLength(2))
  })

  it("says in its message why media does not play, offering Refresh only where the file could not be reached", async () => {
    const address = "https://aos.test/files/brief.mp3?token=one"
    let reason = "unreachable"
    const view = props({ filename: "brief.mp3" }, "en", async (uri) => {
      if (reason) throw refusedRead(reason)
      return fileRead(uri, "ID3")
    })
    const shown = (
      <ArtifactView
        {...view}
        context={{ ...files(address), displayMode: "inline" }}
      />
    )
    render(shown)
    await userEvent.click(
      screen.getByRole("button", { name: "Play brief.mp3" })
    )
    expect(await screen.findByText("Can't reach this file.")).toBeVisible()
    reason = ""
    await userEvent.click(screen.getByRole("button", { name: "Refresh" }))
    expect(await screen.findByLabelText("Audio: brief.mp3")).toBeVisible()
    expect(screen.queryByRole("button", { name: "Refresh" })).toBeNull()
    cleanup()

    reason = "denied"
    render(shown)
    await userEvent.click(
      screen.getByRole("button", { name: "Play brief.mp3" })
    )
    expect(
      await screen.findByText("Showing this file isn't allowed.")
    ).toBeVisible()
    expect(screen.queryByRole("button", { name: "Refresh" })).toBeNull()
    expect(screen.getByRole("button", { name: "Download" })).toBeVisible()
  })

  it("moves Refresh, Download, and Full screen into a menu in a narrow side panel", async () => {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(390)
    try {
      const user = userEvent.setup()
      const { app, address } = showFile(notes, "Quarterly notes", {
        availableDisplayModes: ["inline", "fullscreen", "pip"],
      })
      expect(await screen.findByText("Quarterly notes")).toBeVisible()
      expect(screen.queryByRole("button", { name: "Download" })).toBeNull()
      const choose = async (name: string) => {
        await user.click(screen.getByRole("button", { name: "More actions" }))
        await user.click(await screen.findByRole("menuitem", { name }))
        await waitFor(() => expect(screen.queryByRole("menu")).toBeNull())
      }

      await choose("Download")
      expect(app.downloadFile).toHaveBeenCalledWith({
        contents: [{ type: "resource_link", uri: address, name: "notes.txt" }],
      })
      await choose("Full screen")
      expect(app.requestDisplayMode).toHaveBeenCalledWith({
        mode: "fullscreen",
      })
      await choose("Refresh")
      await waitFor(() => expect(fileReads(app)).toEqual([address, address]))
    } finally {
      vi.restoreAllMocks()
    }
  })

  it.each([
    [
      "past the view's own limit for its kind",
      async (uri: string) => fileRead(uri, "x".repeat(9)),
    ],
    [
      "refused as past the server's limit",
      async () => {
        throw refusedRead("tooLarge")
      },
    ],
  ])(
    "says a text file %s is too large to preview, and offers Download",
    async (_case, readFile) => {
      const address = "https://aos.test/files/notes.txt?token=one"
      const view = props(notes, "en", readFile)
      render(
        <ArtifactView
          {...view}
          context={{ ...files(address), ...PIP }}
          previewLimits={{ ...PREVIEW_LIMITS, text: 8 }}
        />
      )

      expect(
        await screen.findByText("This file is too large to preview.")
      ).toBeVisible()
      expect(screen.queryByText(/xxxx/u)).toBeNull()
      await userEvent.click(screen.getByRole("button", { name: "Download" }))
      expect(view.app.downloadFile).toHaveBeenCalledWith({
        contents: [{ type: "resource_link", uri: address, name: "notes.txt" }],
      })
    }
  )

  it.each([
    [
      "the gateway serves no such path",
      "denied",
      "Showing this file isn't allowed.",
    ],
    ["the file could not be reached", "unreachable", "Can't reach this file."],
    [
      "the gateway cannot forward the read",
      "unavailable",
      "Preview isn't available here.",
    ],
    ["the page names no reason", undefined, "Preview isn't available here."],
    [
      "the read names a reason the view does not know",
      "quota",
      "Preview isn't available here.",
    ],
  ])(
    "says why a read fails when %s, still offering Download and Open",
    async (_case, reason, message) => {
      render(
        <ArtifactView
          {...props({ filename: "report.pdf" }, "en", async () => {
            throw refusedRead(reason)
          })}
          context={{
            ...files("https://aos.test/files/report.pdf?token=one"),
            ...PIP,
          }}
        />
      )

      expect(await screen.findByText(message)).toBeVisible()
      expect(screen.getAllByRole("status")).toHaveLength(1)
      expect(screen.getByRole("button", { name: "Download" })).toBeVisible()
      expect(
        screen.getByRole("button", { name: "Open in new tab" })
      ).toBeVisible()
    }
  )

  it.each([
    [
      "a declared type it has none for, unread",
      { filename: "export.zip", mimeType: "application/zip" },
      0,
    ],
    ["a type it is read as and has none for", { filename: "export" }, 1],
    ["a Word 97 file, unread", { filename: "report.doc" }, 0],
  ])("shows no preview for %s", async (_case, file, reads) => {
    const address = `https://aos.test/files/${file.filename}?token=one`
    const view = props(file, "en", async (uri) => fileRead(uri, "PK"))
    render(<ArtifactView {...view} context={{ ...files(address), ...PIP }} />)

    expect(
      await screen.findByText("No preview is available for this file.")
    ).toBeVisible()
    expect(fileReads(view.app)).toHaveLength(reads)
  })

  it("reads again once a renewed address follows one that could not be reached, and downloads from the current address", async () => {
    const [first, second, third] = ["one", "two", "three"].map(
      (token) => `https://aos.test/files/notes.txt?token=${token}`
    ) as [string, string, string]
    const view = props(notes, "en", async (address) => {
      if (address === first) throw refusedRead("unreachable")
      return fileRead(address, "Quarterly notes")
    })
    const { rerender } = render(
      <ArtifactView {...view} context={{ ...files(first), ...PIP }} />
    )
    expect(await screen.findByText("Can't reach this file.")).toBeVisible()

    rerender(<ArtifactView {...view} context={{ ...files(second), ...PIP }} />)
    expect(await screen.findByText("Quarterly notes")).toBeVisible()
    rerender(<ArtifactView {...view} context={{ ...files(third), ...PIP }} />)
    await userEvent.click(screen.getByRole("button", { name: "Download" }))
    expect(view.app.downloadFile).toHaveBeenCalledWith({
      contents: [{ type: "resource_link", uri: third, name: "notes.txt" }],
    })
    expect(fileReads(view.app)).toEqual([first, second])

    await userEvent.click(screen.getByRole("button", { name: "Refresh" }))
    expect(await screen.findByText("Quarterly notes")).toBeVisible()
    expect(fileReads(view.app)).toEqual([first, second, third])
  })

  it("cancels its read once it no longer waits for it, as when it unmounts", async () => {
    const view = props(notes, "en", () => new Promise(() => undefined))
    const { unmount } = render(
      <ArtifactView
        {...view}
        context={{
          ...files("https://aos.test/files/notes.txt?token=one"),
          ...PIP,
        }}
      />
    )
    await act(() => Promise.resolve())
    const [[, options]] = view.app.readServerResource.mock.calls as [
      Parameters<ViewApp["readServerResource"]>,
    ]
    expect(options?.signal?.aborted).toBe(false)

    unmount()
    expect(options?.signal?.aborted).toBe(true)
  })

  it("re-reads the file once the page reports a new revision of it, and not when only its address renews", async () => {
    const [first, second] = ["one", "two"].map(
      (token) => `https://aos.test/files/notes.txt?token=${token}`
    ) as [string, string]
    const bodies = ["Draft notes", "Final notes"]
    let read = 0
    const view = props(notes, "en", async (address) =>
      fileRead(address, bodies[read++] ?? "")
    )
    const shown = (address: string, revision: string) => (
      <ArtifactView
        {...view}
        context={{
          ...files(address),
          "aos/filesRevision": revision,
          ...PIP,
        }}
      />
    )
    const { rerender } = render(shown(first, "call-1"))
    expect(await screen.findByText("Draft notes")).toBeVisible()

    rerender(shown(second, "call-1"))
    expect(await screen.findByText("Draft notes")).toBeVisible()
    rerender(shown(second, "call-2"))
    expect(await screen.findByText("Final notes")).toBeVisible()
    expect(fileReads(view.app)).toEqual([first, second])
  })

  it("runs HTML's scripts only in an opaque origin, under a policy that reaches no network or frame", async () => {
    const html =
      "<head><script>parent.postMessage('ran', '*')</script></head><h1>Launch plan</h1>"
    // HTML keeps its own limit while text is held to 8 bytes.
    render(
      <ArtifactView
        {...props({ filename: "plan.html" }, "en", async (uri) =>
          fileRead(uri, html)
        )}
        context={{
          ...files("https://aos.test/files/plan.html?token=one"),
          ...PIP,
        }}
        previewLimits={{ ...PREVIEW_LIMITS, text: 8 }}
      />
    )

    const frame = await screen.findByTitle("HTML preview")
    expect(frame.getAttribute("sandbox")?.split(/\s+/u)).toEqual([
      "allow-scripts",
    ])
    const document = new DOMParser().parseFromString(
      frame.getAttribute("srcdoc")!,
      "text/html"
    )
    // The policy leads the head, so it governs the file's first script.
    const policy = document.head.firstElementChild
    expect(policy?.getAttribute("http-equiv")).toBe("Content-Security-Policy")
    expect(policy?.getAttribute("content")).toContain("connect-src 'none'")
    expect(policy?.getAttribute("content")).toContain("frame-src 'none'")
    // It loads Google Fonts and Tailwind's Play CDN, and connects to neither.
    expect(policy?.getAttribute("content")).toContain(
      "style-src 'unsafe-inline' https://fonts.googleapis.com https://fonts.gstatic.com https://cdn.tailwindcss.com"
    )
    expect(policy?.getAttribute("content")).toContain(
      "font-src data: https://fonts.googleapis.com https://fonts.gstatic.com https://cdn.tailwindcss.com"
    )
    expect(document.querySelector("h1")?.textContent).toBe("Launch plan")
    expect(screen.queryByRole("heading", { name: "Launch plan" })).toBeNull()
  })

  it("invites a selection only on the tab of a scripted HTML file that takes one", async () => {
    const user = userEvent.setup()
    const { app } = showFile(
      { filename: "plan.html", fileId: "2ac3018a4fdefe21" },
      "<script>parent.postMessage('ran', '*')</script><h1>Launch plan</h1>",
      {
        toolInfo: {
          id: "call-1",
          tool: { name: "present_artifact", inputSchema: { type: "object" } },
        },
      }
    )
    app.callServerTool.mockResolvedValue({
      content: [],
      structuredContent: { items: [] },
    })
    const hint = "Select text to comment or edit"
    const review = await screen.findByRole("tab", { name: "Review" })
    expect(screen.queryByText(hint)).toBeNull()
    await user.click(review)
    expect(await screen.findByText(hint)).toBeVisible()
    await user.click(screen.getByRole("tab", { name: "Source" }))
    expect(screen.queryByText(hint)).toBeNull()
  })

  it("starts each preview of an HTML file, before the file's own scripts, from what it saved on the host the tools server named", async () => {
    const user = userEvent.setup()
    const fileId = "31f870e8fd4a5d2e"
    // The tools server names the view's stable host in its HTML; here it is
    // the host the test's page runs on.
    const named = document.createElement("meta")
    named.name = ARTIFACT_VIEW_HOST_META
    named.content = location.host
    document.head.append(named)
    onTestFinished(() => {
      named.remove()
      localStorage.clear()
    })
    agentStorage(window, fileId, location.host)?.save({
      ticks: "[1]</script><script>escaped()</script>",
    })
    showFile(
      { filename: "plan.html", fileId },
      "<script>parent.postMessage('ran', '*')</script><h1>Launch plan</h1>"
    )
    const scripts = (frame: HTMLElement) =>
      [
        ...new DOMParser().parseFromString(
          frame.getAttribute("srcdoc") ?? "",
          "text/html"
        ).scripts,
      ].map((script) => script.textContent)

    const frame = await screen.findByTitle("HTML preview")
    const shown = scripts(frame)
    const saved = shown.findIndex((text) => text.includes("[1]"))
    expect(saved).toBeGreaterThan(-1)
    expect(saved).toBeLessThan(shown.findIndex((text) => text.includes("ran")))
    // A saved value never closes the script that carries it.
    expect(shown).not.toContain("escaped()")

    // The file's own frame saves what it stores; the frame keeps showing, and
    // the next preview of the file starts from it.
    window.dispatchEvent(
      new MessageEvent("message", {
        source: frame instanceof HTMLIFrameElement ? frame.contentWindow : null,
        data: { type: AGENT_STORAGE, items: { ticks: "[1,3]" } },
      })
    )
    expect(scripts(screen.getByTitle("HTML preview"))).toEqual(shown)
    await user.click(screen.getByRole("tab", { name: "Source" }))
    await user.click(screen.getByRole("tab", { name: "Preview" }))
    expect(
      scripts(await screen.findByTitle("HTML preview")).some((text) =>
        text.includes('"ticks":"[1,3]"')
      )
    ).toBe(true)
  })

  it("zooms an image with Ctrl and the wheel and the zoom keys, leaving a plain wheel to scroll", async () => {
    showFile({ filename: "preview.png" }, "")
    const region = await screen.findByRole("region", { name: "Image preview" })
    expect(screen.getByText("100%")).toBeVisible()
    expect(fireEvent.wheel(region, { deltaY: -25 })).toBe(true)
    expect(screen.getByText("100%")).toBeVisible()

    expect(fireEvent.wheel(region, { deltaY: -25, ctrlKey: true })).toBe(false)
    expect(screen.getByText("128%")).toBeVisible()
    region.focus()
    await userEvent.keyboard("+")
    expect(screen.getByText("161%")).toBeVisible()
    await userEvent.keyboard("0")
    expect(screen.getByText("100%")).toBeVisible()
    expect(screen.getByRole("button", { name: "Fit to view" })).toBeDisabled()
    await userEvent.keyboard("-")
    expect(screen.getByText("100%")).toBeVisible()
  })

  /**
   * Dispatches WebKit's pinch event `type`, which jsdom lacks, at `scale` from
   * the pinch's start; answers whether the view kept it from the page.
   */
  function gesture(target: Element, type: string, scale = 1, x = 0, y = 0) {
    const event = Object.assign(new Event(type, { cancelable: true }), {
      scale,
      clientX: x,
      clientY: y,
    })
    act(() => {
      target.dispatchEvent(event)
    })
    return event.defaultPrevented
  }

  it("zooms an image by a WebKit trackpad pinch's scale from where it started, about where it pinches", async () => {
    showFile({ filename: "preview.png" }, "")
    const region = await screen.findByRole("region", { name: "Image preview" })
    // The image is 100px square until the zoom lays it out at 200px.
    const sides = [100]
    within(region).getByRole("img").getBoundingClientRect = () => {
      const side = sides.shift() ?? 200
      return { left: 0, top: 0, width: side, height: side } as DOMRect
    }

    expect(gesture(region, "gesturestart")).toBe(true)
    expect(gesture(region, "gesturechange", 2, 50, 20)).toBe(true)
    expect(screen.getByText("200%")).toBeVisible()
    // The point pinched at, half across and a fifth down, stays under it.
    expect([region.scrollLeft, region.scrollTop]).toEqual([50, 20])
    expect(gesture(region, "gesturechange", 1.5)).toBe(true)
    expect(screen.getByText("150%")).toBeVisible()
    // Should WebKit send the pinch as Ctrl with the wheel too, it zooms once.
    expect(fireEvent.wheel(region, { deltaY: -25, ctrlKey: true })).toBe(false)
    expect(screen.getByText("150%")).toBeVisible()
    expect(gesture(region, "gestureend", 1.5)).toBe(true)

    gesture(region, "gesturestart")
    gesture(region, "gesturechange", 2)
    expect(screen.getByText("300%")).toBeVisible()
  })

  it("zooms an image by a touch pinch's touches, never again by the gesture WebKit sends with them", async () => {
    showFile({ filename: "preview.png" }, "")
    const region = await screen.findByRole("region", { name: "Image preview" })
    const finger = (clientX: number) => ({ clientX, clientY: 100 })

    // WebKit's order: one finger down, its gesture, then the second finger.
    fireEvent.touchStart(region, { touches: [finger(100)] })
    expect(gesture(region, "gesturestart")).toBe(true)
    fireEvent.touchStart(region, { touches: [finger(100), finger(200)] })
    fireEvent.touchMove(region, { touches: [finger(50), finger(200)] })
    expect(gesture(region, "gesturechange", 3)).toBe(true)
    expect(screen.getByText("150%")).toBeVisible()
  })

  it("asks to return to its message on Esc only from the side panel", async () => {
    const address = "https://aos.test/files/notes.txt?token=one"
    const view = props(notes, "en", async (uri) =>
      fileRead(uri, "Quarterly notes")
    )
    const { rerender } = render(
      <ArtifactView {...view} context={files(address)} />
    )
    expect(await screen.findByText("notes.txt")).toBeVisible()
    await userEvent.keyboard("{Escape}")
    expect(view.app.requestDisplayMode).not.toHaveBeenCalled()

    rerender(
      <ArtifactView
        {...view}
        context={{
          ...files(address),
          displayMode: "pip",
          availableDisplayModes: ["inline", "pip"],
        }}
      />
    )
    await userEvent.keyboard("{Escape}")
    expect(view.app.requestDisplayMode.mock.calls).toEqual([
      [{ mode: "inline" }],
    ])
  })
})

describe("stats view", () => {
  it("shows each metric with its comparison", () => {
    render(
      <StatsView
        {...props({
          title: "Launch metrics",
          stats: [
            {
              key: "sessions",
              label: "Sessions",
              value: 1284,
              format: { kind: "number", compact: true },
              diff: { value: 12.5, label: "vs. last week" },
              sparkline: { data: [880, 940, 1012, 1284] },
            },
          ],
        })}
      />
    )
    expect(screen.getByText("Sessions")).toBeVisible()
    expect(screen.getByText("vs. last week")).toBeVisible()
  })

  it("speaks percentages in the view's locale", () => {
    render(
      <StatsView
        {...props(
          {
            title: "Conversion",
            stats: [
              {
                key: "conversion",
                label: "Conversion rate",
                value: -0.1234,
                format: { kind: "percent", decimals: 2 },
              },
            ],
          },
          "he"
        )}
      />
    )
    expect(
      screen.getByLabelText(
        new Intl.NumberFormat("he-IL", {
          style: "percent",
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        }).format(-0.1234)
      )
    ).toBeInTheDocument()
  })
})

describe("PDF sidebar", () => {
  type Outline = Awaited<ReturnType<PDFDocumentProxy["getOutline"]>>

  /** A five-page file whose "results" destination is its third page. */
  function pdf(outline: Outline) {
    return {
      numPages: 5,
      // No page ever draws; the sidebar's turns show in the page count.
      getPage: () => new Promise(() => {}),
      getOutline: async () => outline,
      getDestination: async (name: string) =>
        name === "results" ? [{ num: 7, gen: 0 }, { name: "XYZ" }] : null,
      getPageIndex: async ({ num }: { num: number }) => (num === 7 ? 2 : 0),
    } as unknown as PDFDocumentProxy
  }

  function entry(title: string, dest: unknown, items: unknown[] = []) {
    return { title, dest, items } as NonNullable<Outline>[number]
  }

  function showPages(outline: Outline) {
    render(
      <PdfPages
        pdf={pdf(outline)}
        labels={VIEW_LABELS.en.artifact}
        room={{ width: 800, height: 600 }}
      />
    )
  }

  it("opens on the toggle and turns to the page an outline entry or a page leads to", async () => {
    const user = userEvent.setup()
    showPages([
      entry("Summary", [0, { name: "Fit" }], [entry("Results", "results")]),
    ])
    const toggle = screen.getByRole("button", { name: "Sidebar" })
    expect(toggle).toHaveAttribute("aria-expanded", "false")
    expect(screen.queryByRole("navigation", { name: "Sidebar" })).toBeNull()

    await user.click(toggle)
    expect(toggle).toHaveAttribute("aria-expanded", "true")
    await user.click(await screen.findByRole("button", { name: "Results" }))
    expect(screen.getByText("Page 3 of 5")).toBeVisible()

    await user.click(screen.getByRole("tab", { name: "Pages" }))
    expect(screen.getByRole("button", { name: "Page 3" })).toHaveAttribute(
      "aria-current",
      "page"
    )
    await user.click(screen.getByRole("button", { name: "Page 5" }))
    expect(screen.getByText("Page 5 of 5")).toBeVisible()
  })

  it("turns pages by key from the view's controls, but leaves Space to a button and arrows to the sidebar", async () => {
    const user = userEvent.setup()
    showPages([])
    // jsdom lays nothing out, so every page is already at its edge.
    await user.click(screen.getByRole("button", { name: "Next page" }))
    await user.keyboard("{ArrowDown}")
    expect(screen.getByText("Page 3 of 5")).toBeVisible()
    act(() => screen.getByRole("button", { name: "Previous page" }).focus())
    await user.keyboard(" ")
    expect(screen.getByText("Page 2 of 5")).toBeVisible()
    await user.keyboard("{End}")
    expect(screen.getByText("Page 5 of 5")).toBeVisible()

    await user.click(screen.getByRole("button", { name: "Sidebar" }))
    await user.click(await screen.findByRole("tab", { name: "Pages" }))
    await user.click(screen.getByRole("button", { name: "Page 3" }))
    await user.keyboard("{ArrowDown}")
    expect(screen.getByText("Page 3 of 5")).toBeVisible()
  })

  /** One finger across the page, from `from` to `to` px along it. */
  function swipe(from: number, to: number) {
    const page = screen.getByRole("region", { name: "PDF preview" })
    fireEvent.touchStart(page, { touches: [{ clientX: from, clientY: 100 }] })
    fireEvent.touchEnd(page, {
      touches: [],
      changedTouches: [{ clientX: to, clientY: 110 }],
    })
  }

  it.each([
    ["leftward in LTR", "ltr", "", "Page 3 of 5"],
    ["leftward in RTL", "rtl", "", "Page 1 of 5"],
    ["while zoomed", "ltr", "+", "Page 2 of 5"],
  ])(
    "turns the page on a swipe %s as the reading direction leads",
    async (_case, dir, keys, expected) => {
      document.documentElement.dir = dir
      try {
        const user = userEvent.setup()
        showPages([])
        await user.click(screen.getByRole("button", { name: "Next page" }))
        if (keys) await user.keyboard(keys)
        swipe(300, 200)
        expect(screen.getByText(expected)).toBeVisible()
      } finally {
        document.documentElement.dir = ""
      }
    }
  )

  it("counts the page scrolled to, and pages on from there", async () => {
    // Five square pages, 76px each with 12px around them, in a 100px box.
    const width = vi
      .spyOn(Element.prototype, "clientWidth", "get")
      .mockReturnValue(100)
    const height = vi
      .spyOn(Element.prototype, "clientHeight", "get")
      .mockReturnValue(100)
    onTestFinished(() => {
      width.mockRestore()
      height.mockRestore()
    })
    render(
      <PdfPages
        pdf={
          {
            ...pdf([]),
            getPage: async () => ({
              getViewport: () => ({ width: 100, height: 100 }),
            }),
          } as unknown as PDFDocumentProxy
        }
        labels={VIEW_LABELS.en.artifact}
        room={{ width: 800, height: 600 }}
      />
    )
    const region = screen.getByRole("region", { name: "PDF preview" })
    // The pages have their sizes only once the file gives them.
    await waitFor(() => {
      region.scrollTop = 180
      fireEvent.scroll(region)
      expect(screen.getByText("Page 3 of 5")).toBeVisible()
    })

    await userEvent.click(screen.getByRole("button", { name: "Next page" }))
    expect(screen.getByText("Page 4 of 5")).toBeVisible()
    expect(region.scrollTop).toBe(264)
  })

  it("draws only the pages within a screen of the one read", () => {
    const column = columnOf(
      Array.from({ length: 100 }, () => ({ width: 100, height: 100 })),
      100,
      0
    )
    expect(drawnPages(column, 0, 100)).toEqual([1, 3])
    expect(drawnPages(column, 5_050, 100)).toEqual([50, 53])
    expect(drawnPages(column, 9_900, 100)).toEqual([99, 100])
  })

  it("offers no Outline tab for a file without an outline", async () => {
    showPages([])
    await userEvent.click(screen.getByRole("button", { name: "Sidebar" }))
    expect(await screen.findByRole("tab", { name: "Pages" })).toBeVisible()
    expect(screen.queryByRole("tab", { name: "Outline" })).toBeNull()
  })
})

describe("zoom pane keys", () => {
  /** Content 300px tall and as wide as its 100px box, scrolled `top` down it. */
  const box = (top: number) =>
    ({
      scrollTop: top,
      scrollHeight: 300,
      clientHeight: 100,
      scrollLeft: 0,
      scrollWidth: 100,
      clientWidth: 100,
    }) as Element

  it.each([
    ["ArrowDown", false, 100, "ltr", { scroll: { top: 40, left: 0 } }],
    ["ArrowDown", false, 200, "ltr", { turn: "next" }],
    ["PageDown", false, 100, "ltr", { scroll: { top: 60, left: 0 } }],
    [" ", false, 200, "ltr", { turn: "next" }],
    [" ", true, 0, "ltr", { turn: "previous" }],
    ["PageUp", false, 100, "ltr", { scroll: { top: -60, left: 0 } }],
    ["ArrowUp", false, 0, "ltr", { turn: "previous" }],
    ["ArrowRight", false, 100, "ltr", { turn: "next" }],
    ["ArrowRight", false, 100, "rtl", { turn: "previous" }],
    ["Home", false, 100, "ltr", { turn: "first" }],
    ["End", false, 100, "ltr", { turn: "last" }],
    ["a", false, 200, "ltr", undefined],
  ])("%s (shift %s) at %ipx in %s", (key, shiftKey, top, dir, expected) => {
    document.documentElement.dir = dir
    try {
      expect(keyAction({ key, shiftKey }, box(top))).toEqual(expected)
    } finally {
      document.documentElement.dir = ""
    }
  })
})

describe("tabs", () => {
  /** Three tabs, the second selected, as a parent that follows the choice. */
  function Sheets() {
    const [selected, setSelected] = useState("deals")
    return (
      <Tabs
        label="Sheets"
        tabs={[
          { name: "leads", label: "Leads" },
          { name: "deals", label: "Deals" },
          { name: "summary", label: "Summary" },
        ]}
        selected={selected}
        onSelect={setSelected}
      >
        {selected}
      </Tabs>
    )
  }

  it.each([
    ["ltr", "{ArrowRight}", "Summary"],
    ["ltr", "{ArrowLeft}", "Leads"],
    ["rtl", "{ArrowLeft}", "Summary"],
    ["rtl", "{ArrowRight}", "Leads"],
  ])(
    "in %s, %s moves to the tab beside it in reading order",
    async (dir, key, reached) => {
      document.documentElement.dir = dir
      onTestFinished(() => {
        document.documentElement.dir = ""
      })
      const user = userEvent.setup()
      render(<Sheets />)
      await user.click(screen.getByRole("tab", { name: "Deals" }))
      await user.keyboard(key)

      const tab = screen.getByRole("tab", { name: reached })
      expect(tab).toHaveFocus()
      expect(tab).toHaveAttribute("aria-selected", "true")
    }
  )
})
