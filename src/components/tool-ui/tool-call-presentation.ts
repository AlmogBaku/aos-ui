import {
  ArrowLeftRightIcon,
  BotIcon,
  BookOpenIcon,
  BrainIcon,
  ChartColumnIcon,
  FileTextIcon,
  FolderInputIcon,
  GlobeIcon,
  MapIcon,
  PencilIcon,
  ScanSearchIcon,
  SearchIcon,
  SquareTerminalIcon,
  Trash2Icon,
  WrenchIcon,
} from "lucide-react"

import type { ToolUiActionKind, ToolUiLocaleLabels } from "./locale"
import { safeToolDisplayValue } from "./safe-presentation"
import {
  readAosToolArtifact,
  type AosToolKind,
  type AosToolLocation,
} from "@/lib/tool-artifact"

export const DEFAULT_TOOL_ACTIONS: ToolUiLocaleLabels["assistant"]["toolActions"] =
  {
    skill: { active: "Loading", complete: "Loaded" },
    read: { active: "Reading", complete: "Read" },
    edit: { active: "Editing", complete: "Edited" },
    delete: { active: "Deleting", complete: "Deleted" },
    move: { active: "Moving", complete: "Moved" },
    command: { active: "Running", complete: "Ran" },
    search: { active: "Searching", complete: "Searched" },
    fetch: { active: "Fetching", complete: "Fetched" },
    think: { active: "Thinking", complete: "Thought" },
    switchMode: { active: "Switching mode", complete: "Switched mode" },
    inspect: { active: "Inspecting", complete: "Inspected" },
    subagent: { active: "Delegating", complete: "Delegated" },
    chart: { active: "Making a chart", complete: "Made a chart" },
    map: { active: "Making a map", complete: "Made a map" },
    stats: { active: "Adding up figures", complete: "Showed figures" },
    present: { active: "Opening a file", complete: "Showed a file" },
    generic: { active: "Using", complete: "Used" },
  }

/** What a tool name alone reveals; the provider's ACP kind says more. */
export type ToolNameKind = Extract<
  ToolUiActionKind,
  | "skill"
  | "read"
  | "edit"
  | "command"
  | "search"
  | "inspect"
  | "subagent"
  | "chart"
  | "map"
  | "stats"
  | "present"
  | "generic"
>

/** A word boundary in a tool name: start, end, `_`, `-`, `.`, or a space. */
const word = (words: string) =>
  new RegExp(`(^|[_\\s.-])(${words})([_\\s.-]|$)`, "u")

const SKILL = /skill/u
const INSPECT = word("describe|inspect")
const SEARCH = word("search|find|grep|glob")
const EDIT = word("edit|write|patch|create")
const READ = word("read|view")
const COMMAND = word("bash|shell|terminal|console|command|exec|run")
const SUBAGENT = word("subagent|delegate|task")

/** AOS's own tools, which the gateway names bare: a row says what they made. */
const PRESENTATION_TOOLS: Readonly<Record<string, ToolNameKind>> = {
  render_chart: "chart",
  render_map: "map",
  render_stats: "stats",
  present_artifact: "present",
}

export function toolIconKind(toolName: string): ToolNameKind {
  const name = toolName.toLowerCase()
  if (Object.hasOwn(PRESENTATION_TOOLS, name)) return PRESENTATION_TOOLS[name]!
  if (SKILL.test(name)) return "skill"
  if (INSPECT.test(name)) return "inspect"
  if (SEARCH.test(name)) return "search"
  if (EDIT.test(name)) return "edit"
  if (READ.test(name)) return "read"
  if (COMMAND.test(name)) return "command"
  if (SUBAGENT.test(name)) return "subagent"
  return "generic"
}

const ACP_ACTION_KINDS = {
  read: "read",
  edit: "edit",
  delete: "delete",
  move: "move",
  search: "search",
  execute: "command",
  think: "think",
  fetch: "fetch",
  switch_mode: "switchMode",
  other: undefined,
} as const satisfies Record<AosToolKind, ToolUiActionKind | undefined>

/** Kinds whose verb says it all, so their row never falls back to a raw name. */
const VERB_SAYS_ALL = new Set<ToolUiActionKind>([
  "chart",
  "map",
  "stats",
  "present",
])

/** The fields of a tool-call part that decide how its row reads. */
export type ToolPresentationPart = {
  readonly toolName: string
  readonly args?: unknown
  readonly artifact?: unknown
}

/**
 * What a tool call did: the provider's ACP kind when it declared one, and the
 * tool name's meaning otherwise. `other` declares nothing, so the name decides.
 */
export function toolActionKind(part: ToolPresentationPart): ToolUiActionKind {
  const named = toolIconKind(part.toolName)
  if (VERB_SAYS_ALL.has(named)) return named
  const kind = readAosToolArtifact(part.artifact)?.kind
  return (kind && ACP_ACTION_KINDS[kind]) ?? named
}

const toolIcons = {
  skill: BookOpenIcon,
  read: FileTextIcon,
  edit: PencilIcon,
  delete: Trash2Icon,
  move: FolderInputIcon,
  command: SquareTerminalIcon,
  search: SearchIcon,
  fetch: GlobeIcon,
  think: BrainIcon,
  switchMode: ArrowLeftRightIcon,
  inspect: ScanSearchIcon,
  subagent: BotIcon,
  chart: ChartColumnIcon,
  map: MapIcon,
  stats: ChartColumnIcon,
  present: FileTextIcon,
  generic: WrenchIcon,
} satisfies Record<ToolUiActionKind, typeof WrenchIcon>

export function toolIconForKind(kind: ToolUiActionKind) {
  return toolIcons[kind]
}

export function toolIconForName(toolName: string) {
  return toolIcons[toolIconKind(toolName)]
}

const PRIMARY_ARGUMENT_KEYS: Record<ToolUiActionKind, readonly string[]> = {
  skill: ["skill", "name"],
  command: ["command", "name"],
  search: ["query", "pattern", "path", "name"],
  inspect: ["tool", "name"],
  read: ["path", "file_path", "name"],
  edit: ["path", "file_path", "name"],
  delete: ["path", "file_path", "name"],
  move: ["source", "path", "from", "name"],
  fetch: ["url", "query", "name"],
  think: ["title", "thought"],
  switchMode: ["mode", "modeId", "mode_id"],
  subagent: ["path", "query", "question", "command", "name", "title"],
  chart: ["title"],
  map: ["title"],
  stats: ["title"],
  present: ["title", "path"],
  generic: ["path", "query", "question", "command", "name", "title"],
}

const MCP_TOOL = /^mcp__.+?__(?=.)/u

/** `mcp__desktop__browser_open` reads as `browser open`; any other tool keeps its name. */
export function toolDisplayName(toolName: string) {
  return MCP_TOOL.test(toolName)
    ? toolName.replace(MCP_TOOL, "").replace(/_+/gu, " ")
    : toolName
}

/** A location as a reader cites it: `path` or `path:line`. */
export function formatToolLocation(location: AosToolLocation) {
  return location.line === undefined
    ? location.path
    : `${location.path}:${location.line}`
}

const FILE_KINDS = new Set<ToolUiActionKind>(["read", "edit", "delete", "move"])

/**
 * The one thing a tool row names: a file tool's first location, otherwise
 * the call's primary argument, otherwise its first location or its name.
 */
export function toolSubject(
  part: ToolPresentationPart,
  kind: ToolUiActionKind = toolActionKind(part)
) {
  const first = readAosToolArtifact(part.artifact)?.locations?.[0]
  if (first && FILE_KINDS.has(kind)) return formatToolLocation(first)
  // An MCP tool's `name` is often an id, such as an open browser's: the tool says more.
  const keys = PRIMARY_ARGUMENT_KEYS[kind].filter(
    (key) => key !== "name" || !MCP_TOOL.test(part.toolName)
  )
  const primary = safeToolDisplayValue(part.args, keys, "")
  if (primary) return primary
  if (first) return formatToolLocation(first)
  if (VERB_SAYS_ALL.has(kind)) return ""
  // The row already says the verb: "Read browser", not "Read browser read".
  const name = toolDisplayName(part.toolName)
  return name.endsWith(` ${kind}`) ? name.slice(0, -kind.length - 1) : name
}

/**
 * A command or a path reads left to right in either locale; any other subject
 * follows its own text.
 */
export function toolSubjectDir(
  part: ToolPresentationPart,
  kind: ToolUiActionKind = toolActionKind(part)
): "ltr" | "auto" {
  if (kind === "command") return "ltr"
  const first = readAosToolArtifact(part.artifact)?.locations?.[0]
  return first !== undefined &&
    toolSubject(part, kind) === formatToolLocation(first)
    ? "ltr"
    : "auto"
}

type DurationLabels = ToolUiLocaleLabels["assistant"]["duration"]

/**
 * Whole seconds in their two largest units, a zero second unit dropped:
 * `20s`, `17m 27s`, `2m`, `1h 5m`.
 */
export function formatDuration(totalSeconds: number, labels: DurationLabels) {
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor(totalSeconds / 60) % 60
  const seconds = totalSeconds % 60
  const units =
    hours > 0
      ? [labels.hours(hours), minutes > 0 ? labels.minutes(minutes) : ""]
      : minutes > 0
        ? [labels.minutes(minutes), seconds > 0 ? labels.seconds(seconds) : ""]
        : [labels.seconds(seconds)]
  return units.filter(Boolean).join(" ")
}

/** A tool call's span, down to the second; a sub-second call says so. */
export function formatToolDuration(ms: number, labels: DurationLabels) {
  return ms < 1000
    ? labels.underSecond
    : formatDuration(Math.floor(ms / 1000), labels)
}
