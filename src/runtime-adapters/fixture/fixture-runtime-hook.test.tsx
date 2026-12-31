// @vitest-environment jsdom

import {
  AssistantRuntimeProvider,
  type AssistantRuntime,
} from "@assistant-ui/react"
import { act, render, renderHook, waitFor } from "@testing-library/react"
import { useLayoutEffect } from "react"
import { describe, expect, it, vi } from "vitest"

import { useFixtureRuntimeBundle } from "./fixture-runtime"
import { ActivityStore } from "../../lib/notifications/store"
import { FIXTURE_NOW } from "./fixture-workspace"

describe("useFixtureRuntimeBundle", () => {
  it("supports native image and text attachments", async () => {
    let runtime: AssistantRuntime | undefined
    const Harness = () => {
      const bundle = useFixtureRuntimeBundle({
        sessionId: "thread-aster-launch",
        streamDelayMs: 0,
      })
      useLayoutEffect(() => {
        runtime = bundle.assistantRuntime
      })
      return (
        <AssistantRuntimeProvider runtime={bundle.assistantRuntime}>
          {null}
        </AssistantRuntimeProvider>
      )
    }

    render(<Harness />)
    await waitFor(() =>
      expect(runtime?.threads.mainItem.getState().remoteId).toBe(
        "thread-aster-launch"
      )
    )
    expect(runtime?.thread.getState().capabilities.attachments).toBe(true)

    const textFile = new File(["Fixture evidence"], "evidence.txt", {
      type: "text/plain",
    })
    await act(() => runtime!.thread.composer.addAttachment(textFile))
    expect(runtime!.thread.composer.getState().attachments).toEqual([
      expect.objectContaining({
        name: "evidence.txt",
        type: "document",
        status: { type: "requires-action", reason: "composer-send" },
      }),
    ])

    const imageFile = new File(
      [new Uint8Array([137, 80, 78, 71])],
      "fixture.png",
      { type: "image/png" }
    )
    await act(() => runtime!.thread.composer.addAttachment(imageFile))
    act(() => {
      runtime!.thread.composer.setText("Review fixture attachments")
      runtime!.thread.composer.send()
    })

    await waitFor(() => {
      const submittedMessage = runtime!.thread
        .getState()
        .messages.findLast(
          (message) =>
            message.role === "user" &&
            message.content.some(
              (part) =>
                part.type === "text" &&
                part.text === "Review fixture attachments"
            )
        )
      expect(submittedMessage?.attachments).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: "fixture.png",
            type: "image",
            contentType: "image/png",
            status: { type: "complete" },
            content: [
              {
                type: "image",
                image: "data:image/png;base64,iVBORw==",
              },
            ],
          }),
        ])
      )
    })
  })

  it("keeps follow-ups parked when Escape cancels the active fixture run", async () => {
    let runtime: AssistantRuntime | undefined
    const Harness = () => {
      const bundle = useFixtureRuntimeBundle({
        sessionId: "thread-aster-launch",
        onThreadIdChange: undefined,
        streamDelayMs: 1_000,
      })
      useLayoutEffect(() => {
        runtime = bundle.assistantRuntime
      })
      return (
        <AssistantRuntimeProvider runtime={bundle.assistantRuntime}>
          {null}
        </AssistantRuntimeProvider>
      )
    }

    render(<Harness />)
    await waitFor(() =>
      expect(runtime?.threads.mainItem.getState().remoteId).toBe(
        "thread-aster-launch"
      )
    )
    act(() => {
      runtime?.thread.append({
        role: "user",
        content: [{ type: "text", text: "Start a long fixture run" }],
      })
    })
    await waitFor(() => expect(runtime?.thread.getState().isRunning).toBe(true))
    act(() => {
      runtime?.thread.append({
        role: "user",
        content: [{ type: "text", text: "Keep this follow-up parked" }],
      })
    })
    await waitFor(() =>
      expect(runtime?.thread.composer.getState().queue).toHaveLength(1)
    )

    act(() => runtime?.thread.cancelRun())
    await waitFor(() =>
      expect(runtime?.thread.getState().isRunning).toBe(false)
    )
    expect(runtime?.thread.composer.getState().queue).toHaveLength(1)
  })

  it("controls the canonical Assistant UI thread from a provider Session id", async () => {
    const onThreadIdChange = vi.fn()
    let runtime: AssistantRuntime | undefined
    const Harness = ({ sessionId }: { sessionId: string }) => {
      const bundle = useFixtureRuntimeBundle({
        sessionId,
        onThreadIdChange,
        streamDelayMs: 0,
      })
      useLayoutEffect(() => {
        runtime = bundle.assistantRuntime
      })
      return (
        <AssistantRuntimeProvider runtime={bundle.assistantRuntime}>
          {null}
        </AssistantRuntimeProvider>
      )
    }
    const { rerender } = render(<Harness sessionId="thread-aster-market" />)

    await waitFor(() => {
      expect(runtime?.threads.mainItem.getState().remoteId).toBe(
        "thread-aster-market"
      )
    })

    rerender(<Harness sessionId="thread-mica-quarterly" />)
    await waitFor(() => {
      expect(runtime?.threads.mainItem.getState().remoteId).toBe(
        "thread-mica-quarterly"
      )
    })
    expect(onThreadIdChange).not.toHaveBeenCalled()
  })

  it("runs a started turn in the named Session while another stays shown", async () => {
    let bundle: ReturnType<typeof useFixtureRuntimeBundle> | undefined
    const Harness = () => {
      const current = useFixtureRuntimeBundle({
        sessionId: "thread-aster-market",
        streamDelayMs: 0,
      })
      useLayoutEffect(() => {
        bundle = current
      })
      return (
        <AssistantRuntimeProvider runtime={current.assistantRuntime}>
          {null}
        </AssistantRuntimeProvider>
      )
    }
    render(<Harness />)
    const runtime = () => bundle!.assistantRuntime
    await waitFor(() =>
      expect(runtime().threads.mainItem.getState().remoteId).toBe(
        "thread-aster-market"
      )
    )
    const shown = runtime().thread.getState().messages.length
    const status = async () =>
      (await bundle!.workspace.getSessionMetadata(["thread-nori-copy"]))[0]
        ?.status

    await act(() => bundle!.startTurn("thread-nori-copy", "Tighten the copy"))
    await expect(bundle!.startTurn("thread-missing", "Hello")).rejects.toThrow()
    expect(runtime().thread.getState().messages).toHaveLength(shown)
    await waitFor(async () => expect(await status()).toBe("idle"))

    await act(() => runtime().threads.switchToThread("thread-nori-copy"))
    await waitFor(() =>
      expect(
        runtime()
          .thread.getState()
          .messages.slice(-2)
          .map(({ role, content }) => [role, content.length > 0])
      ).toEqual([
        ["user", true],
        ["assistant", true],
      ])
    )
    expect(runtime().thread.getState().messages.at(-2)?.content).toEqual([
      { type: "text", text: "Tighten the copy" },
    ])
  })

  it("gives a new chat's first message a Session of the Agent it is with", async () => {
    let bundle: ReturnType<typeof useFixtureRuntimeBundle> | undefined
    const Harness = () => {
      const current = useFixtureRuntimeBundle({
        sessionId: "thread-aster-market",
        streamDelayMs: 0,
      })
      useLayoutEffect(() => {
        bundle = current
      })
      return (
        <AssistantRuntimeProvider runtime={current.assistantRuntime}>
          {null}
        </AssistantRuntimeProvider>
      )
    }
    render(<Harness />)
    const runtime = () => bundle!.assistantRuntime
    const main = () => runtime().threads.mainItem.getState().remoteId
    await waitFor(() => expect(main()).toBe("thread-aster-market"))

    await act(async () => {
      await bundle!.createSessionDraft("agent-nori")
      await runtime().threads.switchToNewThread()
    })
    act(() => runtime().thread.append("Hello there"))

    await waitFor(() =>
      expect(
        runtime()
          .thread.getState()
          .messages.map(({ role }) => role)
      ).toEqual(["user", "assistant"])
    )
    const [session] = await bundle!.workspace.getSessionMetadata([main()!])
    expect(session?.agentId).toBe("agent-nori")
  })

  it("keeps one workspace instance across renders", () => {
    const { result, rerender } = renderHook(
      ({ sessionId }) =>
        useFixtureRuntimeBundle({ sessionId, streamDelayMs: 0 }),
      { initialProps: { sessionId: "thread-aster-market" } }
    )
    const workspace = result.current.workspace
    rerender({ sessionId: "thread-aster-launch" })
    expect(result.current.workspace).toBe(workspace)
  })

  it("resolves a question through the public runtime tool-result path", async () => {
    let bundle: ReturnType<typeof useFixtureRuntimeBundle> | undefined
    const Harness = () => {
      const current = useFixtureRuntimeBundle({
        sessionId: "thread-lumen-roadmap",
        streamDelayMs: 0,
      })
      useLayoutEffect(() => {
        bundle = current
      })
      return (
        <AssistantRuntimeProvider runtime={current.assistantRuntime}>
          {null}
        </AssistantRuntimeProvider>
      )
    }
    render(<Harness />)
    await waitFor(() =>
      expect(
        bundle?.assistantRuntime.threads.mainItem.getState().remoteId
      ).toBe("thread-lumen-roadmap")
    )
    const store = new ActivityStore({
      now: () => FIXTURE_NOW.getTime(),
      getThreadOwner: (sessionId) =>
        sessionId === "thread-lumen-roadmap" ? "agent-lumen" : undefined,
      getSessions: () => bundle!.workspace.listAllSessionMetadata(),
    })
    bundle!.workspace.subscribeActivity?.((event) => store.ingest(event))

    act(() => {
      bundle!.assistantRuntime.thread.append({
        role: "user",
        content: [{ type: "text", text: "Ask a question" }],
      })
    })
    await waitFor(() =>
      expect(
        bundle!.assistantRuntime.thread.getState().messages.at(-1)?.status?.type
      ).toBe("requires-action")
    )
    const message = bundle!.assistantRuntime.thread.getState().messages.at(-1)
    const part = message?.content.find((item) => item.type === "tool-call")
    if (!message || !part || part.type !== "tool-call") {
      throw new Error("Expected fixture question tool call")
    }
    act(() => {
      bundle!.assistantRuntime.thread
        .getMessageById(message.id)
        .getMessagePartByToolCallId(part.toolCallId)
        .addToolResult({ answer: "Private answer" })
    })

    await waitFor(() =>
      expect(
        store.records().find((record) => record.type === "attention-requested")
          ?.resolved
      ).toBe(true)
    )
    expect(JSON.stringify(store.records())).not.toContain("Private answer")
    expect(
      bundle!.assistantRuntime.thread
        .getState()
        .messages.at(-1)
        ?.content.some(
          (item) =>
            item.type === "text" && item.text.includes("question response")
        )
    ).toBe(true)
  })
})
