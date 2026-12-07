import type { ReadResourceResult } from "@modelcontextprotocol/client"
import { z } from "zod"

import {
  MAX_MCP_APP_FILE_BYTES,
  McpUiCspSchema,
  McpUiDomainSchema,
  viewerFileResult,
  type McpAppView,
} from "@harness-gw/sdk/protocol"
import {
  commentsListInputSchema,
  commentsSaveInputSchema,
  type CommentItem,
} from "@shared/presentation/comments"
import { refusalReason } from "@shared/presentation/file-reads"
import {
  FIXTURE_AOS_UI_MCP_PATH,
  FIXTURE_MCP_APP_FILE_IDS,
  FIXTURE_MCP_APP_FILE_PATHS,
  FIXTURE_MCP_APP_FILES_PATH,
} from "@shared/presentation/views"

import { ArtifactMissingError } from "@/artifacts/browser-artifact-adapter"

import {
  McpAppResourceReadError,
  type McpAppAdapter,
  type McpAppTarget,
} from "../contracts"
import { FIXTURE_ARTIFACT_CATALOG } from "./fixture-artifacts"
import {
  FIXTURE_PRESENTATION_RESULT,
  fixturePresentationCall,
  type FixturePresentationCall,
} from "./fixture-presentations"

export const FIXTURE_MCP_APP_TOOL = "show_launch_board"
const REFRESH_TOOL = "refresh_launch_board"

/** The Session the preview's identities name. */
const FIXTURE_SESSION = "thread-aster-market"

const base64url = (value: unknown) =>
  btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(value))))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/u, "")

/**
 * The identity the gateway would sign for an artifact view, shaped as its
 * token is but signed by nothing: the preview's comment tools read the file
 * id from it and check nothing else.
 */
function fixtureIdentity(path: string) {
  const fileId = FIXTURE_MCP_APP_FILE_IDS.get(path)
  if (fileId === undefined) return undefined
  const expiresAt = "2099-01-01T00:00:00.000Z"
  const claims = {
    sub: "operator",
    agent: "agent-aster",
    session: FIXTURE_SESSION,
    files: { path: fileId },
    exp: Date.parse(expiresAt) / 1000,
  }
  return {
    token: `${base64url({ alg: "none", typ: "JWT" })}.${base64url(claims)}.fixture`,
    expiresAt,
  }
}

/** The files a call's view opens with: their addresses, and a present_artifact view's identity. */
function viewFiles(call: FixturePresentationCall) {
  const { addresses } = withheldFiles(call.args)
  const path = call.args.path
  const identity =
    call.toolName === "present_artifact" && typeof path === "string"
      ? fixtureIdentity(path)
      : undefined
  return { addresses, ...(identity ? { identity } : {}) }
}

/** The file id a comment tool's identity names for its `file` argument. */
function identityFileId(token: string, file: string) {
  try {
    const payload = token.split(".")[1] ?? ""
    const claims: unknown = JSON.parse(
      atob(payload.replaceAll("-", "+").replaceAll("_", "/"))
    )
    const id = z
      .object({ files: z.record(z.string(), z.string()) })
      .parse(claims).files[file]
    return id
  } catch {
    return undefined
  }
}

/**
 * The preview's comment store: each file's items in memory, in the order
 * they came, with every author the person in the preview. It keeps none of
 * the real store's rules.
 */
function fixtureComments() {
  const files = new Map<string, CommentItem[]>()
  const result = (items: CommentItem[]) => ({
    content: [{ type: "text" as const, text: JSON.stringify({ items }) }],
    structuredContent: { items },
  })
  const refused = (text: string) => ({
    content: [{ type: "text" as const, text }],
    isError: true,
  })
  const author = { kind: "operator" as const, self: true }
  return (name: string, args: unknown) => {
    const listed = commentsListInputSchema.safeParse(args)
    const asked = commentsSaveInputSchema.safeParse(args)
    const caller = name === "comments_list" ? listed : asked
    if (!caller.success) return refused("The call does not parse.")
    const fileId = identityFileId(caller.data.identity, caller.data.file)
    if (!fileId) return refused("The identity names no such file.")
    const items = files.get(fileId) ?? []
    files.set(fileId, items)
    if (name === "comments_list" || !asked.success) return result(items)
    const saved: CommentItem[] = []
    for (const op of asked.data.items) {
      if (op.op === "remove") {
        const at = items.findIndex((item) => item.id === op.id)
        if (at >= 0) items.splice(at, 1)
        continue
      }
      if (op.op === "resolve") {
        const item = items.find((entry) => entry.id === op.id)
        if (item && item.kind !== "reply") {
          item.resolved = { by: author, at: new Date().toISOString() }
          saved.push(item)
        }
        continue
      }
      const item = {
        ...op.item,
        id: crypto.randomUUID(),
        author,
        createdAt: new Date().toISOString(),
        session: FIXTURE_SESSION,
      } as CommentItem
      items.push(item)
      saved.push(item)
    }
    return result(saved)
  }
}

/**
 * Withholds a call's files as the gateway does: every top-level string argument
 * that starts with `/` leaves the view's input, which reads the file at an
 * address instead. The preview's tokens never expire.
 */
function withheldFiles(args: FixturePresentationCall["args"]) {
  const toolInput: Record<string, unknown> = {}
  const addresses: Record<string, string> = {}
  for (const [name, value] of Object.entries(args)) {
    if (typeof value !== "string" || !value.startsWith("/")) {
      toolInput[name] = value
      continue
    }
    const basename = value.slice(value.lastIndexOf("/") + 1)
    addresses[name] = new URL(
      `${FIXTURE_MCP_APP_FILES_PATH}/${encodeURIComponent(basename)}`,
      globalThis.location.href
    ).href
  }
  return { toolInput, addresses }
}

/**
 * A deterministic App view that speaks the MCP Apps postMessage protocol by
 * hand: it initializes, shows the tool input and result the host sends, calls
 * one app-only tool, sends one `ui/message`, asks for full screen and back,
 * shows the display mode the host reports, and reports its height. It keeps a
 * value in its own storage, and tries what its sandbox must refuse: a
 * connection through its sandbox page, which shares its origin, and taking
 * that page's frame to an address the view never declared.
 */
const FIXTURE_APP_HTML = `<!doctype html>
<html>
<head>
<style>
  body { margin: 0; padding: 12px; font: 14px/1.5 var(--font-sans, system-ui);
    color: var(--color-text-primary, #222); background: transparent; }
  pre { margin: 4px 0 8px; white-space: pre-wrap; }
  button { font: inherit; margin-inline-end: 8px; }
</style>
</head>
<body>
<h1 style="font-size: 1rem; margin: 0 0 8px">Launch board</h1>
<p>Input</p><pre id="input">…</pre>
<p>Result</p><pre id="result">…</pre>
<button id="refresh" type="button">Refresh board</button>
<button id="ask" type="button">Ask for a summary</button>
<button id="fullscreen" type="button">Fullscreen</button>
<button id="inline" type="button">Inline view</button>
<button id="leave" type="button">Leave the sandbox</button>
<p id="mode">…</p>
<p id="storage">…</p>
<p id="network">…</p>
<p id="status" role="status"></p>
<script>
  let nextId = 1
  const pending = new Map()
  const post = (message) => window.parent.postMessage({ jsonrpc: "2.0", ...message }, "*")
  const request = (method, params) =>
    new Promise((resolve, reject) => {
      const id = nextId++
      pending.set(id, { resolve, reject })
      post({ id, method, params })
    })
  const text = (result) =>
    (result?.content ?? []).map((block) => block.text ?? "").join(" ")
  const reportSize = () =>
    post({ method: "ui/notifications/size-changed",
      params: { height: Math.ceil(document.documentElement.scrollHeight) } })
  const show = (id, value) => {
    document.getElementById(id).textContent = value
    reportSize()
  }
  window.addEventListener("message", (event) => {
    if (event.source !== window.parent) return
    const message = event.data
    if (message?.jsonrpc !== "2.0") return
    if (message.id !== undefined && pending.has(message.id)) {
      const { resolve, reject } = pending.get(message.id)
      pending.delete(message.id)
      message.error ? reject(message.error) : resolve(message.result)
    } else if (message.method === "ui/notifications/tool-input") {
      show("input", JSON.stringify(message.params.arguments))
    } else if (message.method === "ui/notifications/tool-result") {
      show("result", text(message.params))
    } else if (message.method === "ui/notifications/host-context-changed") {
      if (message.params.displayMode) showMode(message.params.displayMode)
    } else if (message.id !== undefined) {
      post({ id: message.id, result: {} })
    }
  })
  document.getElementById("refresh").addEventListener("click", async () => {
    try {
      show("result", text(await request("tools/call",
        { name: "${REFRESH_TOOL}", arguments: {} })))
    } catch {
      show("status", "Refresh failed")
    }
  })
  const showMode = (mode) => show("mode", "Display mode: " + mode)
  const requestMode = (mode) => () =>
    request("ui/request-display-mode", { mode }).then((result) =>
      showMode(result.mode))
  document.getElementById("fullscreen").addEventListener("click",
    requestMode("fullscreen"))
  document.getElementById("inline").addEventListener("click",
    requestMode("inline"))
  try {
    localStorage.setItem("launch-board", "kept")
    show("storage", "Storage: " + localStorage.getItem("launch-board"))
  } catch {
    show("storage", "Storage: refused")
  }
  window.parent.fetch("https://files.invalid/board").then(
    () => show("network", "Network: reached"),
    () => show("network", "Network: refused"))
  // The sandbox page runs the script, so the navigation is its own.
  document.getElementById("leave").addEventListener("click", () => {
    const script = window.parent.document.createElement("script")
    script.textContent = 'location.href = "https://files.invalid/"'
    window.parent.document.body.append(script)
  })
  document.getElementById("ask").addEventListener("click", async () => {
    const result = await request("ui/message", { role: "user",
      content: [{ type: "text", text: "Summarize the launch board" }] })
    show("status", result?.isError ? "Message refused" : "Message sent")
  })
  request("ui/initialize", {
    protocolVersion: "2026-01-26",
    appInfo: { name: "Fixture launch board", version: "1.0.0" },
    appCapabilities: {},
  }).then((result) => {
    showMode(result.hostContext?.displayMode ?? "inline")
    post({ method: "ui/notifications/initialized", params: {} })
    reportSize()
  })
</script>
</body>
</html>`

type RecordedToolsServer = {
  tools: Array<{ name: string; _meta?: { ui?: { resourceUri?: unknown } } }>
  resources: Record<string, ReadResourceResult>
}

/** The `aos-ui` server's recorded answers, read once per preview. */
function recordedToolsServer(): () => Promise<RecordedToolsServer> {
  let recorded: Promise<RecordedToolsServer> | undefined
  return () =>
    (recorded ??= fetch(FIXTURE_AOS_UI_MCP_PATH).then(async (response) => {
      if (!response.ok) throw new Error("The aos-ui server is not recorded")
      return (await response.json()) as RecordedToolsServer
    })).catch((error: unknown) => {
      recorded = undefined
      throw error
    })
}

/** Whether `uri` addresses one of the files the preview serves its views. */
function isFixtureFile(uri: string) {
  try {
    const url = new URL(uri)
    return (
      url.origin === globalThis.location.origin &&
      FIXTURE_MCP_APP_FILE_PATHS.includes(url.pathname)
    )
  } catch {
    return false
  }
}

function base64(bytes: Uint8Array) {
  let binary = ""
  for (let offset = 0; offset < bytes.length; offset += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000))
  return btoa(binary)
}

/**
 * One of the preview's files, read at its address as the `aos-ui` server
 * reads a file address for its view: whole, up to its limit, as base64 typed
 * by the response, or refused for the reason that server would name.
 */
async function readFixtureFile(uri: string): Promise<ReadResourceResult> {
  const response = await fetch(uri, { cache: "no-store" }).catch(
    () => undefined
  )
  if (!response) throw new McpAppResourceReadError("unreachable")
  if (!response.ok)
    throw new McpAppResourceReadError(refusalReason(response.status))
  const bytes = new Uint8Array(await response.arrayBuffer())
  if (bytes.length > MAX_MCP_APP_FILE_BYTES)
    throw new McpAppResourceReadError("tooLarge")
  return {
    contents: [
      {
        uri,
        mimeType:
          response.headers.get("content-type") ?? "application/octet-stream",
        blob: base64(bytes),
      },
    ],
  }
}

/** The viewer a published attachment opens in, as the gateway configures it by default. */
const ARTIFACT_VIEWER = "ui://aos-ui/artifact"

const DeclaredUiSchema = z.object({
  csp: McpUiCspSchema.optional(),
  domain: McpUiDomainSchema.optional(),
})

/**
 * What a recorded view's `_meta.ui` declares that the gateway hands its host:
 * its policy, and the stable origin it asks for, which the host applies only
 * when its stable origins are on.
 */
function declaredUi(
  content: ReadResourceResult["contents"][number]
): Pick<McpAppView, "csp" | "domain"> {
  const ui = DeclaredUiSchema.safeParse(content._meta?.ui).data
  return {
    ...(ui?.csp ? { csp: ui.csp } : {}),
    ...(ui?.domain ? { domain: ui.domain } : {}),
  }
}

/**
 * A published attachment's one file, at the address the preview serves it
 * from, and its `fileId`. An id the catalog lacks is gone, as a pruned
 * attachment is; one whose bytes are inline has no address the sandboxed
 * viewer could fetch.
 */
function attachmentFile(artifactId: string) {
  const artifact = Object.values(FIXTURE_ARTIFACT_CATALOG.examples).find(
    ({ id }) => id === artifactId
  )
  if (!artifact) throw new ArtifactMissingError()
  if (artifact.source.type !== "provider")
    throw new Error("Fixture attachment has no served file")
  const { reference } = artifact.source
  return {
    artifact,
    fileId: FIXTURE_MCP_APP_FILE_IDS.get(reference),
    addresses: {
      path: new URL(reference, globalThis.location.href).href,
    },
  }
}

/** A published attachment's view: the recorded viewer, given the file's name and type. */
async function attachmentView(
  server: RecordedToolsServer,
  artifactId: string
): Promise<McpAppView> {
  const { artifact, fileId, addresses } = attachmentFile(artifactId)
  const content = server.resources[ARTIFACT_VIEWER]?.contents[0]
  if (!content || !("text" in content))
    throw new Error("The artifact viewer is not recorded")
  return {
    html: content.text,
    ...declaredUi(content),
    toolInput: {},
    toolResult: viewerFileResult({
      filename: artifact.filename,
      mimeType: artifact.mimeType,
      fileId,
    }),
    files: { addresses },
  }
}

/** The view a presentation call's tool declares, as its server serves it. */
async function presentationView(
  server: RecordedToolsServer,
  call: FixturePresentationCall
): Promise<McpAppView> {
  const tool = server.tools.find(({ name }) => name === call.toolName)
  const uri = tool?._meta?.ui?.resourceUri
  const content =
    typeof uri === "string" ? server.resources[uri]?.contents[0] : undefined
  if (!content || !("text" in content))
    throw new Error(`${call.toolName} declares no recorded view`)
  const { toolInput } = withheldFiles(call.args)
  const files = viewFiles(call)
  return {
    html: content.text,
    ...declaredUi(content),
    toolInput,
    ...(Object.keys(files.addresses).length ? { files } : {}),
    toolResult: call.result ?? {
      content: [
        { type: "text", text: JSON.stringify(FIXTURE_PRESENTATION_RESULT) },
      ],
    },
  }
}

/**
 * Serves the preview's Apps: charts, maps and stats through the real
 * `aos-ui` server's recorded `tools/list` and `resources/read`, one launch
 * board whose every refresh answers the next numbered board, and each
 * published attachment in the recorded artifact viewer, which calls no tool.
 * A view's read of one of the preview's file addresses is answered from the
 * file, as the gateway and the `aos-ui` server answer it.
 */
export function createFixtureMcpAppAdapter(): McpAppAdapter {
  const server = recordedToolsServer()
  const comments = fixtureComments()
  let refreshes = 0
  return {
    async open(target: McpAppTarget) {
      if ("artifactId" in target)
        return attachmentView(await server(), target.artifactId)
      const { toolCallId } = target
      const presentation = fixturePresentationCall(toolCallId)
      if (presentation) return presentationView(await server(), presentation)
      if (toolCallId !== `fixture-${FIXTURE_MCP_APP_TOOL}`)
        throw new Error("Fixture tool call has no App view")
      return {
        html: FIXTURE_APP_HTML,
        prefersBorder: true,
        toolInput: { board: "launch" },
        toolResult: {
          content: [{ type: "text", text: "3 of 5 launch tasks are done." }],
        },
      }
    },
    async callTool(input) {
      if ("artifactId" in input)
        throw new Error("A published attachment's view calls no tool")
      const { name } = input
      if (name === "comments_list" || name === "comments_save")
        return comments(name, input.arguments)
      if (name !== REFRESH_TOOL)
        return {
          content: [{ type: "text", text: `Unknown tool ${name}` }],
          isError: true,
        }
      refreshes += 1
      return {
        content: [
          {
            type: "text",
            text: `Board refreshed (${refreshes}): 4 of 5 done.`,
          },
        ],
      }
    },
    async readResource({ uri }) {
      if (isFixtureFile(uri)) return readFixtureFile(uri)
      const recorded = uri.startsWith("ui://aos-ui/")
        ? (await server()).resources[uri]
        : undefined
      return (
        recorded ?? { contents: [{ uri, mimeType: "text/plain", text: "" }] }
      )
    },
    async renewFiles(target) {
      if ("artifactId" in target)
        return { addresses: attachmentFile(target.artifactId).addresses }
      const presentation = fixturePresentationCall(target.toolCallId)
      return presentation ? viewFiles(presentation) : { addresses: {} }
    },
    // The preview runs no model, so it takes nothing for one, as a runtime
    // with nowhere to put it answers.
    async updateModelContext() {
      throw new Error("The preview takes no model context")
    },
  }
}
