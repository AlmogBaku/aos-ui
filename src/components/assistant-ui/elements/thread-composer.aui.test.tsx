import {
  type AttachmentAdapter,
  type AssistantRuntime,
  type ChatModelAdapter,
  type ThreadMessageLike,
} from "@assistant-ui/react"
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it, vi } from "vitest"
import { type ThreadComponents, type ThreadLabels } from "./thread.aui"
import { PendingInteractionProvider } from "@/components/runtime-interactions/pending-interaction-context"
import type {
  RuntimeInteractionAdapter,
  RuntimeQuestionRequest,
} from "@/runtime-adapters/contracts"
import type {
  ComposerFeatureViewModel,
  ComposerSetting,
  LocalCommandResult,
} from "@/components/assistant-ui/composer-features"
import { createSurfaceRequests } from "@/components/assistant-ui/surface-requests"
import {
  setTouchPrimary,
  resetThreadTestEnvironment,
  parkedRun,
  startParkedRun,
  OverlayComposer,
  draft,
  messageText,
  LocalThread,
  MultiSessionThread,
} from "./thread.aui.test-helpers"

afterEach(resetThreadTestEnvironment)

type User = ReturnType<typeof userEvent.setup>

/** Sends each text from the composer with Ctrl+Enter, without typing it. */
async function sendEach(user: User, input: HTMLElement, ...texts: string[]) {
  for (const text of texts) {
    draft(input, text)
    await user.keyboard("{Control>}{Enter}{/Control}")
  }
}

/**
 * Mounts a queue-enabled thread that offers `steer`, and sends a first
 * message whose run never ends, so every later send queues behind it.
 */
async function startBusyQueue(
  user: User,
  steer: NonNullable<ComposerFeatureViewModel["steer"]>,
  features: ComposerFeatureViewModel = {}
) {
  let runtime: AssistantRuntime | undefined
  const run = vi.fn(async () => {
    await new Promise(() => undefined)
    return { content: [] }
  })
  render(
    <LocalThread
      model={{ run }}
      enableMessageQueue
      initialMessages={[]}
      composerFeatures={{ ...features, steer }}
      exposeRuntime={(value) => {
        runtime = value
      }}
    />
  )
  const input = await screen.findByRole("textbox", { name: "Message input" })
  await sendEach(user, input, "running")
  await waitFor(() => expect(run).toHaveBeenCalledOnce())
  return { input, run, runtime: runtime! }
}

describe("Thread accessibility", () => {
  it.each([
    {
      device: "desktop",
      touch: false,
      newline: "{Shift>}{Enter}{/Shift}",
      submit: "{Enter}",
    },
    {
      device: "touch-primary",
      touch: true,
      newline: "{Enter}",
      submit: "{Control>}{Enter}{/Control}",
    },
  ])(
    "keeps a $device draft multiline until its submit shortcut",
    async ({ touch, newline, submit }) => {
      setTouchPrimary(touch)
      const user = userEvent.setup()
      const run = vi.fn(async () => ({
        content: [{ type: "text" as const, text: "Done" }],
      }))
      render(<LocalThread model={{ run }} initialMessages={[]} />)

      const input = await screen.findByRole("textbox", {
        name: "Message input",
      })
      expect(input).toHaveAttribute("enterkeyhint", "enter")

      await user.type(input, "First line")
      await user.keyboard(newline)
      await user.type(input, "Second line")

      expect(input).toHaveValue("First line\nSecond line")
      expect(run).not.toHaveBeenCalled()

      await user.keyboard(submit)
      await waitFor(() => expect(run).toHaveBeenCalledOnce())
      expect(input).toHaveValue("")
    }
  )

  it("renders both roles' prose through one Markdown mechanism", async () => {
    render(
      <LocalThread
        initialMessages={[
          {
            id: "asked",
            role: "user",
            content: [{ type: "text", text: "Read **README.md** first." }],
          },
          {
            id: "answered",
            role: "assistant",
            content: [{ type: "text", text: "Reading **README.md** now." }],
          },
        ]}
      />
    )

    const emphasized = await screen.findAllByText("README.md", {
      selector: "strong",
    })
    expect(emphasized).toHaveLength(2)
    for (const element of emphasized) expect(element).toBeVisible()
  })

  it("copies assistant text when the Clipboard API is unavailable", async () => {
    const clipboardDescriptor = Object.getOwnPropertyDescriptor(
      navigator,
      "clipboard"
    )
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: undefined,
    })
    const execCommandDescriptor = Object.getOwnPropertyDescriptor(
      document,
      "execCommand"
    )
    let copiedText = ""
    Object.defineProperty(document, "execCommand", {
      configurable: true,
      value: vi.fn((command: string) => {
        if (command !== "copy") return false
        const selected = document.activeElement
        copiedText =
          selected instanceof HTMLTextAreaElement ? selected.value : ""
        return true
      }),
    })

    try {
      render(<LocalThread />)

      const copy = await screen.findByRole("button", { name: "Copy" })
      fireEvent.click(copy)

      await waitFor(() => expect(copiedText).toBe("The reference is ready."))
    } finally {
      if (execCommandDescriptor) {
        Object.defineProperty(document, "execCommand", execCommandDescriptor)
      } else {
        Reflect.deleteProperty(document, "execCommand")
      }
      if (clipboardDescriptor) {
        Object.defineProperty(navigator, "clipboard", clipboardDescriptor)
      } else {
        Reflect.deleteProperty(navigator, "clipboard")
      }
    }
  })

  it("does not render a completed assistant turn with no content", () => {
    render(
      <LocalThread
        initialMessages={[
          {
            id: "message-user",
            role: "user",
            content: [{ type: "text", text: "Continue?" }],
          },
          {
            id: "discard-resume",
            role: "assistant",
            content: [],
          },
        ]}
      />
    )

    expect(screen.getByText("Continue?")).toBeVisible()
    expect(screen.queryByRole("button", { name: "Copy" })).toBeNull()
  })

  it("allows a provider interaction to replace the normal composer", async () => {
    render(
      <LocalThread
        composer={() => (
          <section aria-label="Provider question">Question</section>
        )}
      />
    )

    expect(
      await screen.findByRole("region", { name: "Provider question" })
    ).toBeVisible()
    expect(screen.queryByRole("textbox", { name: "Message input" })).toBeNull()
  })

  it("gives a populated conversation a localized level-one heading", async () => {
    render(<LocalThread labels={{ conversationHeading: "שיחת הסוכן" }} />)

    await screen.findByText("The reference is ready.")
    expect(
      screen.getByRole("heading", { level: 1, name: "שיחת הסוכן" })
    ).toBeInTheDocument()
  })

  it("announces the localized working state while a response streams", async () => {
    const user = userEvent.setup()
    let finish: (() => void) | undefined
    const model: ChatModelAdapter = {
      async *run() {
        yield { content: [{ type: "text", text: "Working" }] }
        await new Promise<void>((resolve) => {
          finish = resolve
        })
      },
    }

    render(
      <LocalThread labels={{ assistantWorking: "הסוכן עובד" }} model={model} />
    )
    draft(
      await screen.findByRole("textbox", { name: "Message input" }),
      "Continue"
    )
    await user.click(screen.getByRole("button", { name: "Send message" }))

    const status = screen.getByRole("status")
    await waitFor(() => expect(status).toHaveTextContent("הסוכן עובד"))
    expect(status).toHaveAttribute("aria-live", "polite")

    await act(async () => finish?.())
    await waitFor(() => expect(status).toBeEmptyDOMElement())
  })

  it("regenerates an assistant response and keeps both branches navigable", async () => {
    const user = userEvent.setup()
    const run = vi.fn(async () => ({
      content: [{ type: "text" as const, text: "The refreshed answer." }],
    }))

    render(<LocalThread model={{ run }} />)

    await user.click(await screen.findByRole("button", { name: "Refresh" }))

    expect(await screen.findByText("The refreshed answer.")).toBeInTheDocument()
    expect(run).toHaveBeenCalledTimes(1)
    expect(screen.getByText("2 / 2")).toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: "Previous" }))
    expect(screen.getByText("The reference is ready.")).toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: "Next" }))
    expect(screen.getByText("The refreshed answer.")).toBeInTheDocument()
  })

  it("disables run-changing actions and queues follow-ups while an interaction is pending", async () => {
    const user = userEvent.setup()
    const steer = vi.fn(async () => ({ status: "steered" as const }))
    const pending: RuntimeQuestionRequest = {
      kind: "question",
      requestId: "question-1",
      // The gate reads the mounted thread's own id, so the fake answers for it.
      sessionId: "pending",
      questions: [
        {
          header: "Choice",
          prompt: "Choose one",
          options: [{ label: "Proceed" }],
        },
      ],
    }
    const interactions: RuntimeInteractionAdapter = {
      respond: vi.fn(async () => undefined),
      reject: vi.fn(async () => undefined),
      getPending: () => pending,
      subscribe: () => () => undefined,
    }
    const model: ChatModelAdapter = {
      run: async () => {
        await new Promise(() => undefined)
        return { content: [] }
      },
    }

    render(
      <PendingInteractionProvider interactions={interactions}>
        <LocalThread
          model={model}
          enableMessageQueue
          composerFeatures={{ steer }}
        />
      </PendingInteractionProvider>
    )

    expect(
      await screen.findByRole("button", {
        name: "Respond to the pending request before changing this conversation",
      })
    ).toBeDisabled()

    const input = screen.getByRole("textbox", { name: "Message input" })
    draft(input, "Start")
    await user.click(screen.getByRole("button", { name: "Send message" }))
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Stop generating" })
      ).toBeVisible()
    )

    await sendEach(user, input, "Follow up")
    expect(
      await screen.findByRole("region", { name: "Queued messages" })
    ).toBeVisible()
    expect(steer).not.toHaveBeenCalled()
    expect(
      screen.queryByRole("button", { name: "Steer queued message" })
    ).not.toBeInTheDocument()
  })

  it("offers Queue only for a focused text draft while a response runs", async () => {
    const user = userEvent.setup()
    const run = vi.fn(async () => {
      await new Promise(() => undefined)
      return { content: [] }
    })

    render(
      <LocalThread model={{ run }} enableMessageQueue initialMessages={[]} />
    )
    const input = await screen.findByRole("textbox", { name: "Message input" })
    draft(input, "first")
    await user.click(screen.getByRole("button", { name: "Send message" }))
    await waitFor(() => expect(run).toHaveBeenCalledOnce())

    expect(
      screen.getByRole("button", { name: "Stop generating" })
    ).toBeVisible()

    draft(input, "queue this")
    const queue = screen.getByRole("button", { name: "Queue message" })
    expect(queue).toBeVisible()
    expect(screen.queryByRole("button", { name: "Stop generating" })).toBeNull()

    fireEvent.blur(input)
    expect(
      screen.getByRole("button", { name: "Stop generating" })
    ).toBeVisible()

    fireEvent.focus(input)
    await user.click(screen.getByRole("button", { name: "Queue message" }))

    expect(
      await screen.findByRole("region", { name: "Queued messages" })
    ).toBeVisible()
    expect(screen.getByText("queue this")).toBeVisible()
    expect(run).toHaveBeenCalledOnce()
  })

  it.each<
    [
      string,
      (
        user: ReturnType<typeof userEvent.setup>,
        input: HTMLElement
      ) => Promise<void>,
    ]
  >([
    [
      "the Stop button",
      (user) =>
        user.click(screen.getByRole("button", { name: "Stop generating" })),
    ],
    [
      "Escape aimed at the transcript",
      async () => {
        fireEvent.keyDown(screen.getByText("Waiting on native run"), {
          key: "Escape",
          bubbles: true,
        })
      },
    ],
    [
      "Escape aimed at the composer",
      async (user, input) => {
        input.focus()
        await user.keyboard("{Escape}")
      },
    ],
  ])(
    "cancels a running response exactly once through %s, keeping its partial content",
    async (_trigger, cancel) => {
      const user = userEvent.setup()
      const stop = vi.fn()
      const view = render(
        <LocalThread model={parkedRun(stop)} initialMessages={[]} />
      )
      const input = await startParkedRun(user)
      expect(stop).not.toHaveBeenCalled()

      await cancel(user, input)

      expect(stop).toHaveBeenCalledTimes(1)
      expect(
        await screen.findByRole("button", { name: "Send message" })
      ).toBeInTheDocument()
      expect(screen.getByText("Waiting on native run")).toBeInTheDocument()
      view.unmount()
      expect(stop).toHaveBeenCalledTimes(1)
    }
  )

  it.each<{
    overlay: string
    composerFeatures?: ComposerFeatureViewModel
    composer?: ThreadComponents["Composer"]
    pressEscape: (
      user: ReturnType<typeof userEvent.setup>,
      input: HTMLElement
    ) => Promise<void>
  }>([
    {
      overlay: "conversation search",
      pressEscape: async () => {
        window.dispatchEvent(new Event("aos:conversation-search"))
        const search = await screen.findByRole("searchbox", {
          name: "Search in conversation",
        })
        fireEvent.keyDown(search, { key: "Escape", bubbles: true })
        expect(search).not.toBeInTheDocument()
      },
    },
    {
      overlay: "the model selector",
      composerFeatures: {
        model: {
          options: [
            { id: "opaque-balanced", label: "Balanced" },
            { id: "opaque-fast", label: "Fast" },
          ],
          selectedId: "opaque-balanced",
          update: async () => undefined,
        },
      },
      pressEscape: async (user) => {
        await user.click(screen.getByRole("combobox", { name: "Choose model" }))
        const roster = await screen.findByRole("listbox")
        await user.keyboard("{Escape}")
        await waitFor(() => expect(roster).not.toBeInTheDocument())
      },
    },
    {
      overlay: "the slash command popover",
      composerFeatures: {
        slashCommands: [{ name: "review", description: "Review the diff" }],
      },
      pressEscape: async (user, input) => {
        input.focus()
        await user.keyboard("/rev")
        const commands = await screen.findByRole("listbox", {
          name: "Slash commands",
        })
        await user.keyboard("{Escape}")
        await waitFor(() => expect(commands).not.toBeInTheDocument())
      },
    },
    ...["Inline overlay", "Portaled overlay"].map((name) => ({
      overlay: `an open dialog (${name})`,
      composer: OverlayComposer,
      pressEscape: async () => {
        fireEvent.keyDown(screen.getByRole("dialog", { name }), {
          key: "Escape",
          bubbles: true,
        })
      },
    })),
  ])(
    "does not cancel a running response when Escape closes $overlay",
    async ({ composerFeatures, composer, pressEscape }) => {
      const user = userEvent.setup()
      const stop = vi.fn()
      render(
        <LocalThread
          model={parkedRun(stop)}
          initialMessages={[]}
          composerFeatures={composerFeatures}
          composer={composer}
        />
      )
      const input = await startParkedRun(user)

      await pressEscape(user, input)

      expect(stop).not.toHaveBeenCalled()
    }
  )

  it("runs a local slash command instead of sending it as a turn", async () => {
    const user = userEvent.setup()
    const run = vi.fn(async () => ({ content: [] }))
    const open = vi.fn()
    let answerLate: (result: LocalCommandResult) => void = () => {}
    render(
      <LocalThread
        model={{ run }}
        initialMessages={[]}
        composerFeatures={{
          slashCommands: [{ name: "new", description: "Provider's /new" }],
          localCommands: [
            { name: "new", description: "Start a new Session", run: open },
            {
              name: "stop",
              run: async () => ({ notice: "Nothing to stop", keepDraft: true }),
            },
            {
              name: "clear",
              argument: { required: false, hint: "[text]" },
              run: async (args) => ({ draft: args }),
            },
            {
              name: "boom",
              run: async () => {
                throw new Error("The runtime refused")
              },
            },
            {
              name: "later",
              run: () =>
                new Promise<LocalCommandResult>((resolve) => {
                  answerLate = resolve
                }),
            },
          ],
        }}
      />
    )
    const input = await screen.findByRole("textbox", { name: "Message input" })

    await user.type(input, "/ne")
    const menu = await screen.findByRole("listbox", { name: "Slash commands" })
    // The workspace's command shadows the provider's namesake in the menu.
    expect(within(menu).getAllByRole("option")).toHaveLength(1)
    expect(menu).toHaveTextContent("Start a new Session")
    await user.keyboard("{Escape}")

    await user.clear(input)
    await user.type(input, "/New   first prompt ")
    await user.keyboard("{Enter}")

    await waitFor(() => expect(open).toHaveBeenCalledWith("first prompt", {}))
    // A command that takes no argument hands what followed it back.
    await waitFor(() => expect(input).toHaveValue("first prompt"))

    // A notice answers beside the composer and can hand the draft back.
    draft(input, "/stop now")
    await user.keyboard("{Enter}")
    expect(await screen.findByText("Nothing to stop")).toBeVisible()
    expect(input).toHaveValue("/stop now")

    // A draft answer becomes the composer's text.
    draft(input, "/clear keep this")
    await user.keyboard("{Enter}")
    await waitFor(() => expect(input).toHaveValue("keep this"))
    expect(screen.queryByText("Nothing to stop")).toBeNull()

    // A command that fails says why.
    draft(input, "/boom ")
    await user.keyboard("{Enter}")
    expect(await screen.findByText("The runtime refused")).toBeVisible()

    // An answer that comes late leaves a draft typed since alone.
    draft(input, "/later ")
    await user.keyboard("{Enter}")
    draft(input, "typed since")
    act(() => answerLate({ notice: "Too late", keepDraft: true }))
    expect(await screen.findByText("Too late")).toBeVisible()
    expect(input).toHaveValue("typed since")
    expect(run).not.toHaveBeenCalled()
  })

  it("opens the model selector and context usage, and shows an answer when a command asks", async () => {
    const surface = createSurfaceRequests()
    render(
      <LocalThread
        initialMessages={[]}
        composerFeatures={{
          surface,
          model: {
            options: [
              { id: "alpha", label: "Alpha" },
              { id: "beta", label: "Beta" },
            ],
            selectedId: "alpha",
            update: vi.fn(async () => undefined),
          },
          context: { usage: { system: 1, tools: 1, messages: 2, total: 200 } },
        }}
      />
    )
    await screen.findByRole("textbox", { name: "Message input" })
    expect(screen.queryByRole("listbox")).toBeNull()

    act(() => surface.request("openModel"))
    expect(await screen.findByRole("option", { name: "Beta" })).toBeVisible()

    expect(screen.queryByRole("dialog", { name: "Context" })).toBeNull()
    act(() => surface.request("openContext"))
    expect(screen.getByRole("button", { name: "Context usage" })).toHaveFocus()
    expect(await screen.findByRole("dialog", { name: "Context" })).toBeVisible()

    act(() =>
      surface.request({ kind: "notice", notice: "Copied", tone: "info" })
    )
    expect(screen.getByText("Copied")).toHaveAttribute("role", "status")
  })

  it("runs a local slash command on Enter during a run on a thread without a queue", async () => {
    const user = userEvent.setup()
    const stopCommand = vi.fn()
    render(
      <LocalThread
        model={parkedRun(vi.fn())}
        initialMessages={[]}
        composerFeatures={{
          localCommands: [{ name: "stop", run: stopCommand }],
        }}
      />
    )
    const input = await startParkedRun(user)

    draft(input, "/stop ")
    await user.keyboard("{Enter}")

    await waitFor(() => expect(stopCommand).toHaveBeenCalledWith("", {}))
    expect(input).toHaveValue("")
    expect(screen.queryByText("/stop")).toBeNull()
  })

  it("shows a local command's usage and sends nothing when its argument is missing", async () => {
    const user = userEvent.setup()
    const run = vi.fn(async () => ({ content: [] }))
    const choose = vi.fn()
    render(
      <LocalThread
        model={{ run }}
        initialMessages={[]}
        composerFeatures={{
          localCommands: [
            {
              name: "model",
              argument: { required: true, hint: "<model>" },
              run: choose,
            },
          ],
        }}
      />
    )
    const input = await screen.findByRole("textbox", { name: "Message input" })

    draft(input, "/model ")
    await user.keyboard("{Enter}")

    expect(await screen.findByText("Usage: /model <model>")).toBeVisible()
    expect(input).toHaveValue("/model ")
    expect(choose).not.toHaveBeenCalled()
    expect(run).not.toHaveBeenCalled()
  })

  it("localizes attachment controls and image descriptions through Thread labels", async () => {
    const user = userEvent.setup()
    let runtime: AssistantRuntime | undefined
    const labels: Partial<ThreadLabels> = {
      attachments: {
        add: "הוספת קובץ",
        remove: "הסרת קובץ",
        preview: "תצוגה מקדימה של קובץ",
        image: "קובץ תמונה",
        document: "מסמך מצורף",
        file: "קובץ מצורף",
        uploading: "בהעלאה",
        uploadFailed: "ההעלאה נכשלה",
      },
    }

    render(
      <LocalThread
        labels={labels}
        exposeRuntime={(value) => {
          runtime = value
        }}
      />
    )

    await screen.findByText("The reference is ready.")
    expect(
      screen.getByRole("button", { name: "הוספת קובץ" })
    ).toBeInTheDocument()
    await act(() =>
      runtime!.thread.composer.addAttachment({
        name: "wireframe.svg",
        type: "image",
        content: [
          {
            type: "image",
            image:
              "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E",
          },
        ],
      })
    )
    await user.click(screen.getByRole("button", { name: "קובץ תמונה" }))
    expect(
      await screen.findByRole("dialog", { name: "תצוגה מקדימה של קובץ" })
    ).toBeInTheDocument()
    expect(screen.getByAltText("תצוגה מקדימה של קובץ")).toBeInTheDocument()
  })

  it.each([
    {
      source: "raw base64 content as a data URL",
      name: "raw-audio.wav",
      mimeType: "audio/wav",
      data: "YXVkaW8=",
      sourceType: undefined,
      labels: undefined,
      label: "Audio attachment: raw-audio.wav",
      player: HTMLAudioElement,
      src: "data:audio/wav;base64,YXVkaW8=",
    },
    {
      source: "a blob URL as it is",
      name: "local-clip.webm",
      mimeType: "video/webm",
      data: "blob:https://aos.test/media-1",
      sourceType: "url" as const,
      labels: undefined,
      label: "Video attachment: local-clip.webm",
      player: HTMLVideoElement,
      src: "blob:https://aos.test/media-1",
    },
    {
      source: "an https URL under a localized accessible name",
      name: "walkthrough.mp4",
      mimeType: "video/mp4",
      data: "https://media.example.test/walkthrough.mp4",
      sourceType: "url" as const,
      labels: { attachments: { video: "וידאו מצורף" } },
      label: "וידאו מצורף: walkthrough.mp4",
      player: HTMLVideoElement,
      src: "https://media.example.test/walkthrough.mp4",
    },
  ])(
    "plays a sent media attachment from $source in an inline native player",
    ({ name, mimeType, data, sourceType, labels, label, player, src }) => {
      render(
        <LocalThread
          labels={labels}
          initialMessages={[
            {
              id: "message-media",
              role: "user",
              content: [],
              attachments: [
                {
                  id: "attachment-media",
                  type: "file",
                  name,
                  contentType: mimeType,
                  status: { type: "complete" },
                  content: [
                    {
                      type: "file",
                      data,
                      filename: name,
                      mimeType,
                      sourceType,
                    },
                  ],
                },
              ],
            },
          ]}
        />
      )

      const element = screen.getByLabelText(label)
      expect(element).toBeInstanceOf(player)
      expect(element).toHaveAttribute("src", src)
      expect(element).toHaveAttribute("controls")
      expect(element).toHaveAttribute("preload", "metadata")
      expect(element).not.toHaveAttribute("autoplay")
    }
  )

  it.each([
    {
      source: "an unsafe URL source",
      name: "unsafe.mp3",
      contentType: "audio/mpeg",
      content: [
        {
          type: "file" as const,
          data: "javascript:alert(1)",
          filename: "unsafe.mp3",
          mimeType: "audio/mpeg",
          sourceType: "url" as const,
        },
      ],
      tile: "Audio attachment",
      player: "audio",
    },
    {
      source: "provider history with no playable source",
      name: "archived.mov",
      contentType: "video/quicktime",
      content: [],
      tile: "Video attachment",
      player: "video",
    },
  ])(
    "falls back to a media tile for $source",
    ({ name, contentType, content, tile, player }) => {
      render(
        <LocalThread
          initialMessages={[
            {
              id: "message-media-tile",
              role: "user",
              content: [],
              attachments: [
                {
                  id: "attachment-media-tile",
                  type: "file",
                  name,
                  contentType,
                  status: { type: "complete" },
                  content,
                },
              ],
            },
          ]}
        />
      )

      expect(screen.getByRole("button", { name: tile })).toBeVisible()
      expect(document.querySelector(player)).toBeNull()
    }
  )

  it("keeps playable audio compact while it is still in the composer", async () => {
    let runtime: AssistantRuntime | undefined
    render(
      <LocalThread
        initialMessages={[]}
        exposeRuntime={(value) => {
          runtime = value
        }}
      />
    )

    await act(() =>
      runtime!.thread.composer.addAttachment({
        name: "draft-note.mp3",
        type: "file",
        contentType: "audio/mpeg",
        content: [
          {
            type: "file",
            data: "data:audio/mpeg;base64,YXVkaW8=",
            filename: "draft-note.mp3",
            mimeType: "audio/mpeg",
          },
        ],
      })
    )

    expect(
      screen.getByRole("button", { name: "Audio attachment" })
    ).toBeVisible()
    expect(document.querySelector("audio")).toBeNull()
    expect(
      screen.getByRole("button", { name: "Remove attachment" })
    ).toBeVisible()
  })

  it("returns focus to the composer after an attachment is added", async () => {
    let runtime: AssistantRuntime | undefined
    render(
      <LocalThread
        exposeRuntime={(value) => {
          runtime = value
        }}
      />
    )
    const input = screen.getByRole("textbox", { name: "Message input" })
    screen.getByRole("button", { name: "Add attachment" }).focus()

    await act(() =>
      runtime!.thread.composer.addAttachment({
        name: "notes.txt",
        type: "file",
        content: [
          {
            type: "file",
            data: "data:text/plain;base64,aGVsbG8=",
            filename: "notes.txt",
            mimeType: "text/plain",
          },
        ],
      })
    )

    await waitFor(() => expect(input).toHaveFocus())
  })

  it("offers reasoning effort only for a model whose provider reports it, named by its localized level or else the provider", async () => {
    const user = userEvent.setup()
    const update = vi.fn(async () => undefined)
    const features = (effortId: string): ComposerFeatureViewModel => ({
      model: {
        options: [
          {
            id: "opaque-balanced",
            label: "Balanced",
            efforts: [
              { id: "low" },
              { id: "high", name: "Deep" },
              { id: "turbo", name: "Turbo" },
            ],
          },
          { id: "opaque-fast", label: "Fast" },
        ],
        selectedId: "opaque-balanced",
        effortId,
        update,
      },
    })
    const view = render(
      <LocalThread initialMessages={[]} composerFeatures={features("turbo")} />
    )

    // One control owns both halves of a model choice.
    await user.click(screen.getByRole("combobox", { name: "Choose model" }))
    const effort = await screen.findByRole("slider", { name: "Thinking" })
    // An id outside the ladder reads by its provider's name.
    expect(effort).toHaveAttribute("aria-valuetext", "Turbo")
    effort.focus()
    await user.keyboard("{ArrowDown}")

    expect(update).toHaveBeenCalledWith({ effortId: "high" })

    // A ladder id keeps its localized name over the provider's.
    view.rerender(
      <LocalThread initialMessages={[]} composerFeatures={features("high")} />
    )
    expect(screen.getByRole("slider", { name: "Thinking" })).toHaveAttribute(
      "aria-valuetext",
      "High"
    )

    await user.click(await screen.findByText("Fast"))
    expect(update).toHaveBeenLastCalledWith({ selectedId: "opaque-fast" })
  })

  it("offers the Session's settings as the runtime names them, the mode beside the model", async () => {
    const user = userEvent.setup()
    const setMode = vi.fn(async () => undefined)
    const setFast = vi.fn(async () => undefined)
    const retry = vi.fn()
    const features = (
      mode: Pick<ComposerSetting, "selection"> & { currentValue: string }
    ): ComposerFeatureViewModel => ({
      model: {
        options: [{ id: "opaque", label: "Opaque" }],
        selectedId: "opaque",
        update: async () => undefined,
        settings: [
          {
            type: "boolean",
            configId: "fast",
            name: "Fast mode",
            currentValue: false,
            selection: { status: "error", error: "Fast mode refused", retry },
            update: setFast,
          },
          {
            type: "select",
            configId: "mode",
            name: "Mode",
            category: "mode",
            options: [
              { value: "default", name: "Manual" },
              { value: "plan", name: "Plan", description: "Runs no tools" },
            ],
            update: setMode,
            ...mode,
          },
        ],
      },
    })
    const view = render(
      <LocalThread
        initialMessages={[]}
        composerFeatures={features({ currentValue: "default" })}
      />
    )

    const mode = screen.getByRole("combobox", { name: "Mode" })
    expect(mode).toHaveTextContent("Manual")
    mode.focus()
    await user.keyboard("{Enter}")
    expect(await screen.findByText("Runs no tools")).toBeVisible()
    await user.keyboard("{ArrowDown}{Enter}")
    expect(setMode).toHaveBeenCalledExactlyOnceWith("plan")

    view.rerender(
      <LocalThread
        initialMessages={[]}
        composerFeatures={features({
          currentValue: "plan",
          selection: { status: "pending" },
        })}
      />
    )
    expect(mode).toHaveTextContent("Plan")
    expect(mode).toHaveAttribute("aria-busy", "true")

    await user.click(screen.getByRole("button", { name: "Session settings" }))
    await user.click(await screen.findByRole("switch", { name: "Fast mode" }))
    expect(setFast).toHaveBeenCalledExactlyOnceWith(true)
    expect(screen.getByRole("alert")).toHaveTextContent("Fast mode refused")
    await user.click(
      screen.getByRole("button", { name: "Retry setting change" })
    )
    expect(retry).toHaveBeenCalledOnce()
  })

  it("omits categories the runtime did not provide", async () => {
    render(
      <LocalThread
        initialMessages={[]}
        composerFeatures={{
          context: {
            usage: { system: 0, tools: 0, messages: 36, total: 272 },
            segments: [],
          },
        }}
      />
    )
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Context usage" }))

    expect(screen.getByText("36k / 272k")).toBeInTheDocument()
    expect(screen.queryByText("System")).toBeNull()
    expect(screen.queryByText("Tools")).toBeNull()
    expect(screen.queryByText("Messages")).toBeNull()
  })

  it("uses localized accessible labels for composer model and context controls", () => {
    render(
      <LocalThread
        initialMessages={[]}
        labels={{
          modelSelector: "בחירת מודל",
          contextUsage: "שימוש בהקשר",
        }}
        composerFeatures={{
          model: {
            options: [{ id: "opaque-balanced", label: "מאוזן" }],
            selectedId: "opaque-balanced",
            update: async () => undefined,
          },
          context: {
            usage: { system: 0, tools: 0, messages: 1, total: 4 },
          },
        }}
      />
    )

    // The model alone: a runtime that sends no settings shows none.
    expect(screen.getAllByRole("combobox")).toEqual([
      screen.getByRole("combobox", { name: "בחירת מודל" }),
    ])
    expect(
      screen.queryByRole("button", { name: "Session settings" })
    ).toBeNull()
    expect(
      screen.getByRole("button", { name: "שימוש בהקשר" })
    ).toBeInTheDocument()
  })

  it("preserves a complete attachment when editing only the message text", async () => {
    const user = userEvent.setup()
    let runtime: AssistantRuntime | undefined
    const run = vi.fn<ChatModelAdapter["run"]>().mockResolvedValue({
      content: [{ type: "text", text: "Updated" }],
    })
    render(
      <LocalThread
        model={{ run }}
        exposeRuntime={(value) => {
          runtime = value
        }}
      />
    )
    await screen.findByText("The reference is ready.")

    act(() => {
      runtime!.thread.getMessageById("message-user").composer.beginEdit()
    })
    draft(
      await screen.findByDisplayValue("Review this image"),
      "Review this image carefully"
    )
    await user.click(screen.getByRole("button", { name: "Update" }))

    await waitFor(() => {
      const editedBranch = runtime!.thread
        .getState()
        .messages.findLast(
          (message) =>
            message.role === "user" &&
            messageText(message) === "Review this image carefully"
        )
      if (!editedBranch?.attachments) {
        throw new Error("Expected the edited branch with its attachments")
      }
      expect(editedBranch.attachments).toHaveLength(1)
      expect(editedBranch.attachments[0]).toMatchObject({
        type: "image",
        name: "reference.svg",
        status: { type: "complete" },
        content: [
          {
            type: "image",
            image:
              "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E",
          },
        ],
      })
    })
    expect(run).toHaveBeenCalledTimes(1)
    const submittedUserMessage = run.mock.calls[0]?.[0].messages.findLast(
      (message) => message.role === "user"
    )
    expect(messageText(submittedUserMessage!)).toBe(
      "Review this image carefully"
    )
    expect(submittedUserMessage?.attachments).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "image",
          name: "reference.svg",
          status: { type: "complete" },
          content: expect.arrayContaining([
            expect.objectContaining({
              type: "image",
              image:
                "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E",
            }),
          ]),
        }),
      ])
    )
  })

  it.each([
    {
      device: "desktop",
      touch: false,
      newline: "{Shift>}{Enter}{/Shift}",
      submit: "{Enter}",
    },
    {
      device: "touch-primary",
      touch: true,
      newline: "{Enter}",
      submit: "{Control>}{Enter}{/Control}",
    },
  ])(
    "keeps $device message edits multiline until their submit shortcut",
    async ({ touch, newline, submit }) => {
      setTouchPrimary(touch)
      const user = userEvent.setup()
      let runtime: AssistantRuntime | undefined
      const run = vi.fn<ChatModelAdapter["run"]>().mockResolvedValue({
        content: [{ type: "text", text: "Updated" }],
      })
      render(
        <LocalThread
          model={{ run }}
          exposeRuntime={(value) => {
            runtime = value
          }}
        />
      )
      await screen.findByText("The reference is ready.")

      act(() => {
        runtime!.thread.getMessageById("message-user").composer.beginEdit()
      })
      const editor = await screen.findByDisplayValue("Review this image")
      expect(editor).toHaveAttribute("enterkeyhint", "enter")

      await user.clear(editor)
      await user.type(editor, "First line")
      await user.keyboard(newline)
      await user.type(editor, "Second line")

      expect(editor).toHaveValue("First line\nSecond line")
      expect(run).not.toHaveBeenCalled()

      await user.keyboard(submit)
      await waitFor(() => expect(run).toHaveBeenCalledOnce())
    }
  )

  it.each([
    {
      action: "Update",
      finish: async (user: User, editor: HTMLElement) => {
        draft(editor, "Review this image carefully")
        await user.click(screen.getByRole("button", { name: "Update" }))
      },
      sent: ["Review this image carefully"],
    },
    {
      action: "Cancel",
      finish: async (user: User) => {
        await user.click(screen.getByRole("button", { name: "Cancel" }))
      },
      sent: [],
    },
  ])(
    "edits a message in the composer and gives the draft back after $action",
    async ({ finish, sent }) => {
      const user = userEvent.setup()
      let runtime: AssistantRuntime | undefined
      const run = vi.fn<ChatModelAdapter["run"]>().mockResolvedValue({
        content: [{ type: "text", text: "Updated" }],
      })
      render(
        <LocalThread
          model={{ run }}
          exposeRuntime={(value) => {
            runtime = value
          }}
        />
      )
      await screen.findByText("The reference is ready.")
      const input = screen.getByRole("textbox", { name: "Message input" })
      draft(input, "Ask finance for the Q3 numbers")

      act(() => {
        runtime!.thread.getMessageById("message-user").composer.beginEdit()
      })
      const editor = await screen.findByRole("textbox", {
        name: "Editing message",
      })
      expect(editor).toHaveValue("Review this image")
      expect(input).not.toBeVisible()
      expect(
        screen.getByRole("button", { name: "Add attachment" })
      ).toBeDisabled()

      await finish(user, editor)

      await waitFor(() => expect(input).toBeVisible())
      expect(
        screen.queryByRole("textbox", { name: "Editing message" })
      ).toBeNull()
      expect(input).toHaveValue("Ask finance for the Q3 numbers")
      expect(input).toHaveFocus()
      await waitFor(() => expect(run).toHaveBeenCalledTimes(sent.length))
      expect(
        run.mock.calls.map(([{ messages }]) =>
          messageText(messages.findLast((message) => message.role === "user")!)
        )
      ).toEqual(sent)
    }
  )

  it("never sends a blank edit, by key or by Update", async () => {
    const user = userEvent.setup()
    let runtime: AssistantRuntime | undefined
    const run = vi.fn<ChatModelAdapter["run"]>().mockResolvedValue({
      content: [],
    })
    // A queue-enabled thread, whose steer chord sends straight from the key.
    // The message's image is what makes a blank edit sendable at all.
    render(
      <LocalThread
        model={{ run }}
        enableMessageQueue
        exposeRuntime={(value) => {
          runtime = value
        }}
      />
    )
    await screen.findByText("The reference is ready.")
    act(() => {
      runtime!.thread.getMessageById("message-user").composer.beginEdit()
    })
    const editor = await screen.findByRole("textbox", {
      name: "Editing message",
    })

    await user.clear(editor)
    await user.keyboard("{Enter}")
    await user.keyboard("{Control>}{Shift>}{Enter}{/Shift}{/Control}")

    expect(editor).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Update" })).toBeDisabled()
    expect(run).not.toHaveBeenCalled()
  })

  it("opens current-session history search with Ctrl+R without sending the draft", async () => {
    const user = userEvent.setup()
    let runtime: AssistantRuntime | undefined
    const run = vi.fn(async () => ({
      content: [{ type: "text" as const, text: "Done" }],
    }))

    render(
      <LocalThread
        model={{ run }}
        exposeRuntime={(value) => {
          runtime = value
        }}
      />
    )
    const input = (await screen.findByRole("textbox", {
      name: "Message input",
    })) as HTMLTextAreaElement
    await user.type(input, "unsent draft")
    await act(() =>
      runtime!.thread.composer.addAttachment({
        name: "search-context.txt",
        type: "file",
        content: [{ type: "text", text: "context" }],
      })
    )
    const attachmentIds = runtime!.thread.composer
      .getState()
      .attachments.map((attachment) => attachment.id)
    await user.keyboard("{Meta>}r{/Meta}")
    expect(
      screen.queryByRole("dialog", { name: "Search conversation history" })
    ).toBeNull()
    expect(input).toHaveValue("unsent draftr")
    await user.keyboard("{Backspace}")
    input.setSelectionRange(2, 6)
    await user.keyboard("{Control>}r{/Control}")

    expect(
      await screen.findByRole("dialog", { name: "Search conversation history" })
    ).toBeVisible()
    await user.keyboard("{Escape}")
    expect(input).toHaveValue("unsent draft")
    expect(input.selectionStart).toBe(2)
    expect(input.selectionEnd).toBe(6)
    expect(
      runtime!.thread.composer
        .getState()
        .attachments.map((attachment) => attachment.id)
    ).toEqual(attachmentIds)
    expect(run).not.toHaveBeenCalled()
  })

  it("uses ArrowDown then Enter or Tab, or a pointer pick, to load history without submitting", async () => {
    const user = userEvent.setup()
    const run = vi.fn(async () => ({
      content: [{ type: "text" as const, text: "Done" }],
    }))
    const messages: readonly ThreadMessageLike[] = [
      {
        id: "history-older",
        role: "user",
        content: [{ type: "text", text: "Older request" }],
      },
      {
        id: "history-older-answer",
        role: "assistant",
        content: [{ type: "text", text: "Older answer" }],
      },
      {
        id: "history-newer",
        role: "user",
        content: [{ type: "text", text: "Newer request" }],
      },
      {
        id: "history-newer-answer",
        role: "assistant",
        content: [{ type: "text", text: "Newer answer" }],
      },
    ]

    render(<LocalThread model={{ run }} initialMessages={messages} />)
    const input = await screen.findByRole("textbox", { name: "Message input" })
    await user.click(input)
    await user.keyboard("{Control>}r{/Control}")

    const search = await screen.findByRole("textbox", {
      name: "Filter sent messages…",
    })
    expect(
      screen.getByRole("option", { name: "Newer request" })
    ).toHaveAttribute("aria-selected", "true")
    await user.keyboard("{ArrowDown}")
    expect(
      screen.getByRole("option", { name: "Older request" })
    ).toHaveAttribute("aria-selected", "true")
    await user.keyboard("{Enter}")
    expect(input).toHaveValue("Older request")
    expect(run).not.toHaveBeenCalled()

    await user.keyboard("{Control>}r{/Control}")
    await screen.findByRole("textbox", { name: "Filter sent messages…" })
    await user.keyboard("{ArrowDown}")
    await user.keyboard("{Tab}")
    expect(input).toHaveValue("Older request")
    expect(search).not.toBeInTheDocument()
    expect(run).not.toHaveBeenCalled()

    await user.keyboard("{Control>}r{/Control}")
    await user.click(
      await screen.findByRole("option", { name: "Newer request" })
    )
    expect(input).toHaveValue("Newer request")
    expect(run).not.toHaveBeenCalled()
  })

  it("moves the caret to the draft's start before Up enters history, and Down restores the draft", async () => {
    render(
      <LocalThread
        initialMessages={[
          {
            id: "history-entry",
            role: "user",
            content: [{ type: "text", text: "Previous request" }],
          },
        ]}
      />
    )
    const input = (await screen.findByRole("textbox", {
      name: "Message input",
    })) as HTMLTextAreaElement
    draft(input, "present draft")
    input.setSelectionRange(3, 3)
    fireEvent.keyDown(input, { key: "ArrowUp" })
    expect(input).toHaveValue("present draft")
    expect(input.selectionStart).toBe(0)

    fireEvent.keyDown(input, { key: "ArrowUp" })
    await waitFor(() => expect(input).toHaveValue("Previous request"))

    // A recalled entry steps straight on, wherever its caret sits.
    input.setSelectionRange(4, 4)
    fireEvent.keyDown(input, { key: "ArrowDown" })
    await waitFor(() => expect(input).toHaveValue("present draft"))
    expect(input.selectionStart).toBe(0)
    expect(input.selectionEnd).toBe(0)
  })

  it("queues busy Ctrl+Enter exactly once in the queue lane", async () => {
    const user = userEvent.setup()
    let runtime: AssistantRuntime | undefined
    let release: (() => void) | undefined
    const run = vi.fn(async () => {
      await new Promise<void>((resolve) => {
        release = resolve
      })
      return { content: [{ type: "text" as const, text: "Done" }] }
    })

    render(
      <LocalThread
        model={{ run }}
        enableMessageQueue
        initialMessages={[]}
        exposeRuntime={(value) => {
          runtime = value
        }}
      />
    )
    await waitFor(() =>
      expect(runtime?.thread.getState().capabilities.queue).toBe(true)
    )
    const input = await screen.findByRole("textbox", { name: "Message input" })
    await sendEach(user, input, "first")
    await waitFor(() => expect(run).toHaveBeenCalledTimes(1))

    await sendEach(user, input, "second")
    await waitFor(() =>
      expect(
        screen.getByRole("region", { name: "Queued messages" })
      ).toBeVisible()
    )
    expect(run).toHaveBeenCalledTimes(1)
    expect(screen.getByText("second")).toBeInTheDocument()
    expect(
      screen.queryByRole("button", { name: "Steer queued message" })
    ).not.toBeInTheDocument()
    expect(
      screen.getByRole("button", { name: "Remove queued message" })
    ).toBeVisible()

    await user.keyboard("{Escape}")
    await waitFor(() =>
      expect(
        screen.getByRole("region", { name: "Queued messages" })
      ).toBeVisible()
    )
    expect(run).toHaveBeenCalledTimes(1)

    await act(async () => release?.())
    expect(
      screen.queryByRole("button", { name: "Resume queued message" })
    ).not.toBeInTheDocument()
    await sendEach(user, input, "third")
    await waitFor(() => expect(run).toHaveBeenCalledTimes(2))
    expect(screen.getByText("second")).toBeInTheDocument()
    await act(async () => release?.())
  })

  it("steers the targeted queued row and leaves the remaining FIFO order intact", async () => {
    const user = userEvent.setup()
    const steer = vi.fn(async () => ({ status: "steered" as const }))
    const { input, runtime } = await startBusyQueue(user, steer)
    await sendEach(user, input, "steer this", "keep this")

    const rows = await screen.findAllByRole("listitem")
    expect(rows).toHaveLength(2)
    await user.click(
      within(rows[0]!).getByRole("button", { name: "Steer queued message" })
    )

    await waitFor(() => expect(steer).toHaveBeenCalledOnce())
    expect(steer).toHaveBeenCalledWith({
      requestId: expect.any(String),
      text: "steer this",
    })
    await waitFor(() =>
      expect(runtime?.thread.composer.getState().queue).toHaveLength(1)
    )
    expect(screen.queryByText("steer this")).not.toBeInTheDocument()
    expect(screen.getByText("keep this")).toBeVisible()
  })

  it("disables a queued row while steering and preserves it after a definite rejection", async () => {
    const user = userEvent.setup()
    let rejectSteer: ((error: Error) => void) | undefined
    const steer = vi.fn(
      () =>
        new Promise<{ status: "steered" }>((_resolve, reject) => {
          rejectSteer = reject
        })
    )
    const { input } = await startBusyQueue(user, steer)
    await sendEach(user, input, "keep on failure")

    const steerButton = await screen.findByRole("button", {
      name: "Steer queued message",
    })
    const removeButton = screen.getByRole("button", {
      name: "Remove queued message",
    })
    await user.click(steerButton)
    expect(steerButton).toBeDisabled()
    expect(removeButton).toBeDisabled()
    expect(screen.getByText("Steering queued message")).toBeInTheDocument()

    await act(async () => rejectSteer?.(new Error("offline")))
    await waitFor(() => expect(steerButton).toBeEnabled())
    expect(removeButton).toBeEnabled()
    expect(screen.getByText("keep on failure")).toBeVisible()
    expect(screen.getAllByText("Could not steer").length).toBeGreaterThan(0)
  })

  it("clears a queued row once its correction lands as a user turn", async () => {
    const user = userEvent.setup()
    let steered: string | undefined
    const steer = vi.fn(async ({ requestId }: { requestId: string }) => {
      steered = requestId
      await new Promise(() => undefined)
      return { status: "steered" as const }
    })
    const { input, runtime } = await startBusyQueue(user, steer)
    await sendEach(user, input, "correct now")
    await user.click(
      await screen.findByRole("button", { name: "Steer queued message" })
    )
    await waitFor(() => expect(steered).toBeTypeOf("string"))

    act(() => {
      runtime?.thread.reset([
        {
          id: "u1",
          role: "user",
          content: [{ type: "text", text: "running" }],
        },
        {
          id: steered!,
          role: "user",
          content: [{ type: "text", text: "correct now" }],
        },
      ])
    })

    await waitFor(() =>
      expect(runtime?.thread.composer.getState().queue).toHaveLength(0)
    )
    expect(
      screen.queryByRole("region", { name: "Queued messages" })
    ).not.toBeInTheDocument()
  })

  it("turns an uncertain queued steer into a non-sending receipt", async () => {
    const user = userEvent.setup()
    const steer = vi.fn(async () => {
      throw { code: "uncertain_mutation" }
    })
    const { input, run, runtime } = await startBusyQueue(user, steer)
    await sendEach(user, input, "maybe delivered")
    await user.click(
      await screen.findByRole("button", { name: "Steer queued message" })
    )

    expect(await screen.findByText("Delivery unconfirmed")).toBeVisible()
    expect(screen.getByText("maybe delivered")).toBeVisible()
    expect(
      screen.queryByRole("region", { name: "Queued messages" })
    ).not.toBeInTheDocument()
    expect(run).toHaveBeenCalledOnce()

    act(() => {
      runtime?.thread.reset([
        {
          id: "durable-steering-message",
          role: "user",
          content: [{ type: "text", text: "maybe delivered" }],
        },
      ])
    })
    await waitFor(() =>
      expect(screen.queryByText("Delivery unconfirmed")).toBeNull()
    )
    expect(screen.getByText("maybe delivered")).toBeVisible()
  })

  it("uses the busy steering shortcut without adding an assistant-ui queue item", async () => {
    const user = userEvent.setup()
    const steer = vi.fn(async () => ({ status: "steered" as const }))
    const { input, runtime } = await startBusyQueue(user, steer)
    draft(input, "correct now")
    fireEvent.keyDown(input, {
      key: "Enter",
      ctrlKey: true,
      shiftKey: true,
    })

    await waitFor(() => expect(steer).toHaveBeenCalledOnce())
    expect(steer).toHaveBeenCalledWith({
      requestId: expect.any(String),
      text: "correct now",
    })
    expect(runtime?.thread.composer.getState().queue).toHaveLength(0)
    await waitFor(() => expect(input).toHaveValue(""))
  })

  it("steers through Enter when a command answers with a steer, holding further sends until it lands", async () => {
    const user = userEvent.setup()
    let land: () => void = () => {}
    const steer = vi.fn(
      () =>
        new Promise<{ status: "steered" }>((resolve) => {
          land = () => resolve({ status: "steered" })
        })
    )
    const { input, runtime } = await startBusyQueue(user, steer, {
      localCommands: [
        {
          name: "steer",
          argument: { required: true, hint: "<message>" },
          run: async (text) => ({ steer: text }),
        },
      ],
    })

    draft(input, "/steer correct now")
    await user.keyboard("{Enter}")
    await waitFor(() =>
      expect(steer).toHaveBeenCalledExactlyOnceWith({
        requestId: expect.any(String),
        text: "correct now",
      })
    )
    expect(runtime.thread.composer.getState().queue).toHaveLength(0)

    // The steer in flight holds the composer, as the steering shortcut's does.
    draft(input, "/steer once more")
    await user.keyboard("{Enter}")
    expect(steer).toHaveBeenCalledOnce()

    act(() => land())
    await user.keyboard("{Enter}")
    await waitFor(() => expect(steer).toHaveBeenCalledTimes(2))
  })

  it("cancels from the transcript while leaving a queued follow-up parked", async () => {
    const user = userEvent.setup()
    let runtime: AssistantRuntime | undefined
    const run = vi.fn(async function* ({
      abortSignal,
    }: {
      abortSignal: AbortSignal
    }) {
      await new Promise<void>((resolve) => {
        abortSignal.addEventListener("abort", () => resolve(), { once: true })
      })
      yield { content: [{ type: "text" as const, text: "Done" }] }
    })

    render(
      <LocalThread
        model={{ run }}
        enableMessageQueue
        initialMessages={[]}
        exposeRuntime={(value) => {
          runtime = value
        }}
      />
    )
    await waitFor(() =>
      expect(runtime?.thread.getState().capabilities.queue).toBe(true)
    )
    const input = await screen.findByRole("textbox", { name: "Message input" })
    await sendEach(user, input, "first")
    await waitFor(() => expect(run).toHaveBeenCalledTimes(1))
    await sendEach(user, input, "park me")
    await screen.findByText("park me")

    // Escape aimed at the transcript, not at the composer.
    fireEvent.keyDown(screen.getByText("first"), {
      key: "Escape",
      keyCode: 0,
      bubbles: true,
    })
    await waitFor(() =>
      expect(runtime?.thread.getState().isRunning).toBe(false)
    )
    expect(runtime?.thread.composer.getState().queue).toHaveLength(1)
    expect(run).toHaveBeenCalledTimes(1)
  })

  it("reorders queued messages with Alt+Arrow keys on the focused row and sends them in that order, with no editing on a runtime that cannot edit", async () => {
    const user = userEvent.setup()
    const sent: string[] = []
    let finish!: () => void
    const firstRunDone = new Promise<void>((resolve) => {
      finish = resolve
    })
    const model: ChatModelAdapter = {
      async run({ messages }) {
        sent.push(messageText(messages.at(-1)!))
        if (sent.length === 1) await firstRunDone
        return { content: [{ type: "text", text: `Reply ${sent.length}` }] }
      },
    }
    render(
      <LocalThread model={model} enableMessageQueue initialMessages={[]} />
    )
    const input = await screen.findByRole("textbox", { name: "Message input" })
    await sendEach(user, input, "first", "A", "B", "C")
    const region = await screen.findByRole("region", {
      name: "Queued messages",
    })
    const rows = () => within(region).getAllByRole("listitem")
    const order = () =>
      rows().map((row) =>
        ["A", "B", "C"].find((text) => within(row).queryByText(text))
      )
    await waitFor(() => expect(order()).toEqual(["A", "B", "C"]))

    const [rowA, , rowC] = rows()
    // The local runtime keeps its queue private, so it offers no editing.
    await user.dblClick(within(rowA!).getByText("A"))
    rowA!.focus()
    await user.keyboard("{Enter}")
    expect(input).toHaveValue("")
    expect(order()).toEqual(["A", "B", "C"])

    await user.keyboard("{Alt>}{ArrowDown}{/Alt}")
    await waitFor(() => expect(order()).toEqual(["B", "A", "C"]))
    expect(within(region).getByText("Moved to 2 of 3")).toBeInTheDocument()
    expect(rowA).toHaveFocus()

    rowC!.focus()
    await user.keyboard("{Alt>}{ArrowUp}{/Alt}")
    await waitFor(() => expect(order()).toEqual(["B", "C", "A"]))
    expect(rowC).toHaveFocus()

    // A message leaving is no move, so the last announcement goes quiet.
    await user.click(
      within(rows()[0]!).getByRole("button", { name: "Remove queued message" })
    )
    await waitFor(() => expect(order()).toEqual(["C", "A"]))
    expect(within(region).queryByText(/^Moved to/)).not.toBeInTheDocument()

    finish()
    await waitFor(() => expect(sent).toEqual(["first", "C", "A"]))
  })

  it("clears a draft only after two idle Escape presses and restores it with ArrowUp", async () => {
    const user = userEvent.setup()
    render(<LocalThread />)
    const input = await screen.findByRole("textbox", { name: "Message input" })
    draft(input, "recover me")
    await user.keyboard("{Escape}")
    expect(input).toHaveValue("recover me")

    await user.keyboard("{Escape}")
    await waitFor(() => expect(input).toHaveValue(""))

    await user.keyboard("{ArrowUp}")
    await waitFor(() => expect(input).toHaveValue("recover me"))
  })

  // A notice or a kept draft is the Session's the command ran on; a draft is
  // the operator's next one wherever they are, as `/new` opening one wants.
  it.each<readonly [string, LocalCommandResult, string]>([
    ["drops an answer", { notice: "Started elsewhere", keepDraft: true }, ""],
    ["keeps a next draft", { draft: "next prompt" }, "next prompt"],
  ])(
    "%s that arrives after another Session is shown",
    async (_, answer, shown) => {
      let runtime: AssistantRuntime | undefined
      let settle: (result: LocalCommandResult) => void = () => {}
      render(
        <MultiSessionThread
          exposeRuntime={(value) => {
            runtime = value
          }}
          composerFeatures={{
            localCommands: [
              {
                name: "bg",
                argument: { required: true, hint: "<prompt>" },
                run: () =>
                  new Promise<LocalCommandResult>((resolve) => {
                    settle = resolve
                  }),
              },
            ],
          }}
        />
      )
      const input = await screen.findByRole("textbox", {
        name: "Message input",
      })
      draft(input, "/bg draft the brief")
      fireEvent.keyDown(input, { key: "Enter" })
      await waitFor(() => expect(input).toHaveValue(""))

      await act(async () => {
        await runtime!.threads.switchToThread("session-two")
      })
      await act(async () => settle(answer))

      expect(input).toHaveValue(shown)
      expect(screen.queryByText("Started elsewhere")).toBeNull()
    }
  )

  it("does not restore a cleared draft after switching sessions", async () => {
    const user = userEvent.setup()
    let runtime: AssistantRuntime | undefined
    render(
      <MultiSessionThread
        exposeRuntime={(value) => {
          runtime = value
        }}
      />
    )
    const input = await screen.findByRole("textbox", { name: "Message input" })
    draft(input, "session one draft")
    await user.keyboard("{Escape}")
    await user.keyboard("{Escape}")
    await waitFor(() => expect(input).toHaveValue(""))

    await act(async () => {
      await runtime!.threads.switchToThread("session-two")
    })
    await waitFor(() => expect(input).toHaveValue(""))
    // Up recalls this Session's own last prompt, not the other's cleared draft.
    await user.keyboard("{ArrowUp}")
    await waitFor(() => expect(input).toHaveValue("Session two history"))
  })

  it("isolates history search state when switching sessions", async () => {
    const user = userEvent.setup()
    let runtime: AssistantRuntime | undefined
    render(
      <MultiSessionThread
        exposeRuntime={(value) => {
          runtime = value
        }}
      />
    )
    const input = await screen.findByRole("textbox", { name: "Message input" })
    draft(input, "session one draft")
    await user.keyboard("{Control>}r{/Control}")
    expect(
      await screen.findByRole("dialog", { name: "Search conversation history" })
    ).toBeVisible()

    await act(async () => {
      await runtime!.threads.switchToThread("session-two")
    })
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Search conversation history" })
      ).toBeNull()
    )
    expect(input).toHaveValue("")

    await user.click(input)
    fireEvent.keyDown(input, { key: "ArrowUp" })
    await waitFor(() => expect(input).toHaveValue("Session two history"))
  })

  it("does not consume keyCode 229 in the composer or history search", async () => {
    const user = userEvent.setup()
    render(<LocalThread />)
    const input = (await screen.findByRole("textbox", {
      name: "Message input",
    })) as HTMLTextAreaElement

    const composerEvent = new KeyboardEvent("keydown", {
      key: "r",
      ctrlKey: true,
      keyCode: 229,
      bubbles: true,
      cancelable: true,
    })
    input.dispatchEvent(composerEvent)
    expect(composerEvent.defaultPrevented).toBe(false)

    await user.click(input)
    await user.keyboard("{Control>}r{/Control}")
    const search = await screen.findByRole("textbox", {
      name: "Filter sent messages…",
    })
    const searchEvent = new KeyboardEvent("keydown", {
      key: "Enter",
      keyCode: 229,
      bubbles: true,
      cancelable: true,
    })
    search.dispatchEvent(searchEvent)
    expect(searchEvent.defaultPrevented).toBe(false)
    expect(
      screen.getByRole("dialog", { name: "Search conversation history" })
    ).toBeInTheDocument()
  })

  it("restores a pending file attachment after clear and undo", async () => {
    const user = userEvent.setup()
    const file = new File(["pending"], "pending.txt", { type: "text/plain" })
    const pending = {
      id: "pending-file",
      type: "file" as const,
      name: file.name,
      contentType: file.type,
      file,
      status: {
        type: "running" as const,
        reason: "uploading" as const,
        progress: 0,
      },
    }
    const attachmentAdapter: AttachmentAdapter = {
      accept: "text/*",
      add: vi.fn(async () => pending),
      remove: vi.fn(async () => undefined),
      send: vi.fn(async () => ({
        ...pending,
        status: { type: "complete" as const },
        content: [{ type: "text" as const, text: "pending" }],
      })),
    }
    let runtime: AssistantRuntime | undefined
    render(
      <LocalThread
        initialMessages={[]}
        attachmentAdapter={attachmentAdapter}
        exposeRuntime={(value) => {
          runtime = value
        }}
      />
    )
    const input = await screen.findByRole("textbox", { name: "Message input" })
    draft(input, "recover attachment")
    await act(() => runtime!.thread.composer.addAttachment(file))
    expect(runtime!.thread.composer.getState().attachments).toHaveLength(1)

    await user.keyboard("{Escape}")
    await user.keyboard("{Escape}")
    await waitFor(() => expect(input).toHaveValue(""))
    await user.keyboard("{ArrowUp}")
    await waitFor(() => expect(input).toHaveValue("recover attachment"))
    await waitFor(() =>
      expect(runtime!.thread.composer.getState().attachments).toHaveLength(1)
    )
    expect(runtime!.thread.composer.getState().attachments[0]?.id).toBe(
      "pending-file"
    )
  })

  it("opens history on a double Escape from an empty composer", async () => {
    const user = userEvent.setup()
    render(<LocalThread />)
    const input = await screen.findByRole("textbox", { name: "Message input" })
    await user.click(input)
    await user.keyboard("{Escape}")
    await user.keyboard("{Escape}")

    expect(
      await screen.findByRole("dialog", { name: "Search conversation history" })
    ).toBeVisible()
    await user.keyboard("{Escape}")
    expect(input).toHaveValue("")
  })

  it("disarms double Escape recovery when input changes or focus leaves", async () => {
    const user = userEvent.setup()
    render(<LocalThread initialMessages={[]} />)
    const input = await screen.findByRole("textbox", { name: "Message input" })
    await user.type(input, "recover")
    await user.keyboard("{Escape}")
    await user.type(input, "ed")
    await user.keyboard("{Escape}")
    expect(input).toHaveValue("recovered")

    input.blur()
    input.focus()
    await user.keyboard("{Escape}")
    const consumedEscape = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    })
    consumedEscape.preventDefault()
    input.dispatchEvent(consumedEscape)
    await user.keyboard("{Escape}")
    expect(input).toHaveValue("recovered")
  })
})
