"use client"

import { useState } from "react"

import {
  CodeRunner,
  type RunState,
} from "@/components/assistant-ui/elements/code-runner"
import {
  TerminalBlock,
  type TerminalBlockStatus,
} from "@/components/assistant-ui/elements/terminal-block"
import {
  ToolCall,
  ToolCallPayload,
} from "@/components/assistant-ui/elements/tool-call"
import { ToolError } from "@/components/assistant-ui/elements/tool-error"

import { LazyToolDiff, LazyToolTerminal } from "./lazy-tool-views"
import { normalizeRichToolState, toolResultExitCode } from "./lifecycle"
import { useToolUiLocale } from "./locale"
import {
  safeToolDisplayValue,
  safeToolPresentation,
  safeToolText,
} from "./safe-presentation"
import { diffStats, readAosToolArtifact } from "@/lib/tool-artifact"
import {
  formatToolLocation,
  toolActionKind,
  toolIconForKind,
  toolDisplayName,
  toolSubject,
  toolSubjectDir,
} from "./tool-call-presentation"
import {
  ToolLocationList,
  ToolRowMeta,
  useToolElapsedMs,
} from "./tool-row-meta"
import type { RichToolFallbackComponent, RichToolPart } from "./types"

function parsedResult(value: unknown): unknown {
  if (typeof value !== "string") return value
  try {
    return JSON.parse(value) as unknown
  } catch {
    return value
  }
}

function resultRecord(value: unknown) {
  const parsed = parsedResult(value)
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    return undefined
  const record = parsed as Record<string, unknown>
  const structured = record.structuredContent
  return structured &&
    typeof structured === "object" &&
    !Array.isArray(structured)
    ? (structured as Record<string, unknown>)
    : record
}

function terminalLines(value: unknown) {
  const parsed = parsedResult(value)
  if (typeof parsed === "string") return parsed.split(/\r?\n/u)
  const record = resultRecord(parsed)
  if (!record) return []
  const outputs = [record.output, record.stdout, record.stderr].filter(
    (item): item is string => typeof item === "string" && item.length > 0
  )
  return outputs.flatMap((output) => output.split(/\r?\n/u))
}

function codeRunnerDuration(value: unknown) {
  const record = resultRecord(value)
  if (!record) return undefined
  if (typeof record.durationMs === "number")
    return Math.round(record.durationMs)
  if (typeof record.duration_seconds === "number")
    return Math.round(record.duration_seconds * 1_000)
  return undefined
}

function terminalStatus(
  phase: ReturnType<typeof normalizeRichToolState>["phase"]
): TerminalBlockStatus {
  if (phase === "complete" || phase === "answered") return "ok"
  if (phase === "failed") return "failed"
  if (phase === "cancelled") return "stopped"
  return "running"
}

function codeRunnerState(
  phase: ReturnType<typeof normalizeRichToolState>["phase"]
): RunState {
  if (phase === "running" || phase === "submitting") return "running"
  if (phase === "complete" || phase === "answered") return "ok"
  return "idle"
}

function toolErrorMessage(part: RichToolPart) {
  const status = part.status as unknown as Record<string, unknown>
  if (typeof status.error === "string" && status.error.trim())
    return safeToolText(status.error)
  const result = parsedResult(part.result)
  if (typeof result === "string") return safeToolText(result)
  const record = resultRecord(result)
  if (record) {
    for (const key of ["error", "message", "stderr", "output"]) {
      const candidate = record[key]
      if (typeof candidate === "string" && candidate.trim())
        return safeToolText(candidate)
    }
  }
  return safeToolPresentation(part.result).text
}

/**
 * A command that carries no source code shows as a terminal however it ended,
 * so a failed or stopped run still shows its output and exit status.
 */
export function showsAsTerminal(part: RichToolPart) {
  return (
    toolActionKind(part) === "command" &&
    !safeToolDisplayValue(part.args, ["code"], "")
  )
}

export const AosToolError: RichToolFallbackComponent = (part) => {
  const { locale } = useToolUiLocale()
  const kind = toolActionKind(part)
  return (
    <ToolError
      name={part.toolName}
      target={toolSubject(part, kind)}
      dir={kind === "command" ? "ltr" : undefined}
      message={
        part.result === undefined
          ? locale === "he"
            ? "קריאת הכלי נכשלה."
            : "The tool call failed."
          : toolErrorMessage(part)
      }
      attempt={1}
      maxAttempts={1}
      retrying={false}
    />
  )
}

/**
 * Safe AOS presentation for tool calls without a provider-supplied rich UI.
 *
 * The assistant-ui toolkit owns known rich call UIs. This component is the
 * deliberately inspectable boundary for every remaining call, including
 * unknown, errored, interrupted, and provider-specific calls.
 */
export const AosToolFallback: RichToolFallbackComponent = (part) => {
  const state = normalizeRichToolState(part)
  const { labels, locale } = useToolUiLocale()
  const running = state.phase === "running" || state.phase === "submitting"
  const artifact = readAosToolArtifact(part.artifact)
  const locations = artifact?.locations ?? []
  const diffs = artifact?.diffs ?? []
  const terminals = artifact?.terminals ?? []
  // A running terminal opens its call while the turn is live; once the reader
  // opens or closes it themselves, their choice stands.
  const [chosenOpen, setChosenOpen] = useState<boolean>()
  const open =
    chosenOpen ?? (running && terminals.some((terminal) => terminal.running))
  const elapsedMs = useToolElapsedMs(part.timing, running)
  const hasArtifactViews = diffs.length > 0 || terminals.length > 0
  const kind = toolActionKind(part)
  // Any call that carries source code reads best as code, whatever the runtime
  // named it. The language is shown only when the call declares one.
  const code = safeToolDisplayValue(part.args, ["code"], "")
  const language = safeToolDisplayValue(part.args, ["language"], "")
  const useCodeRunner = Boolean(code)
  const useTerminalBlock = showsAsTerminal(part) && state.phase !== "expired"

  if (state.phase === "failed" && !hasArtifactViews && !useTerminalBlock)
    return <AosToolError {...part} />

  const displayState =
    state.phase === "complete" || state.phase === "answered"
      ? "complete"
      : running
        ? "running"
        : state.phase === "pending"
          ? "attention"
          : state.phase === "cancelled"
            ? "cancelled"
            : "failed"
  const request = safeToolPresentation(part.args).text
  const result = safeToolPresentation(part.result).text
  const action = labels.assistant.toolActions[kind]
  const query =
    kind === "generic" && locations.length === 0
      ? toolDisplayName(part.toolName)
      : toolSubject(part, kind)
  const firstLocation = locations[0]
  const namesFirstLocation =
    firstLocation !== undefined && query === formatToolLocation(firstLocation)
  const requestLabel = locale === "he" ? "בקשה" : "Request"
  const resultLabel = locale === "he" ? "תוצאה" : "Result"

  const lines = useTerminalBlock ? terminalLines(part.result) : []
  const record = useTerminalBlock ? resultRecord(part.result) : undefined
  const exitCode = record && toolResultExitCode(record)
  const hint =
    typeof record?.hint === "string" ? safeToolText(record.hint) : undefined

  const body =
    terminals.length > 0 ? (
      <div className="mt-2 flex min-w-0 flex-col gap-2">
        {terminals.map((terminal) => (
          <LazyToolTerminal
            key={terminal.terminalId}
            terminal={terminal}
            labels={labels.terminal}
          />
        ))}
      </div>
    ) : diffs.length > 0 ? (
      <div className="mt-2 min-w-0">
        <LazyToolDiff diffs={diffs} labels={labels.diff} />
      </div>
    ) : useCodeRunner ? (
      <CodeRunner
        {...(language ? { language } : {})}
        code={code}
        state={codeRunnerState(state.phase)}
        output={terminalLines(part.result)}
        durationMs={codeRunnerDuration(part.result)}
        runLabel={locale === "he" ? "הרצת קטע הקוד" : "Run this snippet"}
        outputLabel={locale === "he" ? "פלט" : "output"}
        className="mt-2 max-w-none"
      />
    ) : useTerminalBlock ? (
      <TerminalBlock
        command={query}
        lines={lines}
        status={terminalStatus(state.phase)}
        {...(exitCode === undefined ? {} : { exitCode })}
        {...(hint ? { hint } : {})}
        className="mt-2 max-w-none"
      />
    ) : (
      <ToolCallPayload
        requestLabel={requestLabel}
        resultLabel={resultLabel}
        request={request}
        result={result}
      />
    )

  return (
    <ToolCall
      label={action.complete}
      activeLabel={action.active}
      requestLabel={requestLabel}
      resultLabel={resultLabel}
      query={query}
      queryDir={toolSubjectDir(part, kind)}
      meta={
        <ToolRowMeta
          moreLocations={namesFirstLocation ? locations.length - 1 : 0}
          {...(diffs.length > 0 ? { stats: diffStats(diffs) } : {})}
          {...(elapsedMs === undefined ? {} : { elapsedMs })}
        />
      }
      request={request}
      result={result}
      details={
        <>
          {/* A diff names every file it touched; the list would repeat it. */}
          {diffs.length === 0 &&
          (locations.length > 1 || (firstLocation && !namesFirstLocation)) ? (
            <ToolLocationList locations={locations} />
          ) : null}
          {body}
        </>
      }
      running={running}
      state={displayState}
      open={open}
      onOpenChange={setChosenOpen}
      icon={toolIconForKind(kind)}
    />
  )
}
