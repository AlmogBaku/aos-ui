import { useEffect, useRef, type ReactNode, type RefObject } from "react"

import { cn } from "../../ui/cn"
import { editFormats } from "./edits"
import { EDIT_LIMIT, kit } from "./kit"
import { ReviewOverlay } from "./layer"
import { installSurface } from "./surface"
import { useReviewContext } from "./use-review"

/**
 * The review surface over `root` while the layer is on, its boxes measured
 * from `container`, which holds the layer's overlay beside `root`, never in
 * it. Code names each selection's line.
 */
export function useSurface(
  root: RefObject<HTMLElement | null>,
  container: RefObject<HTMLElement | null>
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
      },
      container.current
    )
    const detach = latest.current?.attach(surface.handle)
    latest.current?.setReviewing(true)
    return () => {
      latest.current?.setReviewing(false)
      detach?.()
      surface.destroy()
    }
  }, [on, kind, root, container])
  return review
}

/**
 * `children` under the review surface while the layer is on, with the layer
 * drawn over them and its markers in a margin at their inline end.
 */
export function Reviewed({
  className,
  children,
}: {
  className?: string
  children: ReactNode
}) {
  const root = useRef<HTMLDivElement>(null)
  const wrapper = useRef<HTMLDivElement>(null)
  const review = useSurface(root, wrapper)
  const on = review?.on === true
  return (
    <div
      ref={wrapper}
      data-review-root=""
      className={cn(className, on && "relative pe-10")}
    >
      <div ref={root} className="h-full">
        {children}
      </div>
      {on && review ? <ReviewOverlay review={review} /> : null}
    </div>
  )
}
