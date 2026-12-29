import {
  useEffect,
  useRef,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from "react"

import { cn } from "../../ui/cn"
import { editFormats } from "./edits"
import { EDIT_LIMIT, kit } from "./kit"
import { ReviewOverlay } from "./layer"
import { installSurface } from "./surface"
import { useReviewContext } from "./use-review"

/**
 * The review surface over `root` while the layer is on, its boxes measured
 * from `container`, which holds the layer's overlay beside `root`, never in
 * it, and its keys read on `region`, the focusable region around `root`,
 * else on `root`. Code names each selection's line.
 */
export function useSurface(
  root: RefObject<HTMLElement | null>,
  container: RefObject<HTMLElement | null>,
  region?: RefObject<HTMLElement | null>
) {
  const review = useReviewContext()
  const on = review?.on === true
  const kind = review?.kind
  const latest = useRef(review)
  useEffect(() => {
    latest.current = review
  })
  useEffect(() => {
    if (!on || !kind || !root.current || !container.current) return
    const surface = installSurface(
      window,
      root.current,
      kit,
      (event) => latest.current?.receive(event),
      {
        formats: editFormats(kind) ?? [],
        limit: EDIT_LIMIT,
        frame: false,
        lines: kind === "code",
        pages: kind === "pdf",
      },
      container.current,
      region?.current ?? undefined
    )
    const detach = latest.current?.attach(surface.handle)
    latest.current?.setReviewing(true)
    return () => {
      latest.current?.setReviewing(false)
      detach?.()
      surface.destroy()
    }
  }, [on, kind, root, container, region])
  return review
}

/**
 * `children` in a region named `label` that scrolls and takes focus, as
 * Markdown's does, with the review surface inside it while the layer is on:
 * the region keeps its Tab stop, takes the layer's keys and scrolls on its
 * arrows until a passage is chosen, and the layer is drawn over the children
 * with its markers in a margin beside the region, outside its scroll, so a
 * wide table or line never runs under them. `style` sizes the region and its
 * margin together.
 */
export function Reviewed({
  label,
  style,
  className,
  children,
}: {
  label: string
  style?: CSSProperties | undefined
  className?: string
  children: ReactNode
}) {
  const root = useRef<HTMLDivElement>(null)
  const wrapper = useRef<HTMLDivElement>(null)
  const region = useRef<HTMLDivElement>(null)
  const review = useSurface(root, wrapper, region)
  const on = review?.on === true
  return (
    <div
      ref={wrapper}
      data-review-root=""
      style={style}
      className={on ? "relative pe-10" : undefined}
    >
      <div
        ref={region}
        tabIndex={0}
        role="region"
        aria-label={label}
        aria-description={on ? review?.labels.keys : undefined}
        className={cn(
          "h-full overflow-auto rounded-md outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
          className
        )}
      >
        <div ref={root}>{children}</div>
      </div>
      {on && review ? <ReviewOverlay review={review} /> : null}
    </div>
  )
}
