"use client"

import { useCallback, useEffect, useState } from "react"

import { copyTextToClipboard } from "@/lib/clipboard"

const COPIED_SHOWN_MS = 2000

/** Copies plain text and says for a moment that it did. */
export function useCopyToClipboard() {
  const [isCopied, setIsCopied] = useState(false)

  const copy = useCallback((text: string) => {
    copyTextToClipboard(text).then(
      () => setIsCopied(true),
      () => undefined
    )
  }, [])

  useEffect(() => {
    if (!isCopied) return
    const timeout = setTimeout(() => setIsCopied(false), COPIED_SHOWN_MS)
    return () => clearTimeout(timeout)
  }, [isCopied])

  return { isCopied, copy }
}
