import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  type CSSProperties,
  type ReactNode,
} from "react"
import ReactMarkdown, { type Components } from "react-markdown"
import remarkGfm from "remark-gfm"

import type { ViewLabels } from "../locale"
import type { ViewApp } from "../view"
import { Code, codeLanguage } from "./code"
import { CopyOver } from "./copy-button"
import { EDIT_FORMATS, markdownBlocks } from "./review/edits"
import { EDIT_LIMIT, kit } from "./review/kit"
import { ReviewOverlay } from "./review/layer"
import { installSurface } from "./review/surface"
import { useReviewContext } from "./review/use-review"

function ignore() {}

const HEADING = "mt-5 mb-2 text-start font-semibold first:mt-0"

/** An element that keeps only its children, in the direction they read. */
function text(
  Tag:
    | "h1"
    | "h2"
    | "h3"
    | "h4"
    | "h5"
    | "h6"
    | "p"
    | "blockquote"
    | "ul"
    | "li"
    | "th"
    | "td",
  className: string
) {
  return function Text({ children }: { children?: ReactNode }) {
    return (
      <Tag dir="auto" className={className}>
        {children}
      </Tag>
    )
  }
}

/**
 * Markdown laid out by the view. Raw HTML in the file stays out, and images
 * show only their alt text, since the view loads nothing by address. A web
 * link opens through the page, so it never moves this frame.
 */
function components(
  openLink: ViewApp["openLink"],
  read: ViewApp["readServerResource"],
  labels: ViewLabels["artifact"]
): Components {
  return {
    h1: text("h1", `${HEADING} text-xl`),
    h2: text("h2", `${HEADING} text-lg`),
    h3: text("h3", `${HEADING} text-base`),
    h4: text("h4", `${HEADING} text-sm`),
    h5: text("h5", `${HEADING} text-sm`),
    h6: text("h6", `${HEADING} text-sm text-muted-foreground`),
    p: text("p", "my-3 text-start first:mt-0 last:mb-0"),
    blockquote: text(
      "blockquote",
      "my-3 ms-0 border-s-4 ps-4 text-start text-muted-foreground"
    ),
    ul: text("ul", "my-3 list-disc ps-6 text-start"),
    ol: ({ start, children }) => (
      <ol
        dir="auto"
        start={start}
        className="my-3 list-decimal ps-6 text-start"
      >
        {children}
      </ol>
    ),
    li: text("li", "mt-1 text-start"),
    th: text("th", "border-b bg-muted px-3 py-2 text-start font-medium"),
    td: text("td", "border-b px-3 py-2 text-start align-top"),
    hr: () => <hr className="my-5 border-t" />,
    table: ({ children }) => (
      <div className="my-3 overflow-x-auto rounded-md border">
        <table className="w-full border-collapse text-xs">{children}</table>
      </div>
    ),
    pre: ({ children }) => <>{children}</>,
    code: ({ className, children }) => {
      const source = String(children)
      const name = /(?:^|\s)language-(\S+)/u.exec(className ?? "")?.[1]
      if (name === undefined && !source.endsWith("\n"))
        return (
          <code
            dir="ltr"
            className="rounded-sm bg-muted px-1 py-0.5 font-mono text-xs"
          >
            {children}
          </code>
        )
      const code = source.replace(/\n$/u, "")
      return (
        <CopyOver
          text={code}
          labels={labels}
          label={labels.copyCode}
          className="my-3"
        >
          <Code
            code={code}
            language={codeLanguage(name)}
            read={read}
            className="max-h-96"
          />
        </CopyOver>
      )
    },
    a: ({ href, children }) =>
      href && /^https?:\/\//iu.test(href) ? (
        <a
          href={href}
          className="text-primary underline underline-offset-2"
          onClick={(event) => {
            event.preventDefault()
            void openLink({ url: href }).catch(ignore)
          }}
        >
          {children}
        </a>
      ) : (
        <span>{children}</span>
      ),
    img: ({ alt }) => <span>{alt ? `[${alt}]` : "[image]"}</span>,
  }
}

/**
 * Markdown in a box that scrolls. In the side panel and full screen it is
 * also the review surface: selecting text offers a comment or an edit, and
 * the layer draws over it.
 */
export function Markdown({
  source,
  label,
  openLink,
  read,
  labels,
  style,
}: {
  source: string
  label: string
  openLink: ViewApp["openLink"]
  read: ViewApp["readServerResource"]
  labels: ViewLabels["artifact"]
  style: CSSProperties
}) {
  const review = useReviewContext()
  const on = review?.on === true
  const parts = useMemo(
    () => components(openLink, read, labels),
    [openLink, read, labels]
  )
  // One element per version, which React never reconciles under the edits
  // the layer lays over its blocks.
  const rendered = useMemo(
    () => (
      <ReactMarkdown
        key={source}
        remarkPlugins={[remarkGfm]}
        components={parts}
      >
        {source}
      </ReactMarkdown>
    ),
    [source, parts]
  )
  const root = useRef<HTMLDivElement>(null)
  const wrapper = useRef<HTMLDivElement>(null)
  const latest = useRef(review)
  useEffect(() => {
    latest.current = review
  })
  useLayoutEffect(() => {
    if (on && root.current)
      latest.current?.setMarkdownBlocks(source, markdownBlocks(root.current))
  }, [on, rendered, source])
  useEffect(() => {
    if (!on || !root.current || !wrapper.current) return
    const surface = installSurface(
      window,
      root.current,
      kit,
      (event) => latest.current?.receive(event),
      { formats: EDIT_FORMATS.markdown, limit: EDIT_LIMIT, frame: false },
      wrapper.current
    )
    const detach = latest.current?.attach(surface.handle)
    latest.current?.setReviewing(true)
    return () => {
      latest.current?.setReviewing(false)
      detach?.()
      surface.destroy()
    }
  }, [on])
  return (
    <div
      tabIndex={0}
      role="region"
      aria-label={label}
      aria-description={on ? review?.labels.keys : undefined}
      style={style}
      className="overflow-auto rounded-md bg-muted/40 p-4 text-sm leading-6 outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      onClick={(event) => {
        // A link the layer drew is the file's, and opens as its others do.
        const link = (event.target as Element).closest?.("a[href]")
        if (!link || event.defaultPrevented) return
        event.preventDefault()
        const href = link.getAttribute("href") ?? ""
        if (/^https?:\/\//iu.test(href))
          void openLink({ url: href }).catch(ignore)
      }}
    >
      <div
        ref={wrapper}
        data-review-root=""
        className={on ? "relative pe-10" : undefined}
      >
        <div ref={root}>{rendered}</div>
        {on && review ? <ReviewOverlay review={review} /> : null}
      </div>
    </div>
  )
}
