import { useEffect, useMemo, useRef, useState, type RefObject } from "react"
import { z } from "zod"

import {
  AGENT_HTML_DOMAINS,
  ARTIFACT_VIEW_HOST_META,
} from "../../../../shared/presentation/views"
import type { ViewLabels } from "../locale"
import { cn } from "../ui/cn"
import { Tabs } from "../ui/tabs"
import type { ViewApp } from "../view"
import { Code } from "./code"
import { CopyOver } from "./copy-button"
import { DOCX_FAILED } from "./docx-frame"
import { EDIT_FORMATS } from "./review/edits"
import { FRAME_HIGHLIGHT_CSS, frameEvent, relayScript } from "./review/frame"
import { EDIT_LIMIT } from "./review/kit"
import { ReviewOverlay } from "./review/layer"
import { runsScripts } from "./review/scripts"
import { useReviewContext } from "./review/use-review"
import { MAX_ZOOM } from "./zoom"

type HtmlTab = "preview" | "review" | "source"

const CDNS = AGENT_HTML_DOMAINS.join(" ")

/**
 * What Agent HTML may do: run its own inline scripts and styles, load scripts,
 * styles, and fonts from the public CDNs `AGENT_HTML_DOMAINS` names, and show
 * images and media from `data:` and `blob:` addresses. It connects to nothing
 * and reaches no other host, frame, form, or plugin. Its frame also inherits
 * the view's own policy, which only narrows this one.
 *
 * In addition to this CSP, `installStandIns` is injected before the page's
 * own scripts and gives it in-memory `localStorage` and `sessionStorage` for
 * the life of the preview. Where the view keeps the file's storage, on its
 * stable origin (`agentStorage`), `localStorage` instead starts from what the
 * view saved for the file and posts an `aos/storage` message after each
 * change, which the view saves. `https:` link clicks and `window.open`
 * calls post an `aos/openLink` message to the view (via `parent.postMessage`);
 * the view calls `ui/open-link` to open the URL in the workspace.
 */
export const AGENT_HTML_CSP = [
  "default-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  `script-src 'unsafe-inline' ${CDNS}`,
  `style-src 'unsafe-inline' ${CDNS}`,
  "img-src data: blob:",
  "media-src data: blob:",
  `font-src data: ${CDNS}`,
  "connect-src 'none'",
  "frame-src 'none'",
].join("; ")

/**
 * Zooms the file's own page with Ctrl and the wheel, which is also how a
 * trackpad pinch arrives, from fitted up to the view's `MAX_ZOOM` times that.
 * A page that fits itself to its frame names the zoom that fits as its root's
 * `data-fit`; any other page fits at 1. A wheel over the frame never reaches
 * the view, and unhandled it would zoom the whole page instead.
 */
export const ZOOM_SCRIPT = `addEventListener("wheel", (event) => {
  if (!event.ctrlKey) return
  event.preventDefault()
  const root = document.documentElement
  const fit = Number(root.dataset.fit || 1)
  const delta = Math.min(Math.max(event.deltaY, -25), 25)
  const zoom = Number(root.style.zoom || fit) * Math.exp(-delta / 100)
  root.style.zoom = String(Math.min(Math.max(zoom, fit), fit * ${MAX_ZOOM}))
}, { passive: false })`

/** The message the file's frame sends the view for a link the file opens. */
export const AGENT_LINK = "aos/openLink"

/**
 * The message the file's frame sends the view after each change to its
 * `localStorage`, with every value it then holds.
 */
export const AGENT_STORAGE = "aos/storage"

/**
 * The most one file's saved values may take, as the length of their JSON: a
 * small share of the few megabytes a browser keeps for one origin, which the
 * artifact view's stable origin shares among every file it saves.
 */
export const AGENT_STORAGE_LIMIT = 64 * 1024

/** A file's saved `localStorage` values, by key. */
export type SavedItems = Record<string, string>

const savedItemsSchema = z.record(z.string(), z.string())

/** What the stand-ins replace and reach in the file's window. */
export type AgentWindow = Pick<
  Window,
  "localStorage" | "sessionStorage" | "addEventListener" | "open"
> & { parent: Pick<Window, "postMessage"> }

/** The messages the stand-ins send, and what the file's storage starts from. */
export type StandInOptions = {
  linkType: string
  storageType: string
  /** Whether the view keeps the file's `localStorage`, from `saved` on. */
  persists: boolean
  /** The file's saved values, which a kept `localStorage` starts with. */
  saved: SavedItems
  /** The longest JSON a kept `localStorage`'s values may take. */
  limit: number
}

/**
 * Stands in for what the file's opaque origin takes from it. Web storage
 * lives in memory for the life of the preview. Where the view `persists` the
 * file's `localStorage`, it starts from `saved` instead and, after each
 * change, sends the view every value it holds as a `storageType` message; a
 * change that would take their JSON past `limit` throws as a full storage
 * does and changes nothing. A click on an https link the page left to the
 * browser, and `window.open` with an https address, go up to the view as a
 * `linkType` message; any other address stays the page's own. The file's
 * frame runs it from its source, so it reaches nothing outside itself.
 */
export function installStandIns(
  page: AgentWindow,
  { linkType, storageType, persists, saved, limit }: StandInOptions
) {
  // As the standard does, it keeps every key and value as a string. `keep`
  // sees each change before it takes effect, and refuses it by throwing.
  const memory = (
    initial: Iterable<[string, string]>,
    keep: (items: Map<string, string>) => void
  ) => {
    let items = new Map(initial)
    const change = (edit: (next: Map<string, string>) => void) => {
      const next = new Map(items)
      edit(next)
      keep(next)
      items = next
    }
    return {
      get length() {
        return items.size
      },
      key: (index: number) => [...items.keys()][index] ?? null,
      getItem: (key: string) => items.get(String(key)) ?? null,
      setItem: (key: string, value: string) =>
        change((next) => next.set(String(key), String(value))),
      removeItem: (key: string) => change((next) => next.delete(String(key))),
      clear: () => change((next) => next.clear()),
    }
  }
  const send = (next: Map<string, string>) => {
    const items = Object.fromEntries(next)
    if (JSON.stringify(items).length > limit)
      throw new DOMException(
        "This file's share of storage is full",
        "QuotaExceededError"
      )
    page.parent.postMessage({ type: storageType, items }, "*")
  }
  const inMemory = () => memory([], () => undefined)
  Object.defineProperties(page, {
    localStorage: {
      value: persists ? memory(Object.entries(saved), send) : inMemory(),
    },
    sessionStorage: { value: inMemory() },
  })
  const relay = (address: unknown) => {
    let url: URL
    try {
      url = new URL(String(address))
    } catch {
      return false
    }
    if (url.protocol !== "https:") return false
    page.parent.postMessage({ type: linkType, url: url.href }, "*")
    return true
  }
  page.addEventListener("click", (event) => {
    const link =
      event.target instanceof Element ? event.target.closest("a[href]") : null
    if (link && !event.defaultPrevented && relay(link.getAttribute("href")))
      event.preventDefault()
  })
  page.open = (address) => {
    relay(address)
    return null
  }
}

/**
 * The stand-ins as the file's frame runs them, on its own window, from what
 * `storage` holds for the file, if the view keeps it, with `<` escaped so that
 * no value closes the script.
 */
export function standInsScript(storage: AgentStorage | undefined) {
  const options: StandInOptions = {
    linkType: AGENT_LINK,
    storageType: AGENT_STORAGE,
    persists: storage !== undefined,
    saved: storage?.load() ?? {},
    limit: AGENT_STORAGE_LIMIT,
  }
  return `(${installStandIns.toString()})(window, ${JSON.stringify(options).replaceAll("<", "\\u003c")})`
}

const agentMessageSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal(AGENT_LINK),
    url: z.url({ protocol: /^https$/u }),
  }),
  z.object({ type: z.literal(AGENT_STORAGE), items: savedItemsSchema }),
  z.object({ type: z.literal(DOCX_FAILED) }),
])

/** A message a file's frame may send the view. */
export type AgentMessage = z.infer<typeof agentMessageSchema>

/** What Agent HTML's frame may ask: to open a link, or to save its values. */
export const AGENT_HTML_MESSAGES = [AGENT_LINK, AGENT_STORAGE] as const

/**
 * What a message from the file's own frame asks of the view, among the types
 * `accepts` names for that frame: to open an https address, to save the
 * file's values, or that its document could not be drawn; `undefined` for a
 * message from anywhere else, of any other type or shape, or for any other
 * scheme.
 */
export function agentMessage<Type extends AgentMessage["type"]>(
  { source, data }: { source: MessageEventSource | null; data: unknown },
  frame: MessageEventSource | null | undefined,
  accepts: readonly Type[]
): Extract<AgentMessage, { type: Type }> | undefined {
  if (source === null || source !== frame) return undefined
  const message = agentMessageSchema.safeParse(data).data
  return message && (accepts as readonly string[]).includes(message.type)
    ? (message as Extract<AgentMessage, { type: Type }>)
    : undefined
}

/** A file's id, as its result carries it: `artifactFileId` of its path. */
const FILE_ID = /^[0-9a-f]{16}$/u

/**
 * Where the view saves each file's values: one key per file, apart from any
 * key the view keeps for itself.
 */
const SAVED_KEY_PREFIX = "aos-ui:agent-html:"

/** One file's saved values, in the view's own storage. */
export type AgentStorage = {
  /** What was saved for the file, or nothing when none can be read. */
  load: () => SavedItems
  /**
   * Saves `items` when their JSON fits the limit. A full storage fails this
   * write alone: nothing else saved is evicted.
   */
  save: (items: SavedItems) => void
}

/** The host an origin names, lowercase; `undefined` for an opaque one. */
function hostOf(origin: string) {
  try {
    return new URL(origin).host
  } catch {
    return undefined
  }
}

/**
 * Where the file `fileId`, its own result's, keeps its values: under its own
 * key in the view's `localStorage`, only while the view's origin has exactly
 * `expectedHost`, the stable host the tools server named in its HTML, as DNS
 * compares names, never by its tail or a pattern. The view's document runs
 * from its frame's `srcdoc`, so its origin, not its location, names its
 * host. Anywhere else, and for a result without a `fileId`, it has none, and
 * the file keeps its values in memory for the life of its frame.
 */
export function agentStorage(
  view: { origin: string; localStorage: Pick<Storage, "getItem" | "setItem"> },
  fileId: string | undefined,
  expectedHost: string | undefined,
  limit = AGENT_STORAGE_LIMIT
): AgentStorage | undefined {
  if (
    fileId === undefined ||
    !FILE_ID.test(fileId) ||
    expectedHost === undefined ||
    hostOf(view.origin) !== expectedHost.toLowerCase()
  )
    return undefined
  const key = `${SAVED_KEY_PREFIX}${fileId}`
  return {
    load: () => {
      try {
        return savedItemsSchema.parse(
          JSON.parse(view.localStorage.getItem(key) ?? "{}")
        )
      } catch {
        return {}
      }
    },
    save: (items) => {
      const text = JSON.stringify(items)
      if (text.length > limit) return
      try {
        view.localStorage.setItem(key, text)
      } catch {
        // Full: this write fails, and what is saved stays as it was.
      }
    },
  }
}

/** The host the tools server named in the view's HTML, if it named one. */
function expectedHost() {
  return (
    document
      .querySelector(`meta[name="${ARTIFACT_VIEW_HOST_META}"]`)
      ?.getAttribute("content") ?? undefined
  )
}

/**
 * `html` with `policy` as the first child of its head, so it governs every
 * script the page holds, and `scripts` after it, so they run before the
 * page's own; with a `nonce`, each of them carries it, so a policy that names
 * that nonce runs them and nothing else.
 */
export function withPolicy(
  html: string,
  policy: string,
  scripts: readonly string[],
  nonce?: string
) {
  const document = new DOMParser().parseFromString(html, "text/html")
  const meta = document.createElement("meta")
  meta.httpEquiv = "Content-Security-Policy"
  meta.content = policy
  const elements = scripts.map((source) => {
    const script = document.createElement("script")
    // The `nonce` property is not written back into the HTML.
    if (nonce !== undefined) script.setAttribute("nonce", nonce)
    script.textContent = source
    return script
  })
  document.head.prepend(meta, ...elements)
  return `<!doctype html>${document.documentElement.outerHTML}`
}

/**
 * A frame that runs `html` with its scripts but without the same origin: the
 * page runs in an opaque origin of its own, so it reaches neither this view
 * nor the page around it.
 */
export function SandboxFrame({
  frame,
  html,
  title,
  onLoad,
}: {
  frame: RefObject<HTMLIFrameElement | null>
  html: string
  title: string
  onLoad?: () => void
}) {
  return (
    <iframe
      ref={frame}
      sandbox="allow-scripts"
      srcDoc={html}
      title={title}
      referrerPolicy="no-referrer"
      onLoad={onLoad}
      className="block h-full w-full rounded-md border bg-white"
    />
  )
}

/**
 * The file's frame, which runs it with its scripts. It takes the file's saved
 * values as it mounts, again each time Preview shows after Source, and never
 * on a write, which the frame already holds, so a write never reloads it.
 */
/** The review relay a file's frame runs while the view can comment on it. */
const RELAY_SCRIPT = relayScript({
  formats: EDIT_FORMATS.html,
  limit: EDIT_LIMIT,
  frame: true,
  css: FRAME_HIGHLIGHT_CSS,
})

function AgentFrame({
  frame,
  text,
  storage,
  title,
  relay,
}: {
  frame: RefObject<HTMLIFrameElement | null>
  text: string
  storage: AgentStorage | undefined
  title: string
  relay: boolean
}) {
  const html = useMemo(
    () =>
      withPolicy(text, AGENT_HTML_CSP, [
        ZOOM_SCRIPT,
        standInsScript(storage),
        ...(relay ? [RELAY_SCRIPT] : []),
      ]),
    [text, storage, relay]
  )
  return <SandboxFrame frame={frame} html={html} title={title} />
}

/**
 * An HTML file, run with its scripts in a frame of its own, beside its source
 * highlighted as HTML with a Copy of its own, either `height` pixels tall. The tabs between them sit
 * among the view's controls; the arrow keys, Home, and End move between them.
 * A link the file opens goes to `openLink`; the values it stores are saved
 * under `fileId` where `agentStorage` keeps them.
 *
 * With the comment layer, the frame also runs the review relay. A file that
 * runs scripts of its own gets a Review tab beside Preview, so the page keeps
 * its clicks on Preview; any other file is reviewed in Preview. Moving
 * between the two does not load the page again.
 */
export function HtmlPreview({
  text,
  fileId,
  height,
  labels,
  read,
  openLink,
}: {
  text: string
  fileId: string | undefined
  height: number
  labels: ViewLabels["artifact"]
  read: ViewApp["readServerResource"]
  openLink: ViewApp["openLink"]
}) {
  const review = useReviewContext()
  const on = review?.on === true
  const scripts = useMemo(() => on && runsScripts(text), [on, text])
  const storage = useMemo(
    () => agentStorage(window, fileId, expectedHost()),
    [fileId]
  )
  const [tab, setTab] = useState<HtmlTab>("preview")
  const tabs: HtmlTab[] = scripts
    ? ["preview", "review", "source"]
    : ["preview", "source"]
  const shown = tabs.includes(tab) ? tab : "preview"
  const reviewing = on && shown === (scripts ? "review" : "preview")
  const frame = useRef<HTMLIFrameElement>(null)
  const latest = useRef(review)
  useEffect(() => {
    latest.current = review
  })
  useEffect(() => {
    const relay = (event: MessageEvent) => {
      const message = agentMessage(
        event,
        frame.current?.contentWindow,
        AGENT_HTML_MESSAGES
      )
      if (message?.type === AGENT_LINK)
        void openLink({ url: message.url }).catch(() => undefined)
      else if (message?.type === AGENT_STORAGE) storage?.save(message.items)
      else {
        const reported = frameEvent(event, frame.current?.contentWindow)
        if (reported) latest.current?.receive(reported)
      }
    }
    window.addEventListener("message", relay)
    return () => window.removeEventListener("message", relay)
  }, [openLink, storage])
  // The layer speaks to the frame while it shows.
  const framed = shown !== "source"
  useEffect(() => {
    if (!on || !framed) return
    const detach = latest.current?.attach((command) =>
      frame.current?.contentWindow?.postMessage(command, "*")
    )
    return () => detach?.()
  }, [on, framed])
  useEffect(() => {
    latest.current?.setReviewing(reviewing)
  }, [reviewing])
  const waiting =
    (review?.drafts.length ?? 0) +
    (review?.waiting.filter((entry) => entry.item.kind === "reply").length ?? 0)
  return (
    <div className="flex flex-col" style={{ height }}>
      <Tabs
        toolbar
        label={labels.htmlView}
        tabs={tabs.map((name) =>
          name === "review" && review
            ? {
                name,
                label: review.labels.review,
                badge: waiting,
                title: review.labels.reviewLabel(waiting),
              }
            : { name, label: labels[name as "preview" | "source"] }
        )}
        selected={shown}
        onSelect={setTab}
        className="min-h-0 flex-1"
      >
        {framed ? (
          <div
            className={cn("relative h-full", reviewing && review && "pe-10")}
          >
            <AgentFrame
              frame={frame}
              text={text}
              storage={storage}
              title={labels.htmlTitle}
              relay={on}
            />
            {reviewing && review ? (
              <ReviewOverlay review={review} framed />
            ) : null}
          </div>
        ) : (
          <CopyOver text={text} labels={labels} className="h-full">
            <Code
              code={text}
              language="html"
              label={labels.source}
              read={read}
              className="h-full"
            />
          </CopyOver>
        )}
      </Tabs>
    </div>
  )
}
