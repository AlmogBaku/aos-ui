import { ChevronLeft, ChevronRight, PanelLeft } from "lucide-react"
import {
  PDFWorker,
  TextLayer,
  getDocument,
  type PDFDocumentLoadingTask,
  type PDFDocumentProxy,
  type PDFPageProxy,
} from "pdfjs-dist"
import {
  memo,
  useCallback,
  useContext,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type Ref,
} from "react"

import {
  PDFJS_RESOURCE_URI,
  PDFJS_WORKER_FILE,
} from "../../../../shared/presentation/views"
import type { ViewLabels } from "../locale"
import { cn } from "../ui/cn"
import { IconButton } from "../ui/icon-button"
import { Status } from "../ui/status"
import { Compact } from "../ui/toolbar"
import type { ViewApp } from "../view"
import { bytesOf } from "./file"
import { PdfSidebar } from "./pdf-sidebar"
import styles from "./pdf-preview.module.css"
import { ReviewOverlay } from "./review/layer"
import { useSurface } from "./review/reviewed"
import type { Room } from "./room"
import { ZoomPane, type Space, type Turn } from "./zoom"

type Read = ViewApp["readServerResource"]
type Labels = ViewLabels["artifact"]

/** Where pdf.js's character maps, fonts, and decoders live on the server. */
const DATA_URLS = {
  cMapUrl: `${PDFJS_RESOURCE_URI}cmaps/`,
  standardFontDataUrl: `${PDFJS_RESOURCE_URI}standard_fonts/`,
  wasmUrl: `${PDFJS_RESOURCE_URI}wasm/`,
}

type DataKind = keyof typeof DATA_URLS

/** The largest canvas iOS Safari draws, which pdf.js's own viewer keeps to. */
const MAX_CANVAS_PIXELS = 2 ** 24

/**
 * The factory pdf.js asks for its data by name. The sandbox fetches nothing,
 * so each request becomes a `resources/read` to the server.
 */
function resourceDataFactory(read: Read) {
  return class ResourceDataFactory {
    readonly #urls: Record<DataKind, string>

    constructor(urls: Record<DataKind, string>) {
      this.#urls = urls
    }

    async fetch({ kind, filename }: { kind: DataKind; filename: string }) {
      return bytesOf(await read({ uri: `${this.#urls[kind]}${filename}` }))
    }
  }
}

let worker: Promise<PDFWorker> | undefined

/**
 * pdf.js's worker, started once and shared by every document. The sandbox
 * loads no script by address, so the view reads the worker's text from the
 * server and starts it from a blob URL; it counts as started once it says
 * it is ready.
 */
function pdfWorker(read: Read) {
  worker ??= read({ uri: `${PDFJS_RESOURCE_URI}${PDFJS_WORKER_FILE}` })
    .then(
      (script) =>
        new Promise<PDFWorker>((resolve, reject) => {
          const port = new Worker(
            URL.createObjectURL(
              new Blob([bytesOf(script)], { type: "text/javascript" })
            )
          )
          port.addEventListener(
            "message",
            () => resolve(PDFWorker.create({ port })),
            { once: true }
          )
          port.addEventListener(
            "error",
            () => reject(new Error("pdf.js's worker did not start")),
            { once: true }
          )
        })
    )
    .catch((error: unknown) => {
      worker = undefined
      throw error
    })
  return worker
}

/** How long a zoom rests before the page is drawn again at its new scale. */
const SETTLE_MS = 150

/** A narrower room lays the sidebar over the page instead of beside it. */
const SIDEBAR_BESIDE_WIDTH = 480

/** The space around each page at fit, in CSS pixels; it zooms with them. */
const PAGE_GAP = 12

/** A page's own size, unzoomed, in PDF units. */
type PageSize = { width: number; height: number }

/** US Letter, for a file whose first page does not open. */
const DEFAULT_SIZE: PageSize = { width: 612, height: 792 }

/**
 * Where a page falls down the column, in CSS pixels from its top, with the
 * space above it as its own.
 */
export type PagePlace = { top: number; height: number }

/** Each page as wide as `width`, one under another, `gap` above each. */
export function columnOf(
  sizes: readonly PageSize[],
  width: number,
  gap: number
): PagePlace[] {
  let top = 0
  return sizes.map((size) => {
    const place = { top, height: gap + (width * size.height) / size.width }
    top += place.height
    return place
  })
}

/** The number of the page at `y` down the column. */
export function pageAt(column: readonly PagePlace[], y: number) {
  const below = column.findIndex(({ top }) => top > y)
  return Math.max(below < 0 ? column.length : below, 1)
}

/**
 * The first and last page to draw with `top` scrolled to: those on screen or
 * within a screen of it, so a page is ready as it scrolls in and a long file
 * holds only a few.
 */
export function drawnPages(
  column: readonly PagePlace[],
  top: number,
  height: number
): [first: number, last: number] {
  return [pageAt(column, top - height), pageAt(column, top + 2 * height)]
}

/**
 * Every page's size. The first page's stands in for the rest until they are
 * read, so a long file shows at once.
 */
function usePageSizes(pdf: PDFDocumentProxy) {
  const [sizes, setSizes] = useState<PageSize[]>([])
  useEffect(() => {
    let cancelled = false
    const sizeOf = (page: number, otherwise: PageSize) =>
      pdf.getPage(page).then(
        (pdfPage): PageSize => {
          const { width, height } = pdfPage.getViewport({ scale: 1 })
          return { width, height }
        },
        () => otherwise
      )
    void sizeOf(1, DEFAULT_SIZE).then(async (first) => {
      if (cancelled) return
      const pages = Array.from({ length: pdf.numPages }, (_, i) => i + 1)
      setSizes(pages.map(() => first))
      const all = await Promise.all(pages.map((page) => sizeOf(page, first)))
      if (!cancelled) setSizes(all)
    })
    return () => {
      cancelled = true
    }
  }, [pdf])
  return sizes
}

/**
 * One page at its place in the column, with its text laid over it for
 * selection and screen readers. A page is drawn off screen and shown once
 * whole; while a zoom settles, the drawn page and its text scale together.
 * `onText` hears when its text is there and when it goes.
 */
const PdfSheet = memo(function PdfSheet({
  pdf,
  page,
  top,
  left,
  width,
  height,
  onText,
}: {
  pdf: PDFDocumentProxy
  page: number
  top: number
  left: number
  width: number
  height: number
  onText: (page: number, there: boolean) => void
}) {
  const [pdfPage, setPdfPage] = useState<PDFPageProxy>()
  const canvas = useRef<HTMLCanvasElement>(null)
  const text = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let cancelled = false
    void pdf.getPage(page).then(
      (loaded) => {
        if (!cancelled) setPdfPage(loaded)
      },
      () => undefined
    )
    return () => {
      cancelled = true
    }
  }, [pdf, page])

  // Out of reach, the page lets go of its pixels at once, as iOS Safari keeps
  // a dropped canvas's for a while, and of its marks before the next paint.
  useLayoutEffect(() => {
    const target = canvas.current!
    return () => {
      target.width = 0
      target.height = 0
      onText(page, false)
    }
  }, [page, onText])

  const scale = pdfPage ? width / pdfPage.getViewport({ scale: 1 }).width : 0
  const [drawn, setDrawn] = useState(scale)
  useEffect(() => {
    const settle = setTimeout(() => setDrawn(scale), SETTLE_MS)
    return () => clearTimeout(settle)
  }, [scale])

  useEffect(() => {
    if (!pdfPage || drawn <= 0) return
    const viewport = pdfPage.getViewport({ scale: drawn })
    const ratio = Math.min(
      window.devicePixelRatio || 1,
      Math.sqrt(MAX_CANVAS_PIXELS / (viewport.width * viewport.height))
    )
    const offscreen = document.createElement("canvas")
    offscreen.width = Math.floor(viewport.width * ratio)
    offscreen.height = Math.floor(viewport.height * ratio)
    const drawing = pdfPage.render({
      canvas: offscreen,
      viewport,
      transform: [ratio, 0, 0, ratio, 0, 0],
    })
    const layer = document.createElement("div")
    layer.className = styles.textLayer!
    const textLayer = new TextLayer({
      textContentSource: pdfPage.streamTextContent(),
      container: layer,
      viewport,
    })
    let cancelled = false
    // A page scrolled away or zoomed mid-draw cancels the draw, which rejects.
    Promise.all([drawing.promise, textLayer.render()])
      .then(
        () => {
          if (cancelled) return
          const target = canvas.current!
          target.width = offscreen.width
          target.height = offscreen.height
          target.getContext("2d")!.drawImage(offscreen, 0, 0)
          text.current!.replaceChildren(layer)
          onText(page, true)
        },
        () => undefined
      )
      .finally(() => {
        offscreen.width = 0
        offscreen.height = 0
      })
    return () => {
      cancelled = true
      drawing.cancel()
      textLayer.cancel()
    }
  }, [pdfPage, page, drawn, onText])

  return (
    <div
      data-page={page}
      className={`${styles.page} bg-white shadow-md ring-1 ring-border`}
      style={
        {
          top,
          left,
          width,
          height,
          // pdf.js sizes the text layer and each run of text by this
          // factor, so the text keeps to the page as it scales.
          "--total-scale-factor": scale * (pdfPage?.userUnit ?? 1),
        } as CSSProperties
      }
    >
      <canvas ref={canvas} aria-hidden="true" />
      <div ref={text} />
    </div>
  )
})

/** Goes to a page of the column. */
type GoTo = (page: number) => void

/**
 * Every page in one column, each as wide as the space and zoomed, of which
 * only those near the screen are drawn. It reports the page in the middle of
 * the screen as the reader scrolls, or the one `goTo` last went to until they
 * do, and keeps the reader's place as the column's size changes. In the side
 * panel and full screen the pages' text is one review surface, the layer
 * drawn over the column.
 */
function PdfColumn({
  pdf,
  space,
  zoom,
  ref,
  onPage,
}: {
  pdf: PDFDocumentProxy
  space: Space
  zoom: number
  ref: Ref<GoTo>
  onPage: (page: number) => void
}) {
  const sizes = usePageSizes(pdf)
  const gap = PAGE_GAP * zoom
  const width = Math.max(space.width * zoom - 2 * gap, 0)
  const column = useMemo(() => columnOf(sizes, width, gap), [sizes, width, gap])
  const end = column.at(-1)
  const [[first, last], setDrawn] = useState<[number, number]>([1, 1])
  const container = useRef<HTMLDivElement>(null)
  // ZoomPane's element the column scrolls in.
  const scroller = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    scroller.current = container.current!.parentElement
  }, [])
  // The page at the top of the screen, and how much of it is above.
  const reading = useRef({ page: 1, above: 0 })
  // Where `goTo` left the column, until the reader scrolls from there.
  const wentTo = useRef<number | undefined>(undefined)

  const draw = useCallback(() => {
    const box = scroller.current
    if (!box || !column.length) return
    const next = drawnPages(column, box.scrollTop, box.clientHeight)
    setDrawn((now) => (now[0] === next[0] && now[1] === next[1] ? now : next))
  }, [column])

  // Puts the page being read back where it was on screen.
  const settle = useCallback(() => {
    const box = scroller.current
    const place = column[reading.current.page - 1]
    if (!box || !place) return
    box.scrollTop = place.top + reading.current.above * place.height
    if (wentTo.current !== undefined) wentTo.current = box.scrollTop
    draw()
  }, [column, draw])
  // ZoomPane then moves a zoomed column to keep the zoom's own point in place.
  useLayoutEffect(settle, [settle])

  const goTo = useCallback(
    (page: number) => {
      reading.current = { page, above: 0 }
      wentTo.current = 0
      settle()
    },
    [settle]
  )
  useImperativeHandle(ref, () => goTo, [goTo])

  useEffect(() => {
    const box = scroller.current
    if (!box || !column.length) return
    const scrolled = () => {
      draw()
      const { scrollTop, clientHeight } = box
      if (
        wentTo.current !== undefined &&
        Math.abs(scrollTop - wentTo.current) <= 1
      )
        return
      wentTo.current = undefined
      const page = pageAt(column, scrollTop)
      const { top, height } = column[page - 1]!
      reading.current = { page, above: (scrollTop - top) / height }
      onPage(pageAt(column, scrollTop + clientHeight / 2))
    }
    box.addEventListener("scroll", scrolled, { passive: true })
    const resized = new ResizeObserver(draw)
    resized.observe(box)
    return () => {
      box.removeEventListener("scroll", scrolled)
      resized.disconnect()
    }
  }, [column, draw, onPage])

  // The pages whose text is there to mark.
  const [texts, setTexts] = useState<readonly number[]>([])
  const onText = useCallback(
    (page: number, there: boolean) =>
      setTexts((now) =>
        now.includes(page) === there
          ? now
          : there
            ? [...now, page]
            : now.filter((other) => other !== page)
      ),
    []
  )
  const root = useRef<HTMLDivElement>(null)
  const review = useSurface(root, container)
  const setShowing = review?.setShowing
  useEffect(() => {
    if (!setShowing) return
    setShowing({
      pages: texts,
      show: ({ page }) => {
        if (!page || page > pdf.numPages) return
        onPage(page)
        goTo(page)
      },
    })
    return () => setShowing(undefined)
  }, [texts, pdf, goTo, onPage, setShowing])

  return (
    // pdf.js places text by physical offsets, in either direction. The column
    // keeps its own place, so the browser must not adjust it too.
    <div
      ref={container}
      dir="ltr"
      className="relative mx-auto shrink-0 [overflow-anchor:none]"
      style={{
        width: space.width * zoom,
        height: end ? end.top + end.height + gap : 0,
      }}
    >
      <div ref={root}>
        {column.slice(first - 1, last).map(({ top, height }, index) => (
          <PdfSheet
            key={first + index}
            pdf={pdf}
            page={first + index}
            top={top + gap}
            left={gap}
            width={width}
            height={height - gap}
            onText={onText}
          />
        ))}
      </div>
      {review?.on ? (
        <ReviewOverlay
          review={review}
          pageTop={(page) => (column[page - 1]?.top ?? 0) + gap}
        />
      ) : null}
    </div>
  )
}

/**
 * A file's pages in one column that scrolls, as wide as the room and
 * zoomable, with paging and zoom controls among the view's and a sidebar of
 * the file's outline and pages that the reader opens, which slides open
 * beside the pages or over them. Home and End go to the first and last page,
 * and the arrow keys across go to the next and previous.
 */
export function PdfPages({
  pdf,
  labels,
  room,
}: {
  pdf: PDFDocumentProxy
  labels: Labels
  room: Room
}) {
  const pages = pdf.numPages
  const [page, setPage] = useState(1)
  const [sidebar, setSidebar] = useState(false)
  const compact = useContext(Compact)
  const overlay = room.width < SIDEBAR_BESIDE_WIDTH
  const goTo = useRef<GoTo>(null)
  const show = (next: number) => {
    setPage(next)
    goTo.current?.(next)
  }

  const turn = (to: Turn) => {
    const next =
      to === "first"
        ? 1
        : to === "last"
          ? pages
          : page + (to === "next" ? 1 : -1)
    if (next < 1 || next > pages) return false
    show(next)
    return true
  }

  return (
    <ZoomPane
      room={room}
      label={labels.pdfTitle}
      labels={labels}
      fill
      onTurn={turn}
      controls={
        <>
          <IconButton
            label={labels.sidebar}
            expanded={sidebar}
            onClick={() => setSidebar(!sidebar)}
          >
            <PanelLeft className="rtl:-scale-x-100" />
          </IconButton>
          {pages > 1 ? (
            <>
              <IconButton
                label={labels.previousPage}
                disabled={page === 1}
                onClick={() => show(page - 1)}
              >
                <ChevronLeft className="rtl:-scale-x-100" />
              </IconButton>
              <p
                className="m-0 text-xs text-muted-foreground tabular-nums"
                aria-live="polite"
              >
                {compact ? (
                  // Narrow, the page shows as "2/6" and still reads in full.
                  <>
                    <span aria-hidden="true">
                      {labels.pageShort(page, pages)}
                    </span>
                    <span className="sr-only">{labels.page(page, pages)}</span>
                  </>
                ) : (
                  labels.page(page, pages)
                )}
              </p>
              <IconButton
                label={labels.nextPage}
                disabled={page === pages}
                onClick={() => show(page + 1)}
              >
                <ChevronRight className="rtl:-scale-x-100" />
              </IconButton>
            </>
          ) : null}
        </>
      }
      aside={
        // The sidebar's column opens and closes by its width, so the pages
        // beside it narrow and widen in step.
        <div
          className={cn(
            "flex shrink-0 overflow-hidden transition-[width] duration-200 ease-out motion-reduce:transition-none",
            sidebar ? "w-46" : "w-0",
            overlay && "absolute inset-y-0 start-0 z-10"
          )}
        >
          {sidebar ? (
            <PdfSidebar
              pdf={pdf}
              page={page}
              labels={labels}
              onPage={(next) => {
                show(next)
                // Over the pages, the sidebar steps aside once it has led to one.
                if (overlay) setSidebar(false)
              }}
            />
          ) : null}
        </div>
      }
    >
      {(space, zoom) => (
        <PdfColumn
          pdf={pdf}
          space={space}
          zoom={zoom}
          ref={goTo}
          onPage={setPage}
        />
      )}
    </ZoomPane>
  )
}

/**
 * A PDF read with pdf.js. A file pdf.js cannot open, such as one with a
 * password, has no preview.
 */
export function PdfPreview({
  blob,
  read,
  labels,
  room,
}: {
  blob: Blob
  read: Read
  labels: Labels
  room: Room
}) {
  const [loaded, setLoaded] = useState<{
    blob: Blob
    pdf: PDFDocumentProxy | null
  }>()

  useEffect(() => {
    let cancelled = false
    let loading: PDFDocumentLoadingTask | undefined
    void Promise.all([pdfWorker(read), blob.arrayBuffer()])
      .then(([shared, data]) => {
        if (cancelled) return
        loading = getDocument({
          data: new Uint8Array(data),
          worker: shared,
          BinaryDataFactory: resourceDataFactory(read),
          ...DATA_URLS,
          useSystemFonts: false,
          useWorkerFetch: false,
        })
        return loading.promise
      })
      .then(
        (pdf) => {
          if (!cancelled && pdf) setLoaded({ blob, pdf })
        },
        () => {
          if (!cancelled) setLoaded({ blob, pdf: null })
        }
      )
    return () => {
      cancelled = true
      void loading?.destroy()
    }
  }, [blob, read])

  const pdf = loaded?.blob === blob ? loaded.pdf : undefined
  if (pdf === undefined) return <Status>{labels.loading}</Status>
  if (pdf === null) return <Status>{labels.noPreview}</Status>
  return <PdfPages pdf={pdf} labels={labels} room={room} />
}
