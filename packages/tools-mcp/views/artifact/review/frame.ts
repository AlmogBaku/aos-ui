import { useEffect, useRef, type RefObject } from "react"
import { z } from "zod"

import {
  COMMENT_LIMITS,
  commentPlaceSchema,
} from "../../../../../shared/presentation/comments"
import {
  EDIT_FORMATS,
  EDIT_LIMIT,
  FRAME_BLOCKS,
  reviewKit,
  type ReviewKit,
} from "./kit"
import {
  installSurface,
  type SurfaceCommand,
  type SurfaceEvent,
  type SurfaceOptions,
} from "./surface"
import { useReviewContext } from "./use-review"

/**
 * The highlights a file's own frame draws with. The frame has none of the
 * view's tokens, so its colors are fixed, translucent enough for either theme.
 */
export const FRAME_HIGHLIGHT_CSS = [
  "::highlight(aos-draft){background-color:rgb(124 58 237/.24);text-decoration:underline solid 2px rgb(124 58 237);text-underline-offset:.25rem}",
  "::highlight(aos-waiting){background-color:rgb(124 58 237/.13);text-decoration:underline dashed 2px rgb(124 58 237);text-underline-offset:.25rem}",
  "::highlight(aos-notsent){background-color:rgb(220 38 38/.13);text-decoration:underline wavy 1.5px rgb(220 38 38);text-underline-offset:.25rem}",
  "::highlight(aos-sent),::highlight(aos-open),::highlight(aos-replied){background-color:rgb(115 115 130/.1);text-decoration:underline solid 1px rgb(115 115 130/.75);text-underline-offset:.25rem}",
  "::highlight(aos-edit-waiting){background-color:rgb(124 58 237/.15)}",
  "::highlight(aos-edit-notsent),::highlight(aos-edit-notapplied){background-color:rgb(220 38 38/.15)}",
  "::highlight(aos-edit-sent),::highlight(aos-edit-open){background-color:rgb(115 115 130/.14)}",
  "::highlight(aos-edit-applied){background-color:rgb(22 163 74/.18)}",
  "[contenteditable=true]{outline:2px solid rgb(124 58 237);outline-offset:2px;border-radius:2px}",
].join("")

/**
 * The relay in an HTML file's frame: once the page has loaded, it runs the
 * review surface over the page's body, reports to the view what the surface
 * reports, and takes commands from the view alone. It decides nothing: a
 * comment exists only once the person writes it in the view's own box.
 */
function installRelay(
  win: Window,
  kit: ReviewKit,
  install: typeof installSurface,
  options: SurfaceOptions
) {
  const parent = win.parent
  let surface: ReturnType<typeof installSurface> | undefined
  const pending: SurfaceCommand[] = []
  const start = () => {
    if (surface) return
    surface = install(
      win,
      win.document.body,
      kit,
      (event) => parent.postMessage(event, "*"),
      options
    )
    parent.postMessage({ type: "aos/ready" }, "*")
    for (const command of pending.splice(0)) surface.handle(command)
  }
  win.addEventListener("message", (event) => {
    if (event.source !== parent) return
    const data = event.data as SurfaceCommand | undefined
    if (!data || typeof data.type !== "string" || !data.type.startsWith("aos/"))
      return
    if (surface) surface.handle(data)
    else pending.push(data)
  })
  if (win.document.readyState === "complete") start()
  else win.addEventListener("load", start)
}

/** The relay's source, for the file's frame, with the kit and surface it runs. */
export function relayScript(options: SurfaceOptions) {
  return `(${installRelay.toString()})(window, (${reviewKit.toString()})(), ${installSurface.toString()}, ${JSON.stringify(options).replaceAll("<", "\\u003c")})`
}

const rect = z.object({
  x: z.number(),
  y: z.number(),
  w: z.number(),
  h: z.number(),
})
const id = z.string().max(64)
const anchor = z.object({
  quote: z.string().max(COMMENT_LIMITS.text),
  prefix: z.string().max(256),
  suffix: z.string().max(256),
})
const place = commentPlaceSchema
  .pick({ line: true, cell: true, block: true })
  .optional()
const selection = {
  anchor,
  rect,
  editable: z.boolean(),
  block: z.string().max(100_000),
  slide: z.number().int().optional(),
  place,
}
const html = z.string().max(200_000)

/**
 * What a file's frame may report. Each report only moves the view's layer:
 * where things are, what is selected, and what an edit the view opened came
 * to. None of it makes a comment.
 */
const frameEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("aos/ready") }),
  z.object({
    type: z.literal("aos/selection"),
    ...z.object(selection).partial().shape,
  }),
  z.object({
    type: z.literal("aos/layout"),
    marks: z
      .array(
        z.object({ id, rect: rect.optional(), slide: z.number().optional() })
      )
      .max(1_000),
    missing: z.array(id).max(1_000),
    draft: rect.optional(),
    slides: z.array(rect).max(1_000).optional(),
    width: z.number(),
    height: z.number(),
  }),
  z.object({ type: z.literal("aos/press"), id }),
  z.object({
    type: z.literal("aos/key"),
    key: z.enum(["comment", "edit", "escape", "link", "bar"]),
    selection: z.object(selection).optional(),
  }),
  z.object({
    type: z.literal("aos/editing"),
    rect,
    formats: z.object({
      b: z.boolean(),
      i: z.boolean(),
      c: z.boolean(),
      href: z.boolean(),
    }),
  }),
  z.object({
    type: z.literal("aos/edited"),
    commit: z.boolean(),
    laid: id.optional(),
    before: html,
    after: html,
    place,
  }),
  z.object({
    type: z.literal("aos/refused"),
    reason: z.enum(["long", "block"]),
  }),
  z.object({ type: z.literal("aos/redrawn"), id }),
  z.object({
    type: z.literal("aos/deck"),
    slide: z.number().int(),
    total: z.number().int(),
    overview: z.boolean(),
    paused: z.boolean(),
  }),
  z.object({
    type: z.literal("aos/blocks"),
    blocks: z
      .array(
        z.object({
          text: z.string().max(EDIT_LIMIT),
          ser: z.string().max(10 * EDIT_LIMIT),
        })
      )
      .max(FRAME_BLOCKS),
  }),
])

/**
 * What a message from the file's own frame reports, or `undefined` for one
 * from anywhere else, or of any other type or shape.
 */
export function frameEvent(
  { source, data }: { source: MessageEventSource | null; data: unknown },
  frame: MessageEventSource | null | undefined
): SurfaceEvent | undefined {
  if (source === null || source !== frame) return undefined
  return frameEventSchema.safeParse(data).data as SurfaceEvent | undefined
}

/**
 * The review relay a file's frame runs while the view can comment on it: an
 * HTML file's, or a Word document's, whose edits keep the same formats.
 */
export const RELAY_SCRIPT = relayScript({
  formats: EDIT_FORMATS.html,
  limit: EDIT_LIMIT,
  frame: true,
  css: FRAME_HIGHLIGHT_CSS,
})

/**
 * The comment layer's side of a file's `frame`: what the frame reports
 * reaches the layer, the layer's commands reach the frame while it `shows`,
 * and the layer counts the person as reviewing while `reviewing` holds.
 */
export function useFrameReview(
  frame: RefObject<HTMLIFrameElement | null>,
  shows: boolean,
  reviewing: boolean
) {
  const review = useReviewContext()
  const latest = useRef(review)
  useEffect(() => {
    latest.current = review
  })
  useEffect(() => {
    const relay = (event: MessageEvent) => {
      const reported = frameEvent(event, frame.current?.contentWindow)
      if (reported) latest.current?.receive(reported)
    }
    window.addEventListener("message", relay)
    return () => window.removeEventListener("message", relay)
  }, [frame])
  useEffect(() => {
    if (!shows) return
    const detach = latest.current?.attach((command) =>
      frame.current?.contentWindow?.postMessage(command, "*")
    )
    return () => detach?.()
  }, [frame, shows])
  useEffect(() => {
    if (!reviewing) return
    latest.current?.setReviewing(true)
    return () => latest.current?.setReviewing(false)
  }, [reviewing])
}
