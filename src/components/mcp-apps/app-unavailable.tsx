"use client"

import { useToolUiLocale } from "@/components/tool-ui/locale"
import { Button } from "@/components/ui/button"
import { SystemNotice } from "@/components/ui/system-notice"

/** A view that cannot show, with why when the host knows, and a way to try again when that may help. */
export function AppUnavailable({
  title,
  detail,
  onTryAgain,
}: {
  title?: string | undefined
  detail?: string | undefined
  onTryAgain?: (() => void) | undefined
}) {
  const { labels, locale } = useToolUiLocale()
  return (
    <SystemNotice
      tone="warning"
      title={title ?? labels.mcpApp.unavailable}
      detail={detail}
      locale={locale}
    >
      {onTryAgain ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={onTryAgain}
          className="[@media(pointer:coarse)]:min-h-11"
        >
          {labels.mcpApp.tryAgain}
        </Button>
      ) : null}
    </SystemNotice>
  )
}
