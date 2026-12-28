import type {
  CompactionUpdate,
  SessionUpdate,
  StateUpdate,
  SubagentUpdate,
  ToolCallContent,
} from "@agentclientprotocol/sdk/experimental/v2/unstable"
import type { ToolCallMessagePart } from "@assistant-ui/core"
import { describe, expect, it } from "vitest"

import { type Built, HGW_PLAN_ID } from "@harness-gw/sdk/protocol"
import type { AcpApproval } from "@harness-gw/sdk"

import { ARTIFACT_DATA_PART_NAME } from "@/artifacts/artifacts"
import { isMcpAppToolPart } from "@/components/mcp-apps/tool-part"
import {
  COMPACTION_DATA_PART_NAME,
  NOTICE_DATA_PART_NAME,
} from "@/lib/message-parts"
import {
  permissionProviderMetadata,
  readAosToolArtifact,
} from "@/lib/tool-artifact"

import { TERMINAL_TAIL_LIMIT } from "./projector-terminals"

import {
  applyApprovals,
  applyChildApprovals,
  applyChildUpdate,
  applyUpdate,
  clearTranscript,
  failLatestTurn,
  initialProjectorState,
  LOCAL_PROMPT_PREFIX,
  messageBlocks,
  prependMessages,
  renameMessage,
  resumeWait,
  retainMessages,
  toThreadMessages,
  type ProjectorState,
} from "./session-projector"

const TURN_META = { sequence: 0, turnId: "run-1" }
const TOOL_META = { ...TURN_META, messageId: "a1" }

/** ACP's `error` stop reason, as the gateway ends a failed turn with it. */
const ERROR_STOP = {
  state: "idle",
  stopReason: "error",
  error: { code: -32603, message: "provider_error" },
} as const

type Entry = readonly [Built<SessionUpdate>, unknown?]

const fold = (entries: readonly Entry[], from = initialProjectorState) =>
  entries.reduce<ProjectorState>(
    (state, [update, meta]) => applyUpdate(state, update, meta),
    from
  )

const userChunk = (messageId: string, text: string): Entry => [
  {
    sessionUpdate: "user_message_chunk",
    messageId,
    content: { type: "text", text },
  },
  TURN_META,
]

const agentChunk = (messageId: string, text: string): Entry => [
  {
    sessionUpdate: "agent_message_chunk",
    messageId,
    content: { type: "text", text },
  },
  TURN_META,
]

const thoughtChunk = (messageId: string, text: string): Entry => [
  {
    sessionUpdate: "agent_thought_chunk",
    messageId,
    content: { type: "text", text },
  },
  TURN_META,
]

const toolCall = (patch: Record<string, unknown>, meta: unknown): Entry => [
  { sessionUpdate: "tool_call_update", toolCallId: "t1", ...patch },
  meta,
]

const stateUpdate = (
  patch: Built<StateUpdate>,
  meta: unknown = TURN_META
): Entry => [{ sessionUpdate: "state_update", ...patch }, meta]

/** The artifact data part a published link projects as. */
const ARTIFACT = {
  id: "art-1",
  filename: "chart.json",
  mimeType: "application/json",
  source: { type: "provider", reference: "art-1" },
} as const

/** A published artifact as the gateway streams it: a `resource_link` to its id. */
const artifactLink = (
  messageId: string,
  extra: { uri?: string; size?: number } = {},
  sessionUpdate:
    | "agent_message_chunk"
    | "user_message_chunk" = "agent_message_chunk"
): Entry => [
  {
    sessionUpdate,
    messageId,
    content: {
      type: "resource_link",
      uri: "artifact://art-1",
      name: "chart.json",
      mimeType: "application/json",
      ...extra,
    },
  },
  TURN_META,
]

describe("applyUpdate messages", () => {
  const cases: {
    name: string
    entries: readonly Entry[]
    expected: unknown
  }[] = [
    {
      name: "a user chunk opens a user turn",
      entries: [userChunk("u1", "Hi")],
      expected: [
        { id: "u1", role: "user", content: [{ type: "text", text: "Hi" }] },
      ],
    },
    {
      name: "chunks of one kind extend one part in arrival order",
      entries: [agentChunk("a1", "Hel"), agentChunk("a1", "lo")],
      expected: [
        {
          id: "a1",
          role: "assistant",
          content: [{ type: "text", text: "Hello" }],
        },
      ],
    },
    {
      name: "streamed thoughts and prose share the turn they belong to",
      entries: [
        thoughtChunk("a1", "Think"),
        thoughtChunk("a1", "ing"),
        agentChunk("a1", "Ans"),
        agentChunk("a1", "wer"),
      ],
      expected: [
        {
          id: "a1",
          role: "assistant",
          content: [
            { type: "reasoning", text: "Thinking" },
            { type: "text", text: "Answer" },
          ],
        },
      ],
    },
    {
      name: "a turn's thought and responses stay one message under their own message ids",
      entries: [
        thoughtChunk("a1-thought", "Weigh it"),
        agentChunk("a1", "Checking."),
        toolCall({ title: "grep", status: "in_progress" }, TOOL_META),
        toolCall({ status: "completed" }, TURN_META),
        agentChunk("a2", "Shipping it."),
      ],
      expected: [
        {
          id: "a1-thought",
          role: "assistant",
          content: [
            { type: "reasoning", text: "Weigh it" },
            { type: "text", text: "Checking." },
            {
              type: "tool-call",
              toolCallId: "t1",
              toolName: "grep",
              args: {},
              isError: false,
            },
            { type: "text", text: "Shipping it." },
          ],
        },
      ],
    },
    {
      name: "assistant content naming a user message opens that message's reply",
      entries: [
        userChunk("u1", "Hi"),
        thoughtChunk("u1", "Weigh it"),
        toolCall(
          { title: "grep", status: "in_progress" },
          { ...TURN_META, messageId: "u1" }
        ),
        agentChunk("a1", "Done."),
      ],
      expected: [
        { id: "u1", role: "user", content: [{ type: "text", text: "Hi" }] },
        {
          id: "aos-reply-u1",
          role: "assistant",
          content: [
            { type: "reasoning", text: "Weigh it" },
            {
              type: "tool-call",
              toolCallId: "t1",
              toolName: "grep",
              args: {},
              isError: false,
            },
            { type: "text", text: "Done." },
          ],
        },
      ],
    },
    {
      name: "a whole thought upsert and a whole message upsert compose",
      entries: [
        [
          {
            sessionUpdate: "agent_thought",
            messageId: "a1",
            content: [{ type: "text", text: "Weigh it" }],
          },
        ],
        [
          {
            sessionUpdate: "agent_message",
            messageId: "a1",
            content: [{ type: "text", text: "Done." }],
          },
        ],
      ],
      expected: [
        {
          id: "a1",
          role: "assistant",
          content: [
            { type: "reasoning", text: "Weigh it" },
            { type: "text", text: "Done." },
          ],
        },
      ],
    },
    {
      name: "a whole upsert leaves the other kind's parts alone",
      entries: [
        thoughtChunk("a1", "Thinking"),
        agentChunk("a1", "draft"),
        [
          {
            sessionUpdate: "agent_message",
            messageId: "a1",
            content: [{ type: "text", text: "final" }],
          },
        ],
      ],
      expected: [
        {
          id: "a1",
          role: "assistant",
          content: [
            { type: "reasoning", text: "Thinking" },
            { type: "text", text: "final" },
          ],
        },
      ],
    },
    {
      name: "a null content upsert clears the turn",
      entries: [
        agentChunk("a1", "draft"),
        [{ sessionUpdate: "agent_message", messageId: "a1", content: null }],
      ],
      expected: [{ id: "a1", role: "assistant", content: [] }],
    },
    {
      name: "an empty content upsert clears the turn",
      entries: [
        agentChunk("a1", "draft"),
        [{ sessionUpdate: "agent_message", messageId: "a1", content: [] }],
      ],
      expected: [{ id: "a1", role: "assistant", content: [] }],
    },
    {
      name: "an inline image projects as an image part",
      entries: [
        [
          {
            sessionUpdate: "user_message",
            messageId: "u1",
            content: [{ type: "image", data: "AAAA", mimeType: "image/png" }],
          },
        ],
      ],
      expected: [
        {
          id: "u1",
          role: "user",
          content: [{ type: "image", image: "data:image/png;base64,AAAA" }],
        },
      ],
    },
    {
      name: "a staged attachment reference projects as a file part",
      entries: [
        [
          {
            sessionUpdate: "user_message",
            messageId: "u1",
            content: [
              {
                type: "resource_link",
                uri: "hgw-attachment:stage-1/att-1",
                name: "notes.txt",
                mimeType: "text/plain",
              },
            ],
          },
        ],
      ],
      expected: [
        {
          id: "u1",
          role: "user",
          content: [
            {
              type: "file",
              data: "hgw-attachment:stage-1/att-1",
              mimeType: "text/plain",
              filename: "notes.txt",
            },
          ],
        },
      ],
    },
  ]

  for (const { name, entries, expected } of cases) {
    it(name, () => {
      expect(toThreadMessages(fold(entries))).toEqual(expected)
    })
  }

  it("keeps the state when a whole upsert omits content", () => {
    const streamed = fold([agentChunk("a1", "draft")])
    const next = applyUpdate(
      streamed,
      { sessionUpdate: "agent_message", messageId: "a1" },
      TURN_META
    )
    expect(next).toBe(streamed)
  })

  it("ignores an update kind it does not project", () => {
    const streamed = fold([agentChunk("a1", "draft")])
    expect(
      applyUpdate(streamed, { sessionUpdate: "_unprojected" }, TURN_META)
    ).toBe(streamed)
  })

  describe("a replayed failure or Stop", () => {
    const error = { code: "provider_error", message: "Broke" }
    const history = { sequence: 0, turnId: "history" }
    const failedUpsert = (failure: unknown): Entry => [
      { sessionUpdate: "agent_message", messageId: "a1" },
      { ...history, failure },
    ]

    it("fails the message it ends, keeping what it streamed", () => {
      const replayed = fold([
        userChunk("u1", "Go"),
        agentChunk("a1", "Half an answer"),
        failedUpsert({ ...error, at: "2026-09-22T10:00:00.000Z" }),
      ])

      const [, reply] = toThreadMessages(replayed)
      expect(reply?.status).toEqual({
        type: "incomplete",
        reason: "error",
        error,
      })
      expect(reply?.content).toEqual([{ type: "text", text: "Half an answer" }])
      // A replay sends no state, so the Session is not left failed by it.
      expect(replayed.execution.status).not.toBe("failed")
    })

    it.each([
      [
        "fails",
        { failure: { message: "Public words" } },
        {
          type: "incomplete",
          reason: "error",
          error: { message: "Public words" },
        },
      ],
      [
        "stops",
        { stopReason: "cancelled" },
        { type: "incomplete", reason: "cancelled" },
      ],
    ])(
      "%s a message that streamed nothing, as its meta says",
      (_ends, ending, status) => {
        const replayed = fold([
          userChunk("u1", "Go"),
          [
            { sessionUpdate: "agent_message", messageId: "a1", content: [] },
            { ...history, ...ending },
          ],
        ])

        expect(toThreadMessages(replayed)[1]?.status).toEqual(status)
      }
    )

    it("ignores a failure that does not parse", () => {
      const replayed = fold([
        agentChunk("a1", "Fine"),
        failedUpsert({ code: 7 }),
      ])

      expect(toThreadMessages(replayed)[0]?.status).not.toMatchObject({
        reason: "error",
      })
    })
  })

  it("shows a failure awaiting Stop while the Session stays running", () => {
    const error = {
      code: "HGW_INTERACTION_LOST",
      message: "Stop the turn to continue.",
    }
    const failing = fold([
      userChunk("u1", "Pick a branch"),
      stateUpdate({ state: "running" }),
      stateUpdate({ state: "running" }, { ...TURN_META, ...error }),
    ])

    expect(failing.execution).toMatchObject({
      status: "running",
      turnId: "run-1",
      error,
    })
    const hosted = toThreadMessages(failing).at(-1)
    expect(hosted?.role).toBe("assistant")
    expect(hosted?.status).toEqual({
      type: "incomplete",
      reason: "error",
      error,
    })

    // Stopping the turn ends it, and the failure it reported stays on it.
    const stopped = fold(
      [
        stateUpdate(
          { state: "running" },
          { ...TURN_META, execution: "stopping" }
        ),
        stateUpdate({ state: "idle", stopReason: "cancelled" }),
      ],
      failing
    )
    expect(stopped.execution).toMatchObject({ status: "failed", error })
    expect(toThreadMessages(stopped).at(-1)?.status).toEqual({
      type: "incomplete",
      reason: "error",
      error,
    })
  })

  it("keeps unchanged turns reference-equal across updates", () => {
    const first = fold([userChunk("u1", "Hi")])
    const second = fold([agentChunk("a1", "Hello")], first)
    expect(toThreadMessages(second)[0]).toBe(toThreadMessages(first)[0])
    expect(toThreadMessages(second)[1]).not.toBe(undefined)
  })
})

describe("applyUpdate tool calls", () => {
  const started = fold([
    agentChunk("a1", "Working"),
    toolCall({ title: "grep", status: "in_progress" }, TOOL_META),
  ])

  it("creates the call on the message its meta names", () => {
    expect(toThreadMessages(started)).toEqual([
      {
        id: "a1",
        role: "assistant",
        content: [
          { type: "text", text: "Working" },
          {
            type: "tool-call",
            toolCallId: "t1",
            toolName: "grep",
            args: {},
            isError: false,
          },
        ],
      },
    ])
  })

  it("starts a new part for a chunk that follows a tool call", () => {
    const resumed = fold([agentChunk("a1", "Done")], started)
    expect(toThreadMessages(resumed)[0]).toMatchObject({
      content: [
        { type: "text", text: "Working" },
        { type: "tool-call", toolCallId: "t1" },
        { type: "text", text: "Done" },
      ],
    })
  })

  it("falls back to the latest assistant turn without meta", () => {
    const fallback = fold(
      [toolCall({ title: "grep" }, undefined)],
      fold([agentChunk("a9", "Working")])
    )
    expect(toThreadMessages(fallback)[0]).toMatchObject({
      id: "a9",
      content: [{ type: "text", text: "Working" }, { toolCallId: "t1" }],
    })
  })

  it("settles a call on the turn that holds it when the update names no message", () => {
    const answered = fold(
      [
        agentChunk("a2", "Thanks"),
        toolCall(
          { status: "completed", rawOutput: { status: "answered" } },
          undefined
        ),
      ],
      started
    )
    expect(toThreadMessages(answered)).toMatchObject([
      {
        id: "a1",
        content: [
          { type: "text", text: "Working" },
          {
            toolCallId: "t1",
            toolName: "grep",
            result: { status: "answered" },
          },
          { type: "text", text: "Thanks" },
        ],
      },
    ])
  })

  it("settles a call a later segment re-announces on the turn that holds it", () => {
    const resumed = fold(
      [
        toolCall(
          { title: "grep", status: "in_progress" },
          { ...TURN_META, messageId: "a2" }
        ),
        toolCall(
          { status: "completed", rawOutput: { status: "answered" } },
          { ...TURN_META, messageId: "run-2" }
        ),
      ],
      started
    )
    expect(toThreadMessages(resumed)).toMatchObject([
      {
        id: "a1",
        content: [
          { type: "text", text: "Working" },
          {
            toolCallId: "t1",
            toolName: "grep",
            result: { status: "answered" },
          },
        ],
      },
    ])
  })

  it("carries a declared MCP App view as the part's artifact flag", () => {
    const flagged = fold([
      agentChunk("a1", "Working"),
      toolCall({ title: "show_board" }, { ...TOOL_META, app: {} }),
      toolCall({ status: "completed", rawOutput: "done" }, TOOL_META),
    ])
    expect(toThreadMessages(flagged)[0]?.content[1]).toMatchObject({
      toolCallId: "t1",
      artifact: { aos: { app: {} } },
    })
    const running = fold([
      agentChunk("a1", "Working"),
      toolCall({ title: "show_board" }, { ...TOOL_META, app: {} }),
    ])
    expect(toThreadMessages(running)[0]?.content[1]).toMatchObject({
      artifact: { aos: { app: {} } },
    })
    expect(toThreadMessages(running)[0]?.content[1]).not.toHaveProperty(
      "artifact.aos.app.settled"
    )
    expect(toThreadMessages(started)[0]?.content[1]).not.toHaveProperty(
      "artifact"
    )
  })

  it("keeps an App call's ACP facts with its App flag", () => {
    const part = toThreadMessages(
      fold([
        agentChunk("a1", "Working"),
        toolCall(
          { title: "show_board", kind: "fetch" },
          { ...TOOL_META, app: {} }
        ),
      ])
    )[0]?.content[1]
    expect(isMcpAppToolPart(part as { artifact?: unknown })).toBe(true)
    expect(
      readAosToolArtifact((part as { artifact?: unknown }).artifact)
    ).toEqual({ kind: "fetch", app: {} })
  })

  it("marks an App call settled when it completes without a result", () => {
    // A guest's App call arrives without its input or output.
    const settled = fold([
      agentChunk("a1", "Working"),
      toolCall({ title: "show_board" }, { ...TOOL_META, app: {} }),
      toolCall({ status: "completed" }, TOOL_META),
    ])
    const part = toThreadMessages(settled)[0]?.content[1]
    expect(part).toMatchObject({
      artifact: { aos: { app: { settled: true } } },
    })
    expect(part).not.toHaveProperty("result")
  })

  it("marks an App call cancelled when it fails without a result", () => {
    const failed = fold([
      agentChunk("a1", "Working"),
      toolCall({ title: "show_board" }, { ...TOOL_META, app: {} }),
      toolCall({ status: "failed" }, TOOL_META),
    ])
    const part = toThreadMessages(failed)[0]?.content[1]
    expect(part).toMatchObject({
      artifact: { aos: { app: { cancelled: "The tool call failed" } } },
    })
    expect(part).not.toHaveProperty("artifact.aos.app.settled")

    const reported = fold([
      agentChunk("a1", "Working"),
      toolCall({ title: "show_board" }, { ...TOOL_META, app: {} }),
      toolCall({ status: "failed", rawOutput: "boom" }, TOOL_META),
    ])
    expect(toThreadMessages(reported)[0]?.content[1]).not.toHaveProperty(
      "artifact.aos.app.cancelled"
    )
  })

  it("marks an open App call cancelled once its turn ends", () => {
    const open = fold([
      stateUpdate({ state: "running" }, TURN_META),
      agentChunk("a1", "Working"),
      toolCall({ title: "show_board" }, { ...TOOL_META, app: {} }),
    ])
    expect(toThreadMessages(open)[0]?.content[1]).not.toHaveProperty(
      "artifact.aos.app.cancelled"
    )
    const stopped = fold(
      [stateUpdate({ state: "idle", stopReason: "cancelled" })],
      open
    )
    expect(toThreadMessages(stopped)[0]?.content[1]).toMatchObject({
      artifact: {
        aos: {
          app: { cancelled: "The turn ended before the tool call finished" },
        },
      },
    })
  })

  it("drops a call with no turn to hang it off", () => {
    expect(fold([toolCall({ title: "grep" }, undefined)])).toBe(
      initialProjectorState
    )
  })

  it("accumulates argsText from deltas and replaces it when given whole", () => {
    const streaming = fold(
      [
        toolCall({}, { ...TOOL_META, argsTextDelta: '{"q":' }),
        toolCall({}, { ...TOOL_META, argsTextDelta: '"a"}' }),
      ],
      started
    )
    expect(toThreadMessages(streaming)[0]).toMatchObject({
      content: [{ type: "text" }, { argsText: '{"q":"a"}' }],
    })
    const settled = fold(
      [
        toolCall(
          {
            rawInput: { q: "a" },
            status: "completed",
            rawOutput: { ok: true },
          },
          { ...TOOL_META, argsText: '{"q": "a"}' }
        ),
      ],
      streaming
    )
    expect(toThreadMessages(settled)[0]).toMatchObject({
      content: [
        { type: "text" },
        {
          toolCallId: "t1",
          toolName: "grep",
          args: { q: "a" },
          argsText: '{"q": "a"}',
          result: { ok: true },
          isError: false,
        },
      ],
    })
  })

  it("patches only the fields the update carries", () => {
    const failed = fold(
      [
        toolCall(
          { status: "failed", rawOutput: { status: "failed" } },
          TOOL_META
        ),
      ],
      started
    )
    expect(toThreadMessages(failed)[0]).toMatchObject({
      content: [{ type: "text" }, { toolName: "grep", isError: true }],
    })
    const cleared = fold([toolCall({ title: null }, TOOL_META)], failed)
    expect(toThreadMessages(cleared)[0]).toMatchObject({
      content: [{ type: "text" }, { toolName: "t1", isError: true }],
    })
  })

  it("appends streamed tool content as the result it stands in for", () => {
    const streamed = fold(
      [
        [
          {
            sessionUpdate: "tool_call_content_chunk",
            toolCallId: "t1",
            content: {
              type: "content",
              content: { type: "text", text: "line" },
            },
          },
          TURN_META,
        ],
      ],
      started
    )
    expect(toThreadMessages(streamed)[0]).toMatchObject({
      content: [{ type: "text" }, { toolCallId: "t1", result: "line" }],
    })
  })
})

describe("applyUpdate execution", () => {
  /** A live run starting: the live stream always reports its moment. */
  const STARTED_AT = "2026-09-22T10:00:00.000Z"
  const liveStart = stateUpdate(
    { state: "running" },
    { ...TURN_META, at: STARTED_AT }
  )
  /** One finished turn, exactly as a replay from the start projects it. */
  const replayed = fold([
    userChunk("u1", "Hi"),
    stateUpdate({ state: "running" }),
    agentChunk("a1", "Hello"),
    stateUpdate({ state: "idle", stopReason: "end_turn" }),
  ])
  const COMPLETE = { status: { type: "complete", reason: "stop" } }
  /** The next prompt, which the next run answers. */
  const asked = fold([userChunk("u2", "Again")], replayed)
  /** The next run, with the turn its first chunk opened. */
  const answering = fold([liveStart, agentChunk("a2", "Sure")], asked)
  /** A run blocked before it wrote anything, and the turn hosting its ask. */
  const interrupted = fold(
    [liveStart, stateUpdate({ state: "requires_action" })],
    asked
  )

  it("opens the turn the running run streams into", () => {
    expect(answering.execution).toEqual({
      status: "running",
      turnId: "run-1",
      startedAt: Date.parse(STARTED_AT),
    })
    expect(toThreadMessages(answering)[3]).toMatchObject({
      id: "a2",
      status: { type: "running" },
    })
  })

  it("opens the turn a running run's first tool call belongs to", () => {
    const working = fold(
      [
        liveStart,
        toolCall({ title: "grep" }, { ...TURN_META, messageId: "a2" }),
      ],
      asked
    )
    expect(toThreadMessages(working)[3]).toMatchObject({
      id: "a2",
      status: { type: "running" },
    })
  })

  it("leaves the finished turn behind a starting run finished", () => {
    const started = fold([liveStart], replayed)
    expect(started.execution).toEqual({
      status: "running",
      turnId: "run-1",
      startedAt: Date.parse(STARTED_AT),
    })
    expect(started.messages).toBe(replayed.messages)
    expect(toThreadMessages(started)[1]).toMatchObject(COMPLETE)
  })

  it("reopens the stored part of a turn a mid-turn replay settled", () => {
    // The replay closes the live turn's stored part like any other, and the
    // resume restates the run with no moment of its own.
    const replayedAt = (moment: string) => ({ ...TURN_META, at: moment })
    const rebuilt = fold([
      userChunk("u1", "Long task"),
      stateUpdate({ state: "running" }, replayedAt(STARTED_AT)),
      agentChunk("a1", "Step one"),
      stateUpdate(
        { state: "idle", stopReason: "end_turn" },
        replayedAt("2026-09-22T10:04:00.000Z")
      ),
    ])
    const resumed = fold([stateUpdate({ state: "running" })], rebuilt)
    expect(toThreadMessages(resumed)[1]).toMatchObject({
      id: "a1",
      status: { type: "running" },
      metadata: { timing: { streamStartTime: Date.parse(STARTED_AT) } },
    })
    expect(toThreadMessages(resumed)[1]?.metadata?.timing).not.toHaveProperty(
      "totalStreamTime"
    )

    // The run goes on in the stored turn, whose next response joins it.
    const ended = fold(
      [stateUpdate({ state: "idle", stopReason: "end_turn" })],
      resumed
    )
    expect(toThreadMessages(ended)[1]).toMatchObject(COMPLETE)
    const moved = fold([agentChunk("a2", "Step two")], resumed)
    expect(toThreadMessages(moved)).toHaveLength(2)
    expect(toThreadMessages(moved)[1]).toMatchObject({
      id: "a1",
      content: [
        { type: "text", text: "Step one" },
        { type: "text", text: "Step two" },
      ],
      status: { type: "running" },
    })
  })

  it("keeps a turn running when a fresh view resumes it mid-turn", () => {
    // A resume sends the history, then what the running turn streamed, then
    // the run's state dated where it began, so the turn exists before the
    // view knows it runs.
    const opened = fold([
      userChunk("u1", "Long task"),
      agentChunk("a1", "Step one"),
      liveStart,
    ])
    expect(toThreadMessages(opened)[1]).toMatchObject({
      id: "a1",
      status: { type: "running" },
      metadata: { timing: { streamStartTime: Date.parse(STARTED_AT) } },
    })

    // A stored turn is not the run's, even when the run starts right after it.
    const stored = { ...TURN_META, turnId: "history" }
    const history = fold([[agentChunk("a1", "Done")[0], stored], liveStart])
    expect(toThreadMessages(history)[0]?.status).not.toEqual({
      type: "running",
    })
  })

  it("reports a blocked run as waiting for input", () => {
    const blocked = fold([stateUpdate({ state: "requires_action" })], answering)
    expect(blocked.execution).toEqual({
      status: "waiting-for-input",
      turnId: "run-1",
      startedAt: Date.parse(STARTED_AT),
    })
    expect(toThreadMessages(blocked)[3]).toMatchObject({
      status: { type: "requires-action", reason: "interrupt" },
    })

    // Once answered, the gateway restates the run dated where it began, and
    // the turn that waited is live again.
    const answered = fold([liveStart], blocked)
    expect(answered.execution.status).toBe("running")
    expect(toThreadMessages(answered)[3]).toMatchObject({
      id: "a2",
      status: { type: "running" },
    })
  })

  it("hosts an interrupt that arrives before the run's first turn", () => {
    const messages = toThreadMessages(interrupted)
    expect(messages).toHaveLength(4)
    expect(messages[3]).toMatchObject({
      role: "assistant",
      content: [],
      status: { type: "requires-action", reason: "interrupt" },
    })
    expect(messages[1]).toMatchObject(COMPLETE)
    // The hosted turn is the one the run settles when it ends.
    const ended = fold(
      [stateUpdate({ state: "idle", stopReason: "end_turn" })],
      interrupted
    )
    expect(toThreadMessages(ended)[3]).toMatchObject(COMPLETE)
  })

  it("gives a replayed wait to the turn that asked instead of an empty one", () => {
    // Reopening a Session that is waiting replays its turns and only then
    // reports the wait: nothing streamed, so the request belongs to the turn
    // already in the transcript rather than to a turn of its own.
    const reopened = fold([stateUpdate({ state: "requires_action" })], replayed)

    const messages = toThreadMessages(reopened)
    expect(messages).toHaveLength(2)
    expect(messages[1]).toMatchObject({
      role: "assistant",
      status: { type: "requires-action", reason: "interrupt" },
    })
  })

  it("replaces an empty interrupt host with the resumed run's first turn", () => {
    const resumed = fold(
      [stateUpdate({ state: "running" }), agentChunk("a2", "Allowed")],
      interrupted
    )
    const messages = toThreadMessages(resumed)
    expect(messages).toHaveLength(4)
    expect(messages[3]).toMatchObject({
      id: "a2",
      role: "assistant",
      content: [{ type: "text", text: "Allowed" }],
      status: { type: "running" },
    })
    expect(messages[1]).toMatchObject(COMPLETE)
    const ended = fold(
      [stateUpdate({ state: "idle", stopReason: "end_turn" })],
      resumed
    )
    expect(toThreadMessages(ended)[3]).toMatchObject(COMPLETE)

    // A resumed run streams its answer without announcing a new running state,
    // so the host it takes over keeps the pending status until the run settles.
    const unannounced = fold([agentChunk("a2", "Allowed")], interrupted)
    expect(toThreadMessages(unannounced)).toHaveLength(4)
    expect(toThreadMessages(unannounced)[3]).toMatchObject({
      id: "a2",
      content: [{ type: "text", text: "Allowed" }],
      status: { type: "requires-action", reason: "interrupt" },
    })
    const settled = fold(
      [stateUpdate({ state: "idle", stopReason: "end_turn" })],
      unannounced
    )
    expect(toThreadMessages(settled)[3]).toMatchObject(COMPLETE)
  })

  it("keeps an interrupt host the run has already written into", () => {
    // The call the interrupt asked about belongs to the hosted turn, so the
    // turn the run opens next is its own.
    const resumed = fold(
      [
        toolCall({ title: "grep" }, undefined),
        stateUpdate({ state: "running" }),
        agentChunk("a2", "Allowed"),
      ],
      interrupted
    )
    const messages = toThreadMessages(resumed)
    expect(messages).toHaveLength(4)
    expect(messages[3]).toMatchObject({
      content: [
        { type: "tool-call", toolCallId: "t1" },
        { type: "text", text: "Allowed" },
      ],
      status: { type: "running" },
    })
  })

  it("completes the turn when the run ends its turn", () => {
    const idle = fold(
      [stateUpdate({ state: "idle", stopReason: "end_turn" })],
      answering
    )
    expect(idle.execution).toEqual({
      status: "idle",
      turnId: "run-1",
      stopReason: "end_turn",
    })
    expect(toThreadMessages(idle)[3]).toMatchObject(COMPLETE)
  })

  it("leaves the history alone when a run ends without a turn", () => {
    const started = fold([liveStart], replayed)
    const ended = fold(
      [stateUpdate({ state: "idle", stopReason: "cancelled" })],
      started
    )
    expect(ended.execution.status).toBe("idle")
    expect(ended.messages).toBe(replayed.messages)
    expect(toThreadMessages(ended)[1]).toMatchObject(COMPLETE)
  })

  // Nothing stringifies the failure on its way to the UI, so whatever the run
  // named arrives as the one shape the notice localizes.
  it.each([
    [
      "its code and message",
      { code: "provider_error", message: "Broke" },
      { code: "provider_error", message: "Broke" },
    ],
    [
      "the provider and model it ran on",
      {
        code: "provider_error",
        message: "Broke",
        provider: "openai",
        model: "gpt-9",
      },
      {
        code: "provider_error",
        message: "Broke",
        provider: "openai",
        model: "gpt-9",
      },
    ],
    [
      "a normalized code alone",
      { code: "HGW_PROVIDER_RUN_FAILED" },
      { code: "HGW_PROVIDER_RUN_FAILED" },
    ],
    ["no failure detail when it named neither", {}, undefined],
  ])(
    "fails the Session on the error stop reason, carrying %s",
    (_, named, error) => {
      const failed = fold(
        [stateUpdate(ERROR_STOP, { ...TURN_META, ...named })],
        answering
      )
      expect(failed.execution).toEqual({
        status: "failed",
        turnId: "run-1",
        stopReason: "error",
        error,
      })
      expect(toThreadMessages(failed)[3]?.status).toEqual({
        type: "incomplete",
        reason: "error",
        ...(error ? { error } : {}),
      })
    }
  )

  // Nothing tells whether such a turn failed, so it reads as one that did,
  // with its notice: Send stays available and no Stop is offered.
  it("fails the Session on a turn nothing observes", () => {
    const error = {
      code: "HGW_STOP_UNCERTAIN",
      message: "The stop was not confirmed.",
    }
    const unknown = fold(
      [stateUpdate({ state: "unknown" }, { ...TURN_META, ...error })],
      answering
    )
    expect(unknown.execution).toEqual({
      status: "failed",
      turnId: "run-1",
      error,
    })
    expect(toThreadMessages(unknown)[3]?.status).toEqual({
      type: "incomplete",
      reason: "error",
      error,
    })
  })

  it("ignores a state it does not know", () => {
    expect(fold([stateUpdate({ state: "_compacting" })], answering)).toBe(
      answering
    )
  })

  describe("a repeated state", () => {
    /** A child the run left at work, as a state's `background` lists it. */
    const BACKGROUND = [{ type: "subagent", sessionId: "child-1" }] as const
    const USAGE = { inputTokens: 900, outputTokens: 100, totalTokens: 1_000 }
    const COST = { amount: 0.02, currency: "USD" }
    const FAILURE = {
      code: "HGW_INTERACTION_LOST",
      message: "Stop the turn to continue.",
    }
    const ended = stateUpdate(
      { state: "idle", stopReason: "end_turn", usage: USAGE },
      { ...TURN_META, cost: COST }
    )
    /**
     * The state said again as the gateway does when background work starts or
     * ends: the new list, without the usage and cost the turn already counted.
     */
    const repeat = (
      patch: Built<StateUpdate>,
      meta: Record<string, unknown> = TURN_META
    ) => stateUpdate({ ...patch, background: [...BACKGROUND] }, meta)

    // "A repeated snapshot is not a state transition, and a repeated `idle`
    // without a new stop reason is not a new completion."
    it.each([
      [
        "an idle after the turn completed",
        fold([ended], answering),
        repeat({ state: "idle", stopReason: "end_turn" }),
      ],
      [
        "an idle after a failure the run reported before its Stop",
        fold(
          [
            stateUpdate({ state: "running" }, { ...TURN_META, ...FAILURE }),
            stateUpdate({ state: "idle", stopReason: "cancelled" }),
          ],
          answering
        ),
        repeat({ state: "idle", stopReason: "cancelled" }),
      ],
      [
        "a running state mid-turn",
        answering,
        repeat({ state: "running" }, { ...TURN_META, at: STARTED_AT }),
      ],
      [
        "a wait the operator already answered",
        resumeWait(
          fold([stateUpdate({ state: "requires_action" })], answering)
        ),
        repeat({ state: "requires_action" }),
      ],
    ])("changes nothing: %s", (_, settled, repeated) => {
      expect(fold([repeated], settled)).toBe(settled)
    })

    it("applies again once a replay rebuilt the turns it settled", () => {
      // A resume restates the wait the replay rebuilt, whose turn shows it.
      const rebuilt = fold(
        [agentChunk("a2", "Which branch?")],
        clearTranscript(interrupted)
      )
      const resumed = fold([stateUpdate({ state: "requires_action" })], rebuilt)

      expect(toThreadMessages(resumed).at(-1)).toMatchObject({
        id: "a2",
        status: { type: "requires-action", reason: "interrupt" },
      })
    })
  })
})

describe("applyUpdate turn timing", () => {
  const STARTED_AT = "2026-09-22T10:00:00.000Z"
  const COMPLETED_AT = "2026-09-22T10:00:04.500Z"
  const at = (moment?: string) =>
    moment === undefined ? TURN_META : { ...TURN_META, at: moment }
  const started = (moment?: string) =>
    stateUpdate({ state: "running" }, at(moment))
  const settled = (moment?: string) =>
    stateUpdate({ state: "idle", stopReason: "end_turn" }, at(moment))

  it("times a turn by the two moments its run reported", () => {
    const timed = fold([
      started(STARTED_AT),
      agentChunk("a1", "Half"),
      agentChunk("a1", " an answer"),
      toolCall({ title: "grep", status: "completed" }, TOOL_META),
      settled(COMPLETED_AT),
    ])

    expect(toThreadMessages(timed)[0]?.metadata?.timing).toEqual({
      streamStartTime: Date.parse(STARTED_AT),
      totalStreamTime: 4_500,
      totalChunks: 2,
      toolCallCount: 1,
    })
  })

  it("keeps the start of a turn whose run has not ended", () => {
    const open = fold([started(STARTED_AT), agentChunk("a1", "Working")])

    expect(toThreadMessages(open)[0]?.metadata?.timing).toEqual({
      streamStartTime: Date.parse(STARTED_AT),
      totalChunks: 1,
      toolCallCount: 0,
    })
  })

  it("keeps the start when the run repeats its running state untimed", () => {
    const timed = fold([
      started(STARTED_AT),
      started(),
      agentChunk("a1", "Done"),
      settled(COMPLETED_AT),
    ])

    expect(toThreadMessages(timed)[0]?.metadata?.timing).toMatchObject({
      streamStartTime: Date.parse(STARTED_AT),
      totalStreamTime: 4_500,
    })
  })

  it("leaves a turn untimed when its run reported no moment", () => {
    const untimed = fold([started(), agentChunk("a1", "Hello"), settled()])

    expect(toThreadMessages(untimed)[0]?.metadata).toBeUndefined()
  })

  it("settles and times the turn a replayed run's chunks opened", () => {
    const replayed = fold([
      userChunk("hermes-row-41", "Ship it"),
      started(STARTED_AT),
      agentChunk("hermes-row-42", "Shipped"),
      settled(COMPLETED_AT),
    ])

    expect(toThreadMessages(replayed)[1]).toMatchObject({
      id: "hermes-row-42",
      status: { type: "complete", reason: "stop" },
      metadata: {
        timing: {
          streamStartTime: Date.parse(STARTED_AT),
          totalStreamTime: 4_500,
        },
      },
    })
  })
})

describe("applyUpdate Session metadata", () => {
  const plan = (planId: string): Built<SessionUpdate> => ({
    sessionUpdate: "plan_update",
    plan: {
      type: "items",
      planId,
      entries: [{ content: "Ship", priority: "medium", status: "in_progress" }],
    },
  })
  const todos = [{ id: "todo-1", label: "Ship", status: "active" }]

  it("takes the Session Todos from the plan meta", () => {
    const planned = fold([[plan(HGW_PLAN_ID), { ...TURN_META, todos }]])
    expect(planned.todos).toEqual(todos)
  })

  it("ignores a plan that is not the Session's own", () => {
    expect(fold([[plan("other"), { ...TURN_META, todos }]])).toBe(
      initialProjectorState
    )
  })

  it("ignores a plan whose meta has no Todos", () => {
    expect(fold([[plan(HGW_PLAN_ID), TURN_META]])).toBe(initialProjectorState)
  })

  it("records title, config options, and commands, and leaves usage to the composer", () => {
    const projected = fold([
      [{ sessionUpdate: "usage_update", used: 10, size: 100 }, TURN_META],
      [{ sessionUpdate: "session_info_update", title: "Ship it" }],
      [
        {
          sessionUpdate: "config_option_update",
          configOptions: [
            {
              type: "select",
              configId: "model",
              name: "Model",
              currentValue: "sonnet",
              options: [],
            },
          ],
        },
      ],
      [
        {
          sessionUpdate: "available_commands_update",
          availableCommands: [
            { type: "command", name: "plan", description: "Plan the work" },
          ],
        },
      ],
    ])
    expect(projected.title).toBe("Ship it")
    expect(projected.configOptions).toEqual([
      {
        type: "select",
        configId: "model",
        name: "Model",
        currentValue: "sonnet",
        options: [],
      },
    ])
    expect(projected.commands).toEqual([
      { type: "command", name: "plan", description: "Plan the work" },
    ])
  })

  it("clears a title the Session dropped", () => {
    const named = fold([
      [{ sessionUpdate: "session_info_update", title: "Ship" }],
    ])
    const cleared = fold(
      [[{ sessionUpdate: "session_info_update", title: null }]],
      named
    )
    expect(cleared.title).toBeUndefined()
  })
})

describe("artifact links", () => {
  const answered = fold([userChunk("u1", "Hi"), agentChunk("a1", "Hello")])

  it("appends a published link to its turn as an artifact", () => {
    expect(
      toThreadMessages(fold([artifactLink("a1")], answered))[1]
    ).toMatchObject({
      content: [
        { type: "text", text: "Hello" },
        { type: "data", name: ARTIFACT_DATA_PART_NAME, data: ARTIFACT },
      ],
    })
  })

  it("shows a prompt echo's artifact links as artifacts, once each", () => {
    const echo: Entry = [
      {
        sessionUpdate: "user_message",
        messageId: "u2",
        content: [
          { type: "text", text: "Look" },
          {
            type: "resource_link",
            uri: "artifact://art-1",
            name: "chart.json",
            mimeType: "application/json",
          },
        ],
      },
    ]

    expect(toThreadMessages(fold([echo, echo], answered))[2]).toMatchObject({
      role: "user",
      content: [
        { type: "text", text: "Look" },
        { type: "data", name: ARTIFACT_DATA_PART_NAME, data: ARTIFACT },
      ],
    })
    const [, , prompt] = toThreadMessages(fold([echo, echo], answered))
    expect(prompt).toEqual({
      id: "u2",
      role: "user",
      content: [
        { type: "text", text: "Look" },
        { type: "data", name: ARTIFACT_DATA_PART_NAME, data: ARTIFACT },
      ],
    })
  })

  it("carries the size the publisher reported", () => {
    const [, answer] = toThreadMessages(
      fold([artifactLink("a1", { size: 2_048 })], answered)
    )
    expect(answer).toMatchObject({
      content: [
        { type: "text" },
        { type: "data", data: { ...ARTIFACT, sizeBytes: 2_048 } },
      ],
    })
  })

  it("appends a replayed link to the earlier turn it names", () => {
    const replayed = fold(
      [userChunk("u2", "And again"), agentChunk("a2", "Still here")],
      answered
    )
    const messages = toThreadMessages(fold([artifactLink("a1")], replayed))

    expect(messages[1]).toMatchObject({
      content: [{ type: "text", text: "Hello" }, { data: ARTIFACT }],
    })
    expect(messages[3]).toMatchObject({
      content: [{ type: "text", text: "Still here" }],
    })
  })

  it("keeps an attachment's link on the user turn that carried it", () => {
    const [user] = toThreadMessages(
      fold([artifactLink("u1", {}, "user_message_chunk")], answered)
    )
    expect(user).toMatchObject({
      role: "user",
      content: [{ type: "text", text: "Hi" }, { data: ARTIFACT }],
    })
  })

  it("reads an id the link had to encode", () => {
    const [, answer] = toThreadMessages(
      fold(
        [artifactLink("a1", { uri: "artifact://q3%2Freport%231" })],
        answered
      )
    )
    expect(answer).toMatchObject({
      content: [
        { type: "text" },
        {
          type: "data",
          data: {
            id: "q3/report#1",
            source: { type: "provider", reference: "q3/report#1" },
          },
        },
      ],
    })
  })

  it.each([
    "https://aos.example/api/v1/agents/researcher/sessions/s1/artifacts/art-1",
    "artifact://art-1/../../secrets",
  ])("keeps a link to %s an ordinary file, never an artifact", (uri) => {
    const [, answer] = toThreadMessages(
      fold([artifactLink("a1", { uri })], answered)
    )
    expect(answer?.content).not.toContainEqual(
      expect.objectContaining({ type: "data" })
    )
    expect(answer?.content).toHaveLength(2)
  })

  it("grants one artifact once however often a replay announces it", () => {
    const once = fold([artifactLink("a1")], answered)

    expect(fold([artifactLink("a1")], once)).toEqual(once)
  })
})

describe("from-start replay", () => {
  const page: readonly Entry[] = [
    userChunk("u1", "Ship it"),
    stateUpdate(
      { state: "running" },
      { ...TURN_META, at: "2026-09-22T10:00:00.000Z" }
    ),
    agentChunk("a1", "Shipped"),
    toolCall({ title: "grep", status: "completed" }, TOOL_META),
    stateUpdate(
      { state: "idle", stopReason: "end_turn" },
      { ...TURN_META, at: "2026-09-22T10:00:01.000Z" }
    ),
  ]

  it("projects one copy of every part however often the page replays", () => {
    const once = fold(page)
    const twice = fold(page, clearTranscript(once))

    expect(toThreadMessages(twice)).toEqual(toThreadMessages(once))
  })

  it("keeps a prompt the provider has not echoed yet", () => {
    const localId = `${LOCAL_PROMPT_PREFIX}1`
    const sending = fold([userChunk(localId, "Ship it again")], fold(page))
    const cleared = clearTranscript(sending)

    expect(toThreadMessages(cleared).map((message) => message.id)).toEqual([
      localId,
    ])
    expect(clearTranscript(cleared)).toBe(cleared)
    // The replay carries the provider's own copy of that prompt, and the reply
    // to the prompt re-keys the local turn onto it.
    const replayed = fold([userChunk("u2", "Ship it again")], cleared)
    expect(
      toThreadMessages(renameMessage(replayed, localId, "u2")).map(
        (message) => message.id
      )
    ).toEqual(["u2"])
  })
})

describe("prependMessages", () => {
  const ids = (state: ProjectorState) =>
    toThreadMessages(state).map((message) => message.id)

  it("places an older page's unseen messages first and skips ids already present", () => {
    const current = fold([
      userChunk("u2", "Newer question"),
      agentChunk("a2", "Newer answer"),
    ])
    // A turn landed between the two reads, so the older page overlaps the
    // newest one by a turn the thread already shows.
    const older = fold([
      userChunk("u1", "First question"),
      agentChunk("a1", "First answer"),
      userChunk("u2", "Stale copy"),
    ])

    const prepended = prependMessages(current, older)

    expect(ids(prepended)).toEqual(["u1", "a1", "u2", "a2"])
    expect(prepended.messages[2]).toBe(current.messages[0])
  })

  it("keeps the state it has when the page holds nothing new", () => {
    const current = fold([userChunk("u1", "Ship it")])

    expect(prependMessages(current, current)).toBe(current)
    expect(prependMessages(current, initialProjectorState)).toBe(current)
  })
})

describe("local turn bookkeeping", () => {
  const sent = fold([userChunk("local-1", "Hi"), agentChunk("a1", "Hello")])

  it("re-keys an optimistic turn onto the provider id", () => {
    const rekeyed = renameMessage(sent, "local-1", "u1")
    expect(toThreadMessages(rekeyed)[0]).toMatchObject({ id: "u1" })
  })

  it("retains only the turns the runtime kept", () => {
    expect(
      toThreadMessages(retainMessages(sent, ["local-1"])).map((m) => m.id)
    ).toEqual(["local-1"])
    expect(retainMessages(sent, ["local-1", "a1"])).toBe(sent)
  })

  it("hands back the blocks a turn was sent with", () => {
    expect(messageBlocks(sent, "local-1")).toEqual([
      { type: "text", text: "Hi" },
    ])
    expect(messageBlocks(sent, "missing")).toEqual([])
  })

  it("reports a refusal in the same failure shape a failed run uses", () => {
    const refused = failLatestTurn(sent, {
      message: "This Session is still busy.",
    })
    expect(toThreadMessages(refused)[1]?.status).toEqual({
      type: "incomplete",
      reason: "error",
      error: { message: "This Session is still busy." },
    })
  })
})

describe("one turn per user message", () => {
  const STARTED_AT = "2026-09-22T10:00:00.000Z"
  const COMPLETED_AT = "2026-09-22T10:00:04.500Z"
  /** A run's responses and thoughts, each its own message, as the gateway streams them. */
  const streaming = fold([
    userChunk("u1", "Ship it"),
    stateUpdate({ state: "running" }, { ...TURN_META, at: STARTED_AT }),
    thoughtChunk("r1-thought", "Plan"),
    agentChunk("r1", "Checking"),
    toolCall({ title: "grep" }, { ...TURN_META, messageId: "r1" }),
    agentChunk("r2", "Done"),
  ])
  const ended = fold(
    [
      stateUpdate(
        { state: "idle", stopReason: "end_turn" },
        { ...TURN_META, at: COMPLETED_AT }
      ),
    ],
    streaming
  )

  it("shows a run's messages as one message, in arrival order, open until idle", () => {
    const [user, turn, ...rest] = toThreadMessages(streaming)
    expect(rest).toEqual([])
    expect(user).toMatchObject({ id: "u1", role: "user" })
    expect(turn).toMatchObject({
      id: "r1-thought",
      role: "assistant",
      content: [
        { type: "reasoning", text: "Plan" },
        { type: "text", text: "Checking" },
        { type: "tool-call", toolCallId: "t1" },
        { type: "text", text: "Done" },
      ],
      status: { type: "running" },
    })
    expect(toThreadMessages(ended)[1]).toMatchObject({
      id: "r1-thought",
      status: { type: "complete", reason: "stop" },
      metadata: {
        timing: {
          streamStartTime: Date.parse(STARTED_AT),
          totalStreamTime: 4_500,
          totalChunks: 3,
          toolCallCount: 1,
        },
      },
    })
  })

  it("rebuilds the same turn from the provider's stored messages", () => {
    const stored = fold(
      [
        userChunk("u1", "Ship it"),
        thoughtChunk("r1-thought", "Plan"),
        agentChunk("r1", "Checking"),
        toolCall(
          { title: "grep", status: "completed" },
          { ...TURN_META, messageId: "r1" }
        ),
        agentChunk("r2", "Done"),
        userChunk("u2", "Again"),
        agentChunk("r3", "Again done"),
      ],
      clearTranscript(ended)
    )
    const messages = toThreadMessages(stored)
    expect(messages.map(({ id, role }) => [id, role])).toEqual([
      ["u1", "user"],
      ["r1-thought", "assistant"],
      ["u2", "user"],
      ["r3", "assistant"],
    ])
    expect(messages[1]?.content).toEqual(toThreadMessages(ended)[1]?.content)
  })

  it("shows a stored turn the provider started on its own apart, led by its notice", () => {
    const notice = { severity: "info", title: "/loop wakeup #1", kind: "loop" }
    const stored = fold([
      userChunk("u1", "Reply only: OK"),
      agentChunk("a1", "OK"),
      [
        {
          sessionUpdate: "agent_message",
          messageId: "a2",
          content: [],
        },
        { opensTurn: true, notice },
      ],
      agentChunk("a2", "TICK"),
    ])

    expect(toThreadMessages(stored)).toMatchObject([
      { id: "u1" },
      { id: "a1", content: [{ type: "text", text: "OK" }] },
      {
        id: "a2",
        content: [
          { type: "data", name: NOTICE_DATA_PART_NAME, data: notice },
          { type: "text", text: "TICK" },
        ],
      },
    ])
  })

  it("shows a run no prompt opened as a turn of its own, however many responses it streams", () => {
    const woken = fold(
      [
        stateUpdate(
          { state: "running" },
          { ...TURN_META, turnId: "run-2", at: COMPLETED_AT }
        ),
        agentChunk("w1", "Checking"),
        agentChunk("w2", "TICK"),
      ],
      ended
    )

    const messages = toThreadMessages(woken)
    expect(messages.map(({ id }) => id)).toEqual(["u1", "r1-thought", "w1"])
    expect(messages[1]).toEqual(toThreadMessages(ended)[1])
    expect(messages[2]).toMatchObject({
      content: [
        { type: "text", text: "Checking" },
        { type: "text", text: "TICK" },
      ],
    })
  })

  it("keeps a turn nothing touched reference-equal", () => {
    const later = fold([userChunk("u2", "Again")], ended)
    expect(toThreadMessages(later)[1]).toBe(toThreadMessages(ended)[1])
  })

  it("retains a turn with every message it groups", () => {
    expect(retainMessages(ended, ["u1", "r1-thought"])).toBe(ended)
    expect(
      toThreadMessages(retainMessages(ended, ["u1"])).map(({ id }) => id)
    ).toEqual(["u1"])
  })
})

const toolPartOf = (state: ProjectorState, toolCallId = "t1") =>
  toThreadMessages(state)
    .flatMap((message) =>
      Array.isArray(message.content) ? message.content : []
    )
    .find(
      (part) => part.type === "tool-call" && part.toolCallId === toolCallId
    ) as ToolCallMessagePart | undefined

const aosOf = (state: ProjectorState, toolCallId?: string) =>
  readAosToolArtifact(toolPartOf(state, toolCallId)?.artifact)

const base64 = (bytes: string | readonly number[]) =>
  Buffer.from(typeof bytes === "string" ? bytes : [...bytes]).toString("base64")

const terminalUpdate = (patch: Record<string, unknown>): Entry => [
  { sessionUpdate: "terminal_update", terminalId: "term-1", ...patch },
  TURN_META,
]

const terminalChunk = (bytes: string | readonly number[]): Entry => [
  {
    sessionUpdate: "terminal_output_chunk",
    terminalId: "term-1",
    data: base64(bytes),
  },
  TURN_META,
]

const toolContent = (
  content: Built<ToolCallContent>,
  toolCallId = "t1"
): Entry => [
  { sessionUpdate: "tool_call_content_chunk", toolCallId, content },
  { ...TOOL_META },
]

const terminalContent = toolContent({ type: "terminal", terminalId: "term-1" })

describe("applyUpdate tool facts", () => {
  it("names the call by its programmatic name and reads its kind and locations", () => {
    const state = fold([
      toolCall(
        {
          title: "Read notes.md",
          name: "read_file",
          kind: "read",
          status: "in_progress",
          locations: [{ path: "/w/notes.md", line: 3 }, { path: "/w/b.md" }],
        },
        TOOL_META
      ),
    ])
    expect(toolPartOf(state)?.toolName).toBe("read_file")
    expect(aosOf(state)).toEqual({
      kind: "read",
      locations: [{ path: "/w/notes.md", line: 3 }, { path: "/w/b.md" }],
    })
  })

  it("falls back to the title and drops a kind the tool UI does not know", () => {
    const state = fold([
      toolCall({ title: "Mystery", kind: "teleport" }, TOOL_META),
    ])
    expect(toolPartOf(state)?.toolName).toBe("Mystery")
    expect(toolPartOf(state)?.artifact).toBeUndefined()
  })

  it("carries diff content as the call's diffs", () => {
    const state = fold([
      toolCall(
        {
          title: "Edit",
          status: "completed",
          content: [
            {
              type: "diff",
              changes: [
                { operation: "modify", path: "a.ts" },
                { operation: "move", path: "c.ts", oldPath: "b.ts" },
              ],
              patch: { format: "git_patch", text: "+one\n-two" },
            },
          ],
        },
        TOOL_META
      ),
    ])
    expect(aosOf(state)?.diffs).toEqual([
      {
        changes: [
          { kind: "modify", path: "a.ts" },
          { kind: "move", path: "c.ts", oldPath: "b.ts" },
        ],
        patch: "+one\n-two",
      },
    ])
  })

  it("times the call from its reported start and end", () => {
    const state = fold([
      toolCall(
        { title: "grep" },
        { ...TOOL_META, startedAt: "2026-01-01T00:00:00.000Z" }
      ),
      toolCall(
        { status: "completed" },
        { ...TOOL_META, completedAt: "2026-01-01T00:00:02.000Z" }
      ),
    ])
    const startedAt = Date.parse("2026-01-01T00:00:00.000Z")
    expect(toolPartOf(state)?.timing).toEqual({
      startedAt,
      completedAt: startedAt + 2000,
    })
  })

  it("times the call from its end and duration when it reported no start", () => {
    const completedAt = Date.parse("2026-01-01T00:00:05.000Z")
    const state = fold([
      toolCall(
        { title: "grep", status: "completed" },
        {
          ...TOOL_META,
          completedAt: "2026-01-01T00:00:05.000Z",
          durationMs: 1500,
        }
      ),
    ])
    expect(toolPartOf(state)?.timing).toEqual({
      startedAt: completedAt - 1500,
      completedAt,
    })
  })

  it("times the call from its duration alone when it reported neither end", () => {
    const state = fold([
      toolCall(
        { title: "terminal", status: "completed" },
        { ...TOOL_META, durationMs: 201 }
      ),
    ])
    const timing = toolPartOf(state)?.timing
    expect(timing?.completedAt).toBeDefined()
    expect((timing?.completedAt ?? 0) - (timing?.startedAt ?? 0)).toBe(201)
  })

  it("appends partial output held back until its call appears", () => {
    const early = fold([
      agentChunk("a1", "Working"),
      toolContent({
        type: "content",
        content: { type: "text", text: "early " },
      }),
    ])
    expect(toolPartOf(early)).toBeUndefined()
    const state = fold(
      [
        toolCall({ title: "run", status: "in_progress" }, TOOL_META),
        toolContent({
          type: "content",
          content: { type: "text", text: "late" },
        }),
      ],
      early
    )
    expect(toolPartOf(state)?.result).toBe("early late")
    expect(state.early).toBeUndefined()
  })

  it("drops output still waiting for a call when the run ends", () => {
    const state = fold([
      toolContent({ type: "content", content: { type: "text", text: "x" } }),
      stateUpdate({ state: "idle", stopReason: "end_turn" }),
    ])
    expect(state.early).toBeUndefined()
  })
})

describe("applyUpdate terminals", () => {
  const opened = fold([
    toolCall({ title: "bash", status: "in_progress" }, TOOL_META),
    terminalUpdate({ command: "ls", cwd: "/w" }),
    terminalContent,
  ])

  it("streams a terminal's output into the call that shows it", () => {
    const state = fold([terminalChunk("one\n"), terminalChunk("two\n")], opened)
    expect(aosOf(state)?.terminals).toEqual([
      {
        terminalId: "term-1",
        command: "ls",
        cwd: "/w",
        output: "one\ntwo\n",
        running: true,
      },
    ])
  })

  it("decodes a character split across two chunks", () => {
    // "é" is 0xC3 0xA9 in UTF-8; the chunk boundary falls between them.
    const state = fold(
      [terminalChunk([0x61, 0xc3]), terminalChunk([0xa9, 0x62])],
      opened
    )
    expect(aosOf(state)?.terminals?.[0]?.output).toBe("aéb")
  })

  it("replaces the output with a snapshot and reports the exit", () => {
    const state = fold(
      [
        terminalChunk("stale"),
        terminalUpdate({
          output: { data: base64("fresh") },
          exitStatus: { exitCode: 2, signal: null },
        }),
      ],
      opened
    )
    expect(aosOf(state)?.terminals).toEqual([
      {
        terminalId: "term-1",
        command: "ls",
        cwd: "/w",
        output: "fresh",
        running: false,
        exitCode: 2,
        signal: null,
      },
    ])
  })

  it("keeps only the tail of a long output", () => {
    const state = fold(
      [
        terminalChunk("head"),
        terminalChunk("x".repeat(TERMINAL_TAIL_LIMIT)),
        terminalChunk("end"),
      ],
      opened
    )
    const terminal = aosOf(state)?.terminals?.[0]
    expect(terminal?.output).toHaveLength(TERMINAL_TAIL_LIMIT)
    expect(terminal?.output.endsWith("xend")).toBe(true)
    expect(terminal?.truncated).toBe(true)
  })

  it("shows output that streamed before the call named its terminal", () => {
    const state = fold([
      toolCall({ title: "bash", status: "in_progress" }, TOOL_META),
      terminalUpdate({}),
      terminalChunk("early"),
      terminalContent,
    ])
    expect(aosOf(state)?.terminals?.[0]?.output).toBe("early")
  })

  it("lists a terminal the settled content restates once, and stops it running", () => {
    const state = fold(
      [
        terminalChunk("done"),
        toolCall(
          {
            status: "completed",
            content: [
              { type: "content", content: { type: "text", text: "done" } },
              { type: "terminal", terminalId: "term-1" },
              { type: "terminal", terminalId: "term-1" },
            ],
          },
          TOOL_META
        ),
      ],
      opened
    )
    expect(aosOf(state)?.terminals).toMatchObject([
      { terminalId: "term-1", output: "done", running: false },
    ])
  })

  it("forgets terminals with the transcript a replay resends", () => {
    expect(clearTranscript(fold([terminalChunk("x")], opened)).terminals).toBe(
      undefined
    )
  })
})

describe("applyUpdate child Sessions", () => {
  const CHILD_ID = "child-1"
  /** A child Session's report on its parent, as ACP v2 `subagent_update`. */
  const report = (
    patch: Omit<Built<SubagentUpdate>, "sessionId">,
    meta: Record<string, unknown> = { ...TURN_META, toolCallId: "t1" },
    sessionId = CHILD_ID
  ): Entry => [{ sessionUpdate: "subagent_update", sessionId, ...patch }, meta]
  /** Folds what a child Session sent under its own id. */
  const inChild = (
    state: ProjectorState,
    entries: readonly Entry[],
    childId = CHILD_ID
  ) =>
    entries.reduce<ProjectorState>(
      (next, [update, meta]) => applyChildUpdate(next, childId, update, meta),
      state
    )
  const SPAWN_START = "2026-10-17T09:00:00.000Z"
  const spawnCall = toolCall(
    { title: "delegate", name: "delegate_task", status: "in_progress" },
    { ...TOOL_META, startedAt: SPAWN_START }
  )
  const announced = fold([
    spawnCall,
    report(
      {
        title: "Research the tiers",
        description: "Compare the pricing tiers",
        state: { state: "running" },
        capabilities: { cancel: {} },
      },
      {
        ...TURN_META,
        toolCallId: "t1",
        model: "opus",
        filesRead: ["a.ts", "b.ts"],
        filesWritten: ["c.ts"],
        durationMs: 4000,
        summary: "The tiers match.",
      }
    ),
  ])
  /** Each child reads on an entry of its own, after the call that spawned it. */
  const ENTRY_ID = `aos-subagent-${CHILD_ID}`
  const entryOf = (state: ProjectorState) => aosOf(state, ENTRY_ID)?.subagent
  const nested = (state: ProjectorState, toolCallId = ENTRY_ID) =>
    toolPartOf(state, toolCallId)?.messages?.map(({ id, role, content }) => ({
      id,
      role,
      content,
    }))
  /** The tool-call ids of one turn, in the order the thread reads them. */
  const callIds = (state: ProjectorState, turn = 0) => {
    const content = toThreadMessages(state)[turn]?.content
    return (Array.isArray(content) ? content : []).flatMap((part) =>
      part.type === "tool-call" ? [part.toolCallId] : []
    )
  }

  it("builds the entry after the call that spawned it from the child Session", () => {
    const state = inChild(announced, [
      agentChunk("c1", "Looking"),
      [
        {
          sessionUpdate: "tool_call_update",
          toolCallId: "t2",
          name: "web_search",
          status: "in_progress",
        },
        { ...TURN_META, messageId: "c1" },
      ],
    ])

    expect(toThreadMessages(state)).toHaveLength(1)
    expect(callIds(state)).toEqual(["t1", ENTRY_ID])
    expect(aosOf(state)).toEqual({ delegated: 1 })
    // The child's reports carry no start, so it works from its call's.
    expect(toolPartOf(state, ENTRY_ID)?.timing).toEqual({
      startedAt: Date.parse(SPAWN_START),
    })
    expect(entryOf(state)).toEqual({
      id: CHILD_ID,
      childSessionId: CHILD_ID,
      goal: "Research the tiers",
      brief: "Compare the pricing tiers",
      status: "running",
      depth: 1,
      cancellable: true,
      model: "opus",
      filesRead: ["a.ts", "b.ts"],
      filesWritten: ["c.ts"],
      durationMs: 4000,
      summary: "The tiers match.",
    })
    expect(nested(state)).toMatchObject([
      {
        id: "c1",
        role: "assistant",
        content: [
          { type: "text", text: "Looking" },
          { type: "tool-call", toolCallId: "t2", toolName: "web_search" },
        ],
      },
    ])
  })

  it.each([
    [{ state: "running" }, "running"],
    [{ state: "requires_action" }, "waiting"],
    [{ state: "idle", stopReason: "end_turn" }, "completed"],
    [{ state: "idle", stopReason: "cancelled" }, "cancelled"],
    [
      {
        state: "idle",
        stopReason: "error",
        error: { code: -32603, message: "internal_error" },
      },
      "failed",
    ],
    [{ state: "unknown" }, "unknown"],
  ] as const)("reads a child's %o state as %s", (childState, status) => {
    const state = fold([report({ state: childState })], announced)
    expect(entryOf(state)?.status).toBe(status)
  })

  // A child still at work when its parent's turn ends goes on as background
  // activity: its reports and its own updates arrive between turns, under the
  // turn that spawned it, and reach its card while the parent stays idle.
  it("keeps a child that outlives its parent's turn on its card, the parent idle", () => {
    const background = { ...TURN_META, background: true }
    const ended = fold([
      stateUpdate({ state: "running" }),
      agentChunk("a1", "Delegating."),
      spawnCall,
      report({ title: "Research the tiers", state: { state: "running" } }),
      stateUpdate({ state: "idle", stopReason: "end_turn" }),
    ])
    const later = inChild(
      fold(
        [
          report(
            { state: { state: "idle", stopReason: "end_turn" } },
            background
          ),
        ],
        ended
      ),
      [
        [
          {
            sessionUpdate: "agent_message_chunk",
            messageId: "c1",
            content: { type: "text", text: "Tiers compared." },
          },
          background,
        ],
      ]
    )

    expect(later.execution.status).toBe("idle")
    expect(toThreadMessages(later)[0]?.status).toEqual({
      type: "complete",
      reason: "stop",
    })
    expect(entryOf(later)?.status).toBe("completed")
    expect(nested(later)).toMatchObject([
      { id: "c1", content: [{ type: "text", text: "Tiers compared." }] },
    ])
  })

  // With nobody watching, the gateway stops following a child still at work
  // when its parent's turn ends, and says so in one last report: nothing
  // confirms how it ended.
  it("reads a child no longer followed as unconfirmed, until a replay restates how it ended", () => {
    const unfollowed = fold(
      [report({ state: { state: "unknown" }, capabilities: {} }, TURN_META)],
      announced
    )
    expect(entryOf(unfollowed)).toMatchObject({
      status: "unknown",
      cancellable: false,
    })

    const replayed = fold(
      [spawnCall, report({ state: { state: "idle", stopReason: "end_turn" } })],
      clearTranscript(unfollowed)
    )
    expect(entryOf(replayed)?.status).toBe("completed")
  })

  it("patches what a later report restates, and replaces its capabilities whole", () => {
    const state = fold(
      [report({ title: null, capabilities: {} }, TURN_META)],
      announced
    )
    expect(callIds(state)).toEqual(["t1", ENTRY_ID])
    expect(entryOf(state)).toMatchObject({
      goal: "Compare the pricing tiers",
      cancellable: false,
      model: "opus",
      summary: "The tiers match.",
    })
  })

  // A child's tokens are its own, so its settled usage counts for its card
  // alone and never reaches its parent's turn.
  it("counts the tokens the child's own settled state reports", () => {
    const state = inChild(announced, [
      stateUpdate({
        state: "idle",
        stopReason: "end_turn",
        usage: { totalTokens: 900, inputTokens: 700, outputTokens: 200 },
      }),
    ])
    expect(entryOf(state)).toMatchObject({
      status: "completed",
      tokens: 900,
    })
    expect(state.execution).toEqual(announced.execution)
  })

  it("shows the child after its spawning call once that call appears", () => {
    const state = fold([
      agentChunk("a1", "Delegating"),
      report({ title: "Research the tiers" }),
      spawnCall,
    ])
    expect(toThreadMessages(state)[0]?.content).toHaveLength(3)
    expect(callIds(state)).toEqual(["t1", ENTRY_ID])
    expect(entryOf(state)?.goal).toBe("Research the tiers")
  })

  it("gives each child of a batch its own entry after the call, in announcement order", () => {
    const second = (patch: Omit<Built<SubagentUpdate>, "sessionId">) =>
      report(patch, undefined, "child-2")
    const live = fold([
      spawnCall,
      report({ title: "Research Northwind's 2026 pricing" }),
      second({ title: "Reconcile September's supplier invoices" }),
      agentChunk("a1", "Both are underway."),
      second({ state: { state: "running" } }),
    ])
    // A replay may announce both children ahead of the call they wait for.
    const replayed = fold(
      [
        report({ title: "Research Northwind's 2026 pricing" }),
        second({ title: "Reconcile September's supplier invoices" }),
        spawnCall,
      ],
      clearTranscript(live)
    )

    for (const state of [live, replayed]) {
      expect(callIds(state)).toEqual(["t1", ENTRY_ID, "aos-subagent-child-2"])
      expect(aosOf(state)?.delegated).toBe(2)
    }
    expect(aosOf(live, "aos-subagent-child-2")?.subagent).toMatchObject({
      goal: "Reconcile September's supplier invoices",
      status: "running",
    })
  })

  it("gives a child no call names a card of its own", () => {
    const state = fold([
      agentChunk("a1", "Working"),
      report({ title: "Orphan" }, TURN_META, "child-9"),
    ])
    const card = toolPartOf(state, "aos-subagent-child-9")
    expect(card?.toolName).toBe("subagent")
    expect(card?.timing).toBeUndefined()
    expect(readAosToolArtifact(card?.artifact)?.subagent).toMatchObject({
      id: "child-9",
      goal: "Orphan",
    })
  })

  // A child announces its own children on itself, and each sends under its
  // own id, which reaches this Session's projection the same way.
  it("nests a child's own child under the call that spawned it", () => {
    const state = inChild(
      inChild(announced, [
        [
          {
            sessionUpdate: "tool_call_update",
            toolCallId: "t3",
            name: "delegate_task",
            status: "in_progress",
          },
          { ...TURN_META, messageId: "c1" },
        ],
        report(
          { title: "Check one tier" },
          { ...TURN_META, toolCallId: "t3" },
          "child-2"
        ),
      ]),
      [agentChunk("g1", "Checked")],
      "child-2"
    )
    const childCall = toolPartOf(state, ENTRY_ID)?.messages?.[0]?.content.find(
      (part) =>
        part.type === "tool-call" && part.toolCallId === "aos-subagent-child-2"
    ) as ToolCallMessagePart | undefined
    expect(readAosToolArtifact(childCall?.artifact)?.subagent).toMatchObject({
      id: "child-2",
      goal: "Check one tier",
      depth: 2,
    })
    expect(childCall?.messages?.[0]?.content).toMatchObject([
      { type: "text", text: "Checked" },
    ])
  })

  it("keeps the updates of a child no report announced yet until one does", () => {
    const early = inChild(fold([spawnCall]), [agentChunk("c1", "Early")])
    expect(entryOf(early)).toBeUndefined()

    const state = fold([report({ title: "Research the tiers" })], early)
    expect(nested(state)).toMatchObject([
      { id: "c1", content: [{ type: "text", text: "Early" }] },
    ])
  })

  it("lays the child's permission requests over its own transcript", () => {
    const state = applyChildApprovals(
      inChild(announced, [
        [
          {
            sessionUpdate: "tool_call_update",
            toolCallId: "t2",
            name: "bash",
            status: "pending",
          },
          { ...TURN_META, messageId: "c1" },
        ],
      ]),
      CHILD_ID,
      [
        {
          id: "child-permission",
          toolCallId: "t2",
          action: "Run bash",
          options: [{ id: "once", kind: "allow-once" }],
        },
      ]
    )
    expect(nested(state)?.[0]?.content).toMatchObject([
      {
        toolCallId: "t2",
        approval: { id: "child-permission", prompt: "Run bash" },
      },
    ])
    expect(callIds(state)).toEqual(["t1", ENTRY_ID])
  })

  // An older page announces its children on itself, while their transcripts
  // reach the Session's own projection ahead of the page's answer.
  // A child the newer page announced may name a call only the older page
  // holds, so it gets its entry once that page lands.
  it("keeps an older page's children, with the transcripts that reached them first", () => {
    const current = inChild(
      fold([
        userChunk("u2", "Newer question"),
        report({ title: "Check Contoso's tiers" }, undefined, "child-2"),
      ]),
      [agentChunk("c1", "Looked")]
    )
    const older = fold([
      userChunk("u1", "First question"),
      spawnCall,
      report({ title: "Research the tiers" }),
    ])

    const state = prependMessages(current, older)

    expect(entryOf(state)?.goal).toBe("Research the tiers")
    expect(nested(state)).toMatchObject([
      { id: "c1", content: [{ type: "text", text: "Looked" }] },
    ])
    expect(callIds(state, 1)).toEqual(["t1", ENTRY_ID, "aos-subagent-child-2"])
    expect(aosOf(state, "aos-subagent-child-2")?.subagent?.goal).toBe(
      "Check Contoso's tiers"
    )
  })

  // A child may ask before it has written anything, where no turn of its
  // transcript can hold the request, so its card holds it instead.
  it("keeps a child's permission request its transcript cannot host on its card", () => {
    const state = applyChildApprovals(announced, CHILD_ID, [
      {
        id: "child-permission",
        toolCallId: "t2",
        action: "Run bash",
        description: "Delete the build directory?",
        options: [{ id: "once", kind: "allow-once" }],
      },
    ])
    expect(entryOf(state)?.approvals).toEqual([
      {
        id: "child-permission",
        action: "Run bash",
        prompt: "Delete the build directory?",
        options: [{ id: "once", kind: "allow-once" }],
      },
    ])
    expect(nested(state)).toBeUndefined()

    // Once a turn of the child's can hold it, it reads there instead.
    const hosted = inChild(state, [agentChunk("c1", "Asking")])
    expect(entryOf(hosted)?.approvals).toBeUndefined()
    expect(nested(hosted)?.[0]?.content).toMatchObject([
      { type: "text", text: "Asking" },
      { approval: { id: "child-permission" } },
    ])
  })

  it("forgets every child with the transcript a replay resends", () => {
    const cleared = clearTranscript(announced)
    expect(cleared.children).toBeUndefined()
    const respawned = fold([spawnCall], cleared)
    expect(callIds(respawned)).toEqual(["t1"])
    expect(toolPartOf(respawned)?.artifact).toBeUndefined()
  })
})

describe("applyUpdate stop reasons", () => {
  const answering = fold([
    stateUpdate({ state: "running" }),
    agentChunk("a1", "Part"),
  ])

  it.each([
    ["end_turn", { type: "complete", reason: "stop" }],
    ["cancelled", { type: "incomplete", reason: "cancelled" }],
    ["max_tokens", { type: "incomplete", reason: "length" }],
    ["refusal", { type: "incomplete", reason: "content-filter" }],
    ["max_turn_requests", { type: "incomplete", reason: "other" }],
  ] as const)("settles a turn that stopped on %s", (stopReason, status) => {
    const settled = fold(
      [stateUpdate({ state: "idle", stopReason })],
      answering
    )
    expect(settled.execution.status).toBe("idle")
    expect(toThreadMessages(settled)[0]?.status).toEqual(status)
  })
})

describe("applyUpdate compaction", () => {
  const compaction = (
    patch: Omit<Built<CompactionUpdate>, "compactionId">
  ): Entry => [
    { sessionUpdate: "compaction_update", compactionId: "c1", ...patch },
    TURN_META,
  ]
  const compactionParts = (state: ProjectorState) =>
    toThreadMessages(state).flatMap((message) =>
      (Array.isArray(message.content) ? message.content : []).filter(
        (part) => part.type === "data"
      )
    )

  it("places a compaction in order and updates it in place", () => {
    const state = fold([
      stateUpdate({ state: "running" }),
      agentChunk("a1", "Before"),
      compaction({ status: "in_progress" }),
      agentChunk("a1", "After"),
      compaction({
        status: "completed",
        summary: [{ type: "text", text: "Summed up" }],
      }),
    ])
    expect(toThreadMessages(state)[0]?.content).toEqual([
      { type: "text", text: "Before" },
      {
        type: "data",
        name: COMPACTION_DATA_PART_NAME,
        data: { compactionId: "c1", status: "completed", summary: "Summed up" },
      },
      { type: "text", text: "After" },
    ])
  })

  it("leads the run's first turn when it compacts before writing", () => {
    const state = fold([
      stateUpdate({ state: "running" }),
      compaction({ status: "failed", error: "Too big" }),
      agentChunk("a1", "Answer"),
    ])
    expect(toThreadMessages(state)).toMatchObject([
      {
        id: "a1",
        content: [
          {
            type: "data",
            data: { compactionId: "c1", status: "failed", error: "Too big" },
          },
          { type: "text", text: "Answer" },
        ],
      },
    ])
  })

  it("drops the divider of a compaction the runtime cancelled", () => {
    const state = fold([
      stateUpdate({ state: "running" }),
      compaction({ status: "in_progress" }),
      agentChunk("a1", "Answer"),
      compaction({ status: "cancelled" }),
      stateUpdate({ state: "idle", stopReason: "end_turn" }),
    ])
    expect(compactionParts(state)).toEqual([])
    expect(toThreadMessages(state)).toMatchObject([
      { id: "a1", content: [{ type: "text", text: "Answer" }] },
    ])
  })

  it("ignores a status the divider does not draw", () => {
    const state = fold([
      agentChunk("a1", "Hi"),
      compaction({ status: "cancelled" }),
    ])
    expect(compactionParts(state)).toEqual([])
  })

  /** A stored turn as a replay sends it: no run state, history's own turn. */
  const STORED = { sequence: 0, turnId: "history" }
  const stored = (
    sessionUpdate: "user_message" | "agent_message",
    messageId: string,
    text: string
  ): Entry => [
    { sessionUpdate, messageId, content: [{ type: "text", text }] },
    STORED,
  ]
  /** A stored compaction: OpenCode keeps its summary, Hermes none. */
  const storedCompaction = (compactionId: string, summary?: string): Entry => [
    {
      sessionUpdate: "compaction_update",
      compactionId,
      status: "completed",
      ...(summary === undefined
        ? {}
        : { summary: [{ type: "text", text: summary }] }),
    },
    STORED,
  ]
  const divider = (compactionId: string, summary?: string) => ({
    type: "data",
    name: COMPACTION_DATA_PART_NAME,
    data: {
      compactionId,
      status: "completed",
      ...(summary === undefined ? {} : { summary }),
    },
  })

  // A replay sets no run state, so the reply it leads is the next turn, as
  // the live run that compacted before writing showed it.
  it("leads the reply to the prompt each replayed compaction follows", () => {
    const state = fold([
      stored("user_message", "u1", "Start"),
      stored("agent_message", "a1", "Started"),
      stored("user_message", "u2", "Go on"),
      storedCompaction("c1", "Earlier turns set the plan."),
      stored("agent_message", "a2", "Going on"),
      stored("user_message", "u3", "Finish"),
      storedCompaction("c2"),
      stored("agent_message", "a3", "Finished"),
    ])
    expect(toThreadMessages(state)).toMatchObject([
      { id: "u1" },
      { id: "a1", content: [{ type: "text", text: "Started" }] },
      { id: "u2" },
      {
        id: "a2",
        content: [
          divider("c1", "Earlier turns set the plan."),
          { type: "text", text: "Going on" },
        ],
      },
      { id: "u3" },
      {
        id: "a3",
        content: [divider("c2"), { type: "text", text: "Finished" }],
      },
    ])
  })

  it("keeps the compaction an older page starts with beside the newest page's", () => {
    const current = fold([
      stored("user_message", "u2", "Go on"),
      storedCompaction("c2"),
      stored("agent_message", "a2", "Going on"),
    ])
    const older = fold([
      storedCompaction("c1", "Earlier turns set the plan."),
      stored("agent_message", "a1", "Started"),
    ])

    expect(toThreadMessages(prependMessages(current, older))).toMatchObject([
      {
        id: "a1",
        content: [
          divider("c1", "Earlier turns set the plan."),
          { type: "text", text: "Started" },
        ],
      },
      { id: "u2" },
      {
        id: "a2",
        content: [divider("c2"), { type: "text", text: "Going on" }],
      },
    ])
  })
})

describe("applyApprovals", () => {
  const approval = (patch: Partial<AcpApproval> = {}): AcpApproval => ({
    id: "interrupt-1",
    action: "Run the deploy script",
    options: [
      { id: "once", kind: "allow-once" },
      { id: "deny", kind: "reject-once" },
    ],
    ...patch,
  })

  const toolParts = (state: ProjectorState) =>
    toThreadMessages(state).flatMap((message) =>
      typeof message.content === "string"
        ? []
        : message.content.filter((part) => part.type === "tool-call")
    ) as ToolCallMessagePart[]

  const waiting = fold([
    stateUpdate({ state: "running" }),
    agentChunk("a1", "Deploying"),
    toolCall({ title: "bash", status: "in_progress" }, TOOL_META),
    stateUpdate({ state: "requires_action" }),
  ])

  it("puts an approval on the tool call it guards", () => {
    const state = applyApprovals(waiting, [
      approval({
        toolCallId: "t1",
        action: "rm -rf /tmp/build",
        description: "Hermes flagged a recursive delete",
      }),
    ])

    expect(toolParts(state)).toEqual([
      expect.objectContaining({
        toolCallId: "t1",
        toolName: "bash",
        approval: {
          id: "interrupt-1",
          prompt: "Hermes flagged a recursive delete",
          options: [
            { id: "once", kind: "allow-once" },
            { id: "deny", kind: "reject-once" },
          ],
        },
        providerMetadata: permissionProviderMetadata("rm -rf /tmp/build"),
      }),
    ])
  })

  it("asks with the operation alone when nothing explains it", () => {
    const state = applyApprovals(waiting, [approval()])
    const standalone = toolParts(state)[1]

    expect(standalone?.approval?.prompt).toBe("Run the deploy script")
    expect(standalone?.providerMetadata).toEqual(
      permissionProviderMetadata("Run the deploy script")
    )
  })

  it("carries the recorded answer or resolution on the approval", () => {
    const answered = applyApprovals(waiting, [
      approval({ toolCallId: "t1", optionId: "once", approved: true }),
    ])
    expect(toolParts(answered)[0]?.approval).toMatchObject({
      optionId: "once",
      approved: true,
    })

    const expired = applyApprovals(waiting, [
      approval({ toolCallId: "t1", resolution: "expired" }),
    ])
    expect(toolParts(expired)[0]?.approval?.resolution).toBe("expired")
  })

  it("adds a standalone permission to the turn when no call matches", () => {
    const state = applyApprovals(waiting, [approval()])
    const [message] = toThreadMessages(state)

    expect(message?.id).toBe("a1")
    expect(toolParts(state)).toEqual([
      expect.objectContaining({ toolCallId: "t1" }),
      expect.objectContaining({
        toolName: "request_permission",
        args: { action: "Run the deploy script" },
        approval: expect.objectContaining({ id: "interrupt-1" }),
      }),
    ])
    expect(toolParts(state)[0]?.approval).toBeUndefined()
  })

  it.each([
    ["leaves once answered", { optionId: "once", approved: true }, false],
    ["stays once expired", { resolution: "expired" as const }, true],
  ])("a standalone permission %s", (_case, settled, shown) => {
    const asked = applyApprovals(waiting, [approval()])
    expect(JSON.stringify(toThreadMessages(asked))).toContain(
      "request_permission"
    )

    const state = applyApprovals(asked, [approval(settled)])
    expect(
      JSON.stringify(toThreadMessages(state)).includes("request_permission")
    ).toBe(shown)
  })

  it("keeps a standalone permission on the turn it was first seen on", () => {
    const state = applyApprovals(waiting, [approval()])
    const later = fold(
      [
        stateUpdate({ state: "idle", stopReason: "end_turn" }),
        userChunk("u2", "Next"),
        stateUpdate({ state: "running" }),
        agentChunk("a2", "Another turn"),
      ],
      state
    )

    const [first, , second] = toThreadMessages(later)
    expect(first?.id).toBe("a1")
    expect(JSON.stringify(first?.content)).toContain("request_permission")
    expect(second?.id).toBe("a2")
    expect(JSON.stringify(second?.content)).not.toContain("request_permission")
  })

  it("moves a standalone permission onto its call once the call arrives", () => {
    const early = applyApprovals(
      fold([stateUpdate({ state: "running" }), agentChunk("a1", "Deploying")]),
      [approval({ toolCallId: "t1" })]
    )
    expect(toolParts(early)).toEqual([
      expect.objectContaining({ toolName: "request_permission" }),
    ])

    const linked = fold(
      [toolCall({ title: "bash", status: "pending" }, TOOL_META)],
      early
    )
    expect(toolParts(linked)).toEqual([
      expect.objectContaining({
        toolCallId: "t1",
        approval: expect.objectContaining({ id: "interrupt-1" }),
      }),
    ])
  })

  it.each(["completed", "failed"])(
    "drops a linked approval once its call has %s",
    (status) => {
      const state = fold(
        [toolCall({ status }, TOOL_META)],
        applyApprovals(waiting, [
          approval({ toolCallId: "t1", optionId: "once", approved: true }),
        ])
      )

      expect(toolParts(state)).toEqual([
        expect.objectContaining({ toolCallId: "t1" }),
      ])
      expect(toolParts(state)[0]?.approval).toBeUndefined()
    }
  )

  it.each([
    ["answered", { optionId: "once", approved: true }],
    ["cancelled", { resolution: "cancelled" as const }],
    ["expired", { resolution: "expired" as const }],
  ])(
    "leaves out a standalone permission %s before a remount replays",
    (_case, settled) => {
      // A remounted thread binds the Session's approvals before any turn is back.
      const remounted = applyApprovals(initialProjectorState, [
        approval(settled),
      ])
      const replayed = fold(
        [
          userChunk("u1", "Deploy"),
          agentChunk("a1", "Deploying"),
          userChunk("u2", "Again"),
          agentChunk("a2", "Deployed"),
        ],
        remounted
      )

      expect(JSON.stringify(toThreadMessages(replayed))).not.toContain(
        "request_permission"
      )
    }
  )

  it("still shows a pending standalone permission on the newest turn after a remount", () => {
    const replayed = fold(
      [
        userChunk("u1", "Deploy"),
        agentChunk("a1", "Deploying"),
        userChunk("u2", "Again"),
        agentChunk("a2", "Deployed"),
      ],
      applyApprovals(initialProjectorState, [approval()])
    )

    const messages = toThreadMessages(replayed)
    expect(JSON.stringify(messages.at(-1)?.content)).toContain(
      "request_permission"
    )
  })

  it("keeps its approvals across a replay that clears the transcript", () => {
    const cleared = clearTranscript(
      applyApprovals(waiting, [approval({ toolCallId: "t1" })])
    )
    const replayed = fold(
      [
        agentChunk("a1", "Deploying"),
        toolCall({ title: "bash", status: "in_progress" }, TOOL_META),
      ],
      cleared
    )

    expect(toolParts(replayed)[0]?.approval?.id).toBe("interrupt-1")
  })

  it("keeps turns without an approval, and unchanged ones, reference-equal", () => {
    const withTurns = fold([userChunk("u0", "Hi")], waiting)
    const list = [approval({ toolCallId: "t1" })]
    const first = applyApprovals(withTurns, list)
    const again = applyApprovals(fold([], first), [...list])

    expect(toThreadMessages(first)[1]).toBe(toThreadMessages(withTurns)[1])
    expect(toThreadMessages(again)[0]).toBe(toThreadMessages(first)[0])
    expect(toThreadMessages(first)[0]).not.toBe(toThreadMessages(withTurns)[0])
    expect(applyApprovals(first, list)).toBe(first)
  })
})

describe("applyUpdate notice", () => {
  const notice = (
    patch: Record<string, unknown> = {},
    aosKind?: string
  ): Entry => [
    { sessionUpdate: "notice", severity: "info", title: "Heartbeat", ...patch },
    aosKind !== undefined ? { kind: aosKind } : undefined,
  ]

  const noticeParts = (state: ProjectorState) =>
    toThreadMessages(state).flatMap((message) =>
      (Array.isArray(message.content) ? message.content : []).filter(
        (part) => part.type === "data" && part.name === NOTICE_DATA_PART_NAME
      )
    )

  it("attaches an idle notice to the latest assistant turn", () => {
    const state = fold([
      stateUpdate({ state: "running" }),
      agentChunk("a1", "Reply"),
      stateUpdate({ state: "idle", stopReason: "end_turn" }),
      notice({ title: "Heartbeat" }, "heartbeat"),
    ])
    expect(toThreadMessages(state)).toHaveLength(1)
    const parts = Array.isArray(toThreadMessages(state)[0]?.content)
      ? toThreadMessages(state)[0]!.content
      : []
    expect(parts).toEqual([
      { type: "text", text: "Reply" },
      {
        type: "data",
        name: NOTICE_DATA_PART_NAME,
        data: { severity: "info", title: "Heartbeat", kind: "heartbeat" },
      },
    ])
  })

  it("places a running notice inside the active turn", () => {
    // A data part breaks text merging, so text before and after appear as
    // two separate text items with the notice between them.
    const state = fold([
      stateUpdate({ state: "running" }),
      agentChunk("a1", "Working"),
      notice({ title: "Loop wakeup" }, "loop"),
      agentChunk("a1", " done"),
      stateUpdate({ state: "idle", stopReason: "end_turn" }),
    ])
    const parts = Array.isArray(toThreadMessages(state)[0]?.content)
      ? toThreadMessages(state)[0]!.content
      : []
    expect(parts).toEqual([
      { type: "text", text: "Working" },
      {
        type: "data",
        name: NOTICE_DATA_PART_NAME,
        data: { severity: "info", title: "Loop wakeup", kind: "loop" },
      },
      { type: "text", text: " done" },
    ])
  })

  it("keeps a notice sent before the first chunk in the run's own turn", () => {
    const state = fold([
      stateUpdate({ state: "running" }),
      notice({ title: "Process started" }, "process"),
      agentChunk("a1", "Reply"),
      stateUpdate({ state: "idle", stopReason: "end_turn" }),
    ])
    expect(toThreadMessages(state)).toMatchObject([
      {
        id: "a1",
        content: [
          {
            type: "data",
            name: NOTICE_DATA_PART_NAME,
            data: {
              severity: "info",
              title: "Process started",
              kind: "process",
            },
          },
          { type: "text", text: "Reply" },
        ],
      },
    ])
  })

  it("drops a consecutive duplicate notice", () => {
    const state = fold([
      stateUpdate({ state: "running" }),
      agentChunk("a1", "Working"),
      notice({ title: "Heartbeat" }, "heartbeat"),
      notice({ title: "Heartbeat" }, "heartbeat"),
      stateUpdate({ state: "idle", stopReason: "end_turn" }),
    ])
    expect(noticeParts(state)).toHaveLength(1)
  })

  it("maps an unknown severity to info", () => {
    const state = fold([
      stateUpdate({ state: "running" }),
      agentChunk("a1", "Working"),
      notice({ severity: "critical", title: "Odd thing" }),
      stateUpdate({ state: "idle", stopReason: "end_turn" }),
    ])
    expect(noticeParts(state)[0]).toMatchObject({
      data: { severity: "info", title: "Odd thing" },
    })
  })
})
