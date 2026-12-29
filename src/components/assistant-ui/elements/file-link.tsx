"use client"

import type { ReactNode } from "react"

import { useMcpAppHost } from "@/components/mcp-apps/mcp-app-host"
import { cn } from "@/lib/utils"
import { parseWorkspacePathname } from "@/lib/workspace-routing"

const SCHEME_OR_HOST = /^(?:[a-z][a-z\d+.-]*:|\/\/)/iu
const LINE_SUFFIX = /(?::\d+){1,2}$/u
const FILE_EXTENSION = /\.[a-z][a-z\d]{0,9}$/iu

/**
 * The file a message's link names, or `undefined` for a real link. An Agent
 * links a file by its path on its own machine, which the browser would read as
 * a page of the workspace. The workspace's own links are root-relative, name
 * at most an Agent and a Session, and carry no file extension.
 */
export function linkedFilePath(href: string | undefined): string | undefined {
  if (!href || /^[#?]/u.test(href) || SCHEME_OR_HOST.test(href))
    return undefined
  const written = href.replace(/[?#].*$/u, "")
  let path: string
  try {
    path = decodeURIComponent(written)
  } catch {
    path = written
  }
  path = path.replace(LINE_SUFFIX, "")
  const isWorkspacePath =
    path.startsWith("/") &&
    parseWorkspacePathname(written) !== null &&
    !FILE_EXTENSION.test(path)
  return isWorkspacePath ? undefined : path
}

/**
 * A link to a file on the Agent's machine. One the conversation presented
 * opens in the side panel; for any other there is nothing to open, so its
 * path shows as text the operator can copy.
 */
export function FileLink({
  path,
  className,
  children,
}: {
  path: string
  className?: string
  children?: ReactNode
}) {
  const host = useMcpAppHost()
  const presented = host?.presentedFiles.get(path)
  if (host && presented) {
    const { agentId, sessionId, showInPip } = host
    const { toolCallId, toolName, file } = presented
    return (
      <button
        type="button"
        className={cn("inline cursor-pointer text-start", className)}
        onClick={(event) =>
          showInPip({
            target: { agentId, sessionId, toolCallId },
            toolName,
            file,
            opener: event.currentTarget,
          })
        }
      >
        {children}
      </button>
    )
  }
  return (
    <>
      {children === path ? null : <>{children} </>}
      <code
        dir="ltr"
        className="aui-md-inline-code rounded-md bg-muted px-1.5 py-0.5 font-mono text-[0.85em] wrap-anywhere [unicode-bidi:isolate]"
      >
        {path}
      </code>
    </>
  )
}
