import type { TodoItem } from "../contracts"
import { MCP_APP_TOOL_ARTIFACT } from "@/components/mcp-apps/tool-part"
import { FIXTURE_ARTIFACT_CATALOG } from "./fixture-artifacts"
import { FIXTURE_MCP_APP_TOOL } from "./fixture-mcp-apps"
import { fixturePresentationPart } from "./fixture-presentations"
import type { ThreadMessage } from "@assistant-ui/react"
import { withAosToolArtifact, type AosSubagent } from "@/lib/tool-artifact"

// Assistant UI's public type lives in @assistant-ui/react. Re-exporting a local
// alias keeps all fixture-only provider payloads inside this adapter directory.
import type {
  ThreadAssistantMessagePart as AssistantPart,
  MessageStatus,
} from "@assistant-ui/react"

export const fixtureScenarioNames = [
  "default",
  "question",
  "permission",
  "subagent",
  "todos",
  "chart",
  "map",
  "stats",
  "artifact",
  "artifact-png",
  "artifact-html",
  "artifact-markdown",
  "artifact-audio",
  "artifact-video",
  "artifact-spreadsheet",
  "artifact-word-document",
  "artifact-presentation",
  "image",
  "audio",
  "video",
  "attachments",
  "mermaid",
  "mermaid-wide",
  "mermaid-incomplete",
  "mermaid-malformed",
  "mermaid-oversized",
  "malformed-tool",
  "mcp-app",
  "provider-outage",
  "tool-kinds",
  "diff",
  "terminal-live",
  "terminal-failed",
  "subagent-nested",
  "subagent-batch",
  "subagent-live",
  "stop-length",
  "stop-refusal",
  "provider-error-detail",
  "compaction",
  "compaction-failed",
  "notices",
] as const

export type FixtureScenarioName = (typeof fixtureScenarioNames)[number]

/** Shape carried by the question scenario; the chat model uses it to register a pending request. */
export type FixtureQuestionTemplate = {
  /** The question's words; the preview offers no short label, as clarify does not. */
  prompt: string
  options: readonly string[]
  allowFreeform: boolean
}

export type FixtureScenario = {
  name: FixtureScenarioName
  parts: AssistantPart[]
  todoEvent?: TodoItem[]
  outage?: Error
  /** Snapshots streamed before `parts`, one fixture tick apart. */
  frames?: AssistantPart[][]
  /** How the turn settles when it is not an ordinary completion. */
  status?: MessageStatus
  /** Present on the question scenario; drives the RuntimeInteractionAdapter registration. */
  questionTemplate?: FixtureQuestionTemplate
}

function toolPart(
  toolName: string,
  args: Extract<AssistantPart, { type: "tool-call" }>["args"],
  result?: unknown,
  extra: Partial<Extract<AssistantPart, { type: "tool-call" }>> = {}
): Extract<AssistantPart, { type: "tool-call" }> {
  return {
    type: "tool-call",
    toolCallId: `fixture-${toolName}`,
    toolName,
    args,
    argsText: JSON.stringify(args),
    result,
    ...extra,
  }
}

const FIXTURE_README_PATCH = [
  "--- a/README.md",
  "+++ b/README.md",
  "@@ -1,3 +1,4 @@",
  " # Market brief",
  "-Draft",
  "+Reviewed",
  "+Sources are listed below.",
].join("\n")

/** A turn that edits a file, compacts its context, and keeps going. */
function compactionParts(compaction: Record<string, unknown>): AssistantPart[] {
  return [
    toolPart("read_file", { path: "README.md" }, "# Market brief\nDraft", {
      artifact: withAosToolArtifact(undefined, { kind: "read" }),
    }),
    toolPart("edit_file", { path: "README.md" }, "updated", {
      artifact: withAosToolArtifact(undefined, {
        kind: "edit",
        locations: [{ path: "README.md" }],
        diffs: [
          {
            changes: [{ kind: "modify", path: "README.md" }],
            patch: FIXTURE_README_PATCH,
          },
        ],
      }),
    }),
    { type: "data", name: "aos-compaction", data: compaction } as AssistantPart,
    toolPart("run_command", { command: "bun run test" }, "12 passed", {
      artifact: withAosToolArtifact(undefined, { kind: "execute" }),
    }),
    { type: "text", text: "The brief is reviewed and its tests pass." },
  ]
}

const FIXTURE_TOOL_STARTED_AT = Date.UTC(2026, 8, 1, 9, 0, 0)

/** A call that ran `ms` from the fixture's fixed clock. */
function fixtureTiming(ms: number) {
  return {
    startedAt: FIXTURE_TOOL_STARTED_AT,
    completedAt: FIXTURE_TOOL_STARTED_AT + ms,
  }
}

const FIXTURE_MULTI_FILE_PATCH = [
  "diff --git a/src/pricing/tiers.ts b/src/pricing/tiers.ts",
  "--- a/src/pricing/tiers.ts",
  "+++ b/src/pricing/tiers.ts",
  "@@ -1,3 +1,4 @@",
  ' export const tiers = ["starter", "team"]',
  "-export const trialDays = 14",
  "+export const trialDays = 30",
  '+export const enterprise = "contact sales"',
  ' export const currency = "USD"',
  "diff --git a/src/pricing/tiers.test.ts b/src/pricing/tiers.test.ts",
  "--- a/src/pricing/tiers.test.ts",
  "+++ b/src/pricing/tiers.test.ts",
  "@@ -3,3 +3,4 @@",
  ' it("offers a trial", () => {',
  "-  expect(trialDays).toBe(14)",
  "+  expect(trialDays).toBe(30)",
  "+  expect(enterprise).toBeTruthy()",
  " })",
].join("\n")

const FIXTURE_TEST_OUTPUT = [
  "\u001b[1m$ bun run test src/pricing\u001b[0m",
  " ✓ src/pricing/tiers.test.ts (3)",
  " ✓ src/pricing/discounts.test.ts (5)",
  " ✓ src/pricing/currency.test.ts (2)",
  "",
  " Test Files  3 passed (3)",
  "      Tests  10 passed (10)",
]

/** The terminal-live call as its output arrives, line by line. */
function liveTerminalPart(
  lines: number
): Extract<AssistantPart, { type: "tool-call" }> {
  const done = lines >= FIXTURE_TEST_OUTPUT.length
  return toolPart(
    "run_command",
    { command: "bun run test src/pricing" },
    done ? "10 passed" : undefined,
    {
      artifact: withAosToolArtifact(undefined, {
        kind: "execute",
        terminals: [
          {
            terminalId: "fixture-terminal-live",
            command: "bun run test src/pricing",
            cwd: "/workspace/market-brief",
            output: FIXTURE_TEST_OUTPUT.slice(0, lines).join("\n"),
            running: !done,
            ...(done ? { exitCode: 0 } : {}),
          },
        ],
      }),
      // A live frame carries no start: the fixed fixture clock is long past.
      ...(done ? { timing: fixtureTiming(4200) } : {}),
    }
  )
}

/**
 * A child Session's own conversation, as nested thread messages: the brief it
 * was given, then its one turn.
 */
function childTranscript(
  id: string,
  brief: string,
  content: AssistantPart[],
  status: MessageStatus = { type: "complete", reason: "stop" }
): ThreadMessage[] {
  const createdAt = new Date(FIXTURE_TOOL_STARTED_AT)
  return [
    {
      id: `${id}-user`,
      role: "user",
      createdAt,
      content: [{ type: "text", text: brief }],
      attachments: [],
      metadata: { custom: {} },
    },
    {
      id: `${id}-assistant`,
      role: "assistant",
      createdAt,
      status,
      content,
      metadata: {
        unstable_state: null,
        unstable_annotations: [],
        unstable_data: [],
        steps: [],
        custom: {},
      },
    },
  ]
}

const nestedSubagentMessages = () =>
  childTranscript(
    "fixture-subagent",
    "Check the pricing tiers against the interview notes.",
    [
      {
        type: "text",
        text: "Two of three tiers match what buyers asked for; the team tier needs a longer trial.",
      },
    ]
  )

/** A child's tool call as Hermes reports it: its name, and no arguments. */
const childCall = (
  toolName: string,
  result?: unknown,
  extra: Partial<Extract<AssistantPart, { type: "tool-call" }>> = {}
) =>
  toolPart(toolName, {}, result, { toolCallId: `child-${toolName}`, ...extra })

/** A child Session's own entry after the call that spawned it. */
function subagentEntry(
  sessionId: string,
  subagent: Omit<AosSubagent, "id" | "childSessionId">,
  messages: ThreadMessage[]
) {
  return toolPart("subagent", {}, undefined, {
    toolCallId: `aos-subagent-${sessionId}`,
    artifact: withAosToolArtifact(undefined, {
      subagent: {
        id: sessionId,
        childSessionId: sessionId,
        depth: 1,
        model: "claude-opus-5.5",
        ...subagent,
      },
    }),
    messages,
  })
}

/** The call that spawned `count` children, each read on its own entry. */
const delegation = (task: string, count: number, result?: unknown) =>
  toolPart("delegate_subagent", { task }, result, {
    toolCallId: `fixture-delegate-${count}`,
    artifact: withAosToolArtifact(undefined, { delegated: count }),
  })

const BOARD_PREP = {
  pricing:
    "Research how Northwind, Contoso and Fabrikam priced their 2026 plans and what changed since last year",
  invoices:
    "Reconcile September's 48 supplier invoices against their purchase orders",
  followUps: "Draft follow-up emails to the twelve leads from the trade show",
  interviews: "Summarize last quarter's customer interviews into five themes",
  churn: "Compare churn by plan over the last four quarters",
}

/**
 * Five children of one delegation, one in each state a child can be in. Like
 * every live fixture frame, the children carry no start: the fixed fixture
 * clock is long past, so a running row shows no timer here.
 */
function subagentBatchParts(): AssistantPart[] {
  return [
    {
      type: "text",
      text: "I've started five agents on the board-meeting prep.",
    },
    delegation("Prepare the board meeting", 5, "Started 5 subagents."),
    subagentEntry(
      "fixture-pricing",
      {
        goal: BOARD_PREP.pricing,
        status: "completed",
        tokens: 18_400,
        durationMs: 252_000,
        summary:
          "All three raised entry prices 8–12%; only Contoso added a free tier.",
      },
      childTranscript("fixture-pricing", `${BOARD_PREP.pricing}.`, [
        { type: "text", text: "Reading the three pricing pages." },
        childCall("web_extract", "Northwind, Contoso and Fabrikam plans"),
        {
          type: "text",
          text: "All three raised entry prices 8–12%; only Contoso added a free tier.",
        },
      ])
    ),
    subagentEntry(
      "fixture-invoices",
      { goal: BOARD_PREP.invoices, status: "running", cancellable: true },
      childTranscript(
        "fixture-invoices",
        `${BOARD_PREP.invoices}. Flag any amount that differs by more than 2%.`,
        [
          { type: "text", text: "Opening the September ledger." },
          childCall("read_file", "48 invoices"),
          { type: "text", text: "Invoices 1 to 20 match their orders." },
        ],
        { type: "running" }
      )
    ),
    subagentEntry(
      "fixture-follow-ups",
      { goal: BOARD_PREP.followUps, status: "waiting", cancellable: true },
      childTranscript(
        "fixture-follow-ups",
        `${BOARD_PREP.followUps}.`,
        [
          { type: "text", text: "Twelve drafts are ready to send." },
          childCall("send_email", undefined, {
            approval: {
              id: "fixture-follow-up-permission",
              prompt: "Send the follow-up to dana.levi@example.com?",
              options: [
                { id: "allow-once", kind: "allow-once" },
                { id: "reject-once", kind: "reject-once" },
              ],
            },
          }),
        ],
        { type: "requires-action", reason: "tool-calls" }
      )
    ),
    subagentEntry(
      "fixture-interviews",
      { goal: BOARD_PREP.interviews, status: "failed", durationMs: 52_000 },
      childTranscript(
        "fixture-interviews",
        `${BOARD_PREP.interviews}.`,
        [
          { type: "text", text: "Opening last quarter's interview notes." },
          childCall("read_file", "Access denied", { isError: true }),
        ],
        {
          type: "incomplete",
          reason: "error",
          error: {
            message: "interviews-q3.docx couldn't be opened: access denied.",
          },
        }
      )
    ),
    subagentEntry(
      "fixture-churn",
      { goal: BOARD_PREP.churn, status: "cancelled", durationMs: 8_000 },
      childTranscript(
        "fixture-churn",
        `${BOARD_PREP.churn}.`,
        [
          {
            type: "text",
            text: "Pulling churn by plan from the billing export.",
          },
        ],
        { type: "incomplete", reason: "cancelled" }
      )
    ),
    {
      type: "text",
      text: "I'll bring their findings together once the last two finish.",
    },
  ]
}

const PIPELINE = "Pull the Q3 pipeline numbers for the board deck"

/** The live child's entry as its newest step arrives, then once it is done. */
function liveSubagentParts(step: 1 | 2 | 3): AssistantPart[] {
  const done = step === 3
  const opening = {
    type: "text" as const,
    text: "Opening the Q3 pipeline report.",
  }
  const content: AssistantPart[] = [
    step === 1
      ? opening
      : {
          type: "text",
          text: "Opening the Q3 pipeline report. Northwind and Contoso are the two largest open deals.",
        },
    ...(step === 1
      ? []
      : [
          childCall("web_extract", done ? "Q3 pipeline: $4.2M" : undefined, {
            artifact: withAosToolArtifact(undefined, { kind: "fetch" }),
          }),
        ]),
    ...(done
      ? [{ type: "text" as const, text: "The pipeline is up 14% on Q2." }]
      : []),
  ]
  return [
    { type: "text", text: "I'll have a subagent pull the pipeline numbers." },
    delegation(PIPELINE, 1, done ? "Started 1 subagent." : undefined),
    subagentEntry(
      "fixture-pipeline",
      done
        ? {
            goal: PIPELINE,
            status: "completed",
            durationMs: 38_000,
            summary:
              "The pipeline is up 14% on Q2; two deals need a decision this week.",
          }
        : { goal: PIPELINE, status: "running", cancellable: true },
      childTranscript(
        "fixture-pipeline",
        `${PIPELINE}.`,
        content,
        done ? undefined : { type: "running" }
      )
    ),
    ...(done
      ? [
          {
            type: "text" as const,
            text: "The pipeline is up 14% on Q2; I've added it to the deck.",
          },
        ]
      : []),
  ]
}

/** A status line the runtime announced mid-turn. */
function noticePart(notice: Record<string, unknown>): AssistantPart {
  return { type: "data", name: "aos-notice", data: notice } as AssistantPart
}

/** A heartbeat turn that wakes, checks its goal, and reports a failed watch. */
function noticeParts(): AssistantPart[] {
  return [
    noticePart({
      severity: "info",
      kind: "heartbeat",
      title: "♥ heartbeat #3 firing…",
    }),
    noticePart({ severity: "info", kind: "loop", title: "/loop wakeup #4" }),
    toolPart("run_command", { command: "bun run test" }, "12 passed", {
      artifact: withAosToolArtifact(undefined, { kind: "execute" }),
    }),
    noticePart({
      severity: "info",
      kind: "goal",
      title: "Goal check: 2 of 3 criteria met — continuing.",
    }),
    noticePart({
      severity: "info",
      kind: "process",
      title: "Resuming interrupted turn…",
    }),
    noticePart({
      severity: "warning",
      kind: "process",
      title: "Background process proc_7f2a exited with code 1.",
    }),
    {
      type: "text",
      text: "The test suite passes; the deploy watcher stopped and needs a restart.",
    },
  ]
}

export function buildFixtureScenario(prompt: string): FixtureScenario {
  const input = prompt.toLocaleLowerCase("en")

  if (input.includes("notice") || input.includes("heartbeat")) {
    const parts = noticeParts()
    return {
      name: "notices",
      frames: [parts.slice(0, 1), parts.slice(0, 2), parts.slice(0, 4)],
      parts,
    }
  }

  if (input.includes("compaction") || input.includes("compact")) {
    return input.includes("fail")
      ? {
          name: "compaction-failed",
          parts: compactionParts({
            compactionId: "fixture-compaction-failed",
            status: "failed",
            error: "The summarizer timed out after 30 s.",
          }),
        }
      : {
          name: "compaction",
          parts: compactionParts({
            compactionId: "fixture-compaction",
            status: "completed",
            summary:
              "The operator asked for a reviewed market brief. README.md now reads Reviewed and lists its sources; the test run is next.",
          }),
        }
  }

  if (input.includes("length limit") || input.includes("truncat")) {
    return {
      name: "stop-length",
      parts: [
        toolPart("read_file", { path: "notes/interviews.md" }, "contents"),
        {
          type: "text",
          text: "The interviews agree on three themes. First, buyers want governance before scale. Second, pilots stall without an owner. Third,",
        },
      ],
      status: { type: "incomplete", reason: "length" },
    }
  }

  if (input.includes("refus") || input.includes("declin")) {
    return {
      name: "stop-refusal",
      parts: [
        toolPart("read_file", { path: "notes/request.md" }, "contents"),
        { type: "text", text: "I can’t help with that part of the request." },
      ],
      status: { type: "incomplete", reason: "content-filter" },
    }
  }

  if (input.includes("provider error")) {
    return {
      name: "provider-error-detail",
      parts: [{ type: "text", text: "The partial response is preserved." }],
      status: {
        type: "incomplete",
        reason: "error",
        error: {
          code: "HGW_PROVIDER_RUN_FAILED",
          message: "The upstream model returned 529 (overloaded).",
          provider: "Fixture Cloud",
          model: "fixture-balanced",
        },
      },
    }
  }

  if (input.includes("outage") || input.includes("disconnect")) {
    return {
      name: "provider-outage",
      parts: [{ type: "text", text: "The partial response is preserved." }],
      outage: new Error("Fixture provider unavailable"),
    }
  }

  if (input.includes("mcp app")) {
    return {
      name: "mcp-app",
      parts: [
        toolPart(
          FIXTURE_MCP_APP_TOOL,
          { board: "launch" },
          "3 of 5 launch tasks are done.",
          { artifact: MCP_APP_TOOL_ARTIFACT }
        ),
      ],
    }
  }

  if (input.includes("question")) {
    return {
      name: "question",
      parts: [
        toolPart("ask_user_question", {
          question: "Which audience should the brief prioritize?",
          options: ["Executive team", "Product team", "Investors"],
          allowFreeform: true,
        }),
      ],
      questionTemplate: {
        prompt: "Which audience should the brief prioritize?",
        options: ["Executive team", "Product team", "Investors"],
        allowFreeform: true,
      },
    }
  }

  if (input.includes("permission") || input.includes("approval")) {
    return {
      name: "permission",
      parts: [
        toolPart(
          "request_permission",
          { action: "Read the shared market dataset" },
          undefined,
          {
            approval: {
              id: "approval-market-data",
              prompt: "Allow Aster to read the shared market dataset?",
              options: [
                { id: "once", kind: "allow-once", label: "Allow once" },
                {
                  id: "always-dataset",
                  kind: "allow-always",
                  label: "Always for this dataset",
                  grants: ["datasets/market/**"],
                },
                { id: "reject", kind: "reject-once", label: "Reject" },
              ],
            },
          }
        ),
      ],
    }
  }

  if (input.includes("tool kinds") || input.includes("tool kind")) {
    return {
      name: "tool-kinds",
      parts: [
        toolPart("view_source", { path: "src/pricing/tiers.ts" }, "contents", {
          artifact: withAosToolArtifact(undefined, {
            kind: "read",
            locations: [{ path: "src/pricing/tiers.ts", line: 12 }],
          }),
          timing: fixtureTiming(320),
        }),
        toolPart("grep_workspace", { pattern: "trialDays" }, "3 matches", {
          artifact: withAosToolArtifact(undefined, {
            kind: "search",
            locations: [
              { path: "src/pricing/tiers.ts", line: 2 },
              { path: "src/pricing/tiers.test.ts", line: 4 },
              { path: "docs/pricing.md", line: 18 },
            ],
          }),
          timing: fixtureTiming(1400),
        }),
        toolPart("remove_path", { path: "notes/draft-pricing.md" }, "removed", {
          artifact: withAosToolArtifact(undefined, {
            kind: "delete",
            locations: [{ path: "notes/draft-pricing.md" }],
          }),
        }),
        toolPart(
          "rename_path",
          { source: "notes/brief.md", destination: "docs/brief.md" },
          "moved",
          {
            artifact: withAosToolArtifact(undefined, {
              kind: "move",
              locations: [
                { path: "notes/brief.md" },
                { path: "docs/brief.md" },
              ],
            }),
          }
        ),
        toolPart("http_get", { url: "https://example.com/pricing" }, "200 OK", {
          artifact: withAosToolArtifact(undefined, { kind: "fetch" }),
          timing: fixtureTiming(2600),
        }),
        toolPart("plan_step", { title: "Compare tiers" }, "noted", {
          artifact: withAosToolArtifact(undefined, { kind: "think" }),
        }),
        toolPart("set_mode", { mode: "review" }, "review", {
          artifact: withAosToolArtifact(undefined, { kind: "switch_mode" }),
        }),
        toolPart("lookup_currency", { name: "USD" }, "1.00", {
          artifact: withAosToolArtifact(undefined, { kind: "other" }),
        }),
        { type: "text", text: "The pricing notes are reviewed." },
      ],
    }
  }

  if (input.includes("diff")) {
    return {
      name: "diff",
      parts: [
        toolPart(
          "apply_patch",
          { path: "src/pricing/tiers.ts" },
          "2 files updated",
          {
            artifact: withAosToolArtifact(undefined, {
              kind: "edit",
              locations: [
                { path: "src/pricing/tiers.ts" },
                { path: "src/pricing/tiers.test.ts" },
              ],
              diffs: [
                {
                  changes: [
                    { kind: "modify", path: "src/pricing/tiers.ts" },
                    { kind: "modify", path: "src/pricing/tiers.test.ts" },
                  ],
                  patch: FIXTURE_MULTI_FILE_PATCH,
                },
              ],
            }),
            timing: fixtureTiming(900),
          }
        ),
        toolPart(
          "move_assets",
          { source: "assets/old-logo.svg" },
          "3 files changed",
          {
            artifact: withAosToolArtifact(undefined, {
              kind: "edit",
              locations: [{ path: "assets/logo.svg" }],
              diffs: [
                {
                  changes: [
                    {
                      kind: "move",
                      path: "assets/logo.svg",
                      oldPath: "assets/old-logo.svg",
                    },
                    { kind: "add", path: "assets/logo-dark.svg" },
                    { kind: "delete", path: "assets/logo-legacy.png" },
                  ],
                },
              ],
            }),
          }
        ),
        {
          type: "text",
          text: "The trial is now 30 days and the logos are tidied.",
        },
      ],
    }
  }

  if (input.includes("terminal") && input.includes("fail")) {
    return {
      name: "terminal-failed",
      parts: [
        toolPart("run_command", { command: "bun run lint" }, "exit 1", {
          isError: true,
          artifact: withAosToolArtifact(undefined, {
            kind: "execute",
            terminals: [
              {
                terminalId: "fixture-terminal-failed",
                command: "bun run lint",
                cwd: "/workspace/market-brief",
                output: [
                  "$ eslint src",
                  "src/pricing/tiers.ts",
                  "  4:14  error  'enterprise' is assigned a value but never used  no-unused-vars",
                  "",
                  "✖ 1 problem (1 error, 0 warnings)",
                ].join("\n"),
                running: false,
                exitCode: 1,
              },
            ],
          }),
          timing: fixtureTiming(3100),
        }),
        {
          type: "text",
          text: "Lint found one unused export; I will remove it next.",
        },
      ],
    }
  }

  if (input.includes("terminal")) {
    const steps = FIXTURE_TEST_OUTPUT.length
    return {
      name: "terminal-live",
      frames: Array.from({ length: steps }, (_, index) => [
        liveTerminalPart(index + 1),
      ]),
      parts: [
        liveTerminalPart(steps),
        { type: "text", text: "All ten pricing tests pass." },
      ],
    }
  }

  if (input.includes("subagent batch")) {
    return { name: "subagent-batch", parts: subagentBatchParts() }
  }

  if (input.includes("live subagent")) {
    return {
      name: "subagent-live",
      frames: [liveSubagentParts(1), liveSubagentParts(2)],
      parts: liveSubagentParts(3),
    }
  }

  if (input.includes("nested subagent") || input.includes("subagent nested")) {
    return {
      name: "subagent-nested",
      parts: [
        toolPart(
          "spawn_agent",
          { task: "Check the pricing tiers against the interviews" },
          "Two of three tiers match.",
          {
            artifact: withAosToolArtifact(undefined, {
              kind: "other",
              subagent: {
                id: "fixture-subagent",
                goal: "Check the pricing tiers against the interviews",
                model: "claude-opus-5.5",
                depth: 1,
                status: "completed",
                tokens: 18_400,
                durationMs: 72_000,
                filesRead: [
                  "src/pricing/tiers.ts",
                  "notes/interviews.md",
                  "docs/pricing.md",
                ],
                filesWritten: ["notes/pricing-review.md"],
                childSessionId: "fixture-subagent-session",
              },
            }),
            messages: nestedSubagentMessages(),
          }
        ),
        { type: "text", text: "The team tier needs a longer trial." },
      ],
    }
  }

  if (input.includes("subagent")) {
    return {
      name: "subagent",
      parts: [
        toolPart(
          "delegate_subagent",
          { task: "Validate the market segments" },
          {
            name: "Data analyst",
            status: "completed",
            summary: "Validated three segments against the fixture dataset.",
          }
        ),
      ],
    }
  }

  if (input.includes("todo")) {
    return {
      name: "todos",
      parts: [{ type: "text", text: "I updated the execution tasks." }],
      todoEvent: [
        { id: "todo-fixture-1", label: "Review the result", status: "active" },
      ],
    }
  }

  if (input.includes("chart")) {
    return {
      name: "chart",
      parts: [fixturePresentationPart("fixture-render_chart")],
    }
  }

  if (input.includes("map")) {
    return {
      name: "map",
      parts: [fixturePresentationPart("fixture-render_map")],
    }
  }

  if (input.includes("stat") || input.includes("metric")) {
    return {
      name: "stats",
      parts: [fixturePresentationPart("fixture-render_stats")],
    }
  }

  if (input.includes("attachment")) {
    const { markdown, csv, json, code, html } =
      FIXTURE_ARTIFACT_CATALOG.examples
    return {
      name: "attachments",
      parts: [markdown, csv, json, code, html].map(
        (data) =>
          ({ type: "data", name: "aos.artifact", data }) as AssistantPart
      ),
    }
  }

  if (input.includes("artifact audio")) {
    return {
      name: "artifact-audio",
      parts: [fixturePresentationPart("fixture-present_artifact-audio")],
    }
  }

  if (input.includes("artifact video")) {
    return {
      name: "artifact-video",
      parts: [fixturePresentationPart("fixture-present_artifact-video")],
    }
  }

  if (input.includes("audio")) {
    return {
      name: "audio",
      parts: [
        {
          type: "data",
          name: "aos.artifact",
          data: FIXTURE_ARTIFACT_CATALOG.examples.audio,
        } as AssistantPart,
      ],
    }
  }

  if (input.includes("video")) {
    return {
      name: "video",
      parts: [
        {
          type: "data",
          name: "aos.artifact",
          data: FIXTURE_ARTIFACT_CATALOG.examples.video,
        } as AssistantPart,
      ],
    }
  }

  if (input.includes("image")) {
    return {
      name: "image",
      parts: [
        {
          type: "data",
          name: "aos.artifact",
          data: FIXTURE_ARTIFACT_CATALOG.examples.image,
        } as AssistantPart,
      ],
    }
  }

  if (input.includes("word document")) {
    return {
      name: "artifact-word-document",
      parts: [fixturePresentationPart("fixture-present_artifact-docx")],
    }
  }

  if (input.includes("spreadsheet")) {
    return {
      name: "artifact-spreadsheet",
      parts: [fixturePresentationPart("fixture-present_artifact-xlsx")],
    }
  }

  if (input.includes("png")) {
    return {
      name: "artifact-png",
      parts: [fixturePresentationPart("fixture-present_artifact-png")],
    }
  }

  if (input.includes("markdown artifact")) {
    return {
      name: "artifact-markdown",
      parts: [fixturePresentationPart("fixture-present_artifact-md")],
    }
  }

  if (input.includes("presentation")) {
    return {
      name: "artifact-presentation",
      parts: [fixturePresentationPart("fixture-present_artifact-deck")],
    }
  }

  if (input.includes("html")) {
    return {
      name: "artifact-html",
      parts: [fixturePresentationPart("fixture-present_artifact-html")],
    }
  }

  if (input.includes("artifact") || input.includes("deliverable")) {
    return {
      name: "artifact",
      parts: [fixturePresentationPart("fixture-present_artifact-pdf")],
    }
  }

  if (input.includes("mermaid")) {
    if (input.includes("incomplete") || input.includes("stream")) {
      return {
        name: "mermaid-incomplete",
        parts: [
          {
            type: "text",
            text: "```mermaid\nflowchart LR\n  Request -->",
          },
        ],
      }
    }

    if (input.includes("malformed")) {
      return {
        name: "mermaid-malformed",
        parts: [
          {
            type: "text",
            text: "```mermaid\nflowchart LR\n  Request -->\n```",
          },
        ],
      }
    }

    if (input.includes("oversized") || input.includes("too large")) {
      return {
        name: "mermaid-oversized",
        parts: [
          {
            type: "text",
            text: `\`\`\`mermaid\nflowchart LR\n${"  A\n".repeat(401)}\`\`\``,
          },
        ],
      }
    }

    if (input.includes("wide") || input.includes("large")) {
      return {
        name: "mermaid-wide",
        parts: [
          {
            type: "text",
            text: "```mermaid\nflowchart LR\n  Intake[Intake the request] --> Triage[Triage and classify]\n  Triage --> Research[Research the sources]\n  Research --> Draft[Draft the answer]\n  Draft --> Review[Review for accuracy]\n  Review --> Publish[Publish the brief]\n  Publish --> Archive[Archive the record]\n```",
          },
        ],
      }
    }

    return {
      name: "mermaid",
      parts: [
        {
          type: "text",
          text: "```mermaid\nflowchart LR\n  Request --> Plan\n  Plan --> Result\n```",
        },
      ],
    }
  }

  if (input.includes("malformed")) {
    return {
      name: "malformed-tool",
      parts: [
        toolPart(
          "unknown_fixture_tool",
          { unexpected: [null, 42] },
          "not-an-object"
        ),
      ],
    }
  }

  return {
    name: "default",
    parts: [
      {
        type: "text",
        text: "Enterprise AI spend continues to broaden and deepen. I’ll keep the analysis focused and show execution details only when they help.",
      },
    ],
  }
}
