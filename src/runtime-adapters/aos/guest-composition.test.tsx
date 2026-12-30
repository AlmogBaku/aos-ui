import {
  agent,
  methods,
  RequestError,
  type AgentContext,
  type PromptRequest,
  type SessionUpdate,
} from "@agentclientprotocol/sdk/experimental/v2/unstable"
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it, vi } from "vitest"
import { z } from "zod"

import {
  HGW_AUTH_METHOD_INVITE,
  HGW_VERSION,
  HGW_META_KEY,
  HGW_METHODS,
  HgwPromptMetaSchema,
  HgwSteerRequestSchema,
} from "@harness-gw/sdk/protocol"
import { pipedSockets } from "@/runtime-adapters/aos/acp/test-socket"

import { en } from "@/lib/i18n/dictionaries/en"

import {
  fetchGuestRuntimeContext,
  GuestAosSurface,
  sendGuestAppMessage,
} from "./guest-composition"
import { sessionCapabilities, singleInteractions } from "./test-capabilities"

const AGENT_ID = "researcher"
const REF = "guest_ref"
const TOKEN = "invitation.token"
const BASE_PATH = "/api/v1"

const steeringAvailable = {
  status: "available",
  scope: "active-turn",
  semantics: "visible-user-message",
  input: "text",
  fallback: "provider-queue",
} as const

/** What the guest listener reports for the invited Session on `session/resume`. */
function capabilities(options: { steering?: boolean; rewind?: boolean } = {}) {
  return sessionCapabilities({
    interactions: {
      ...(options.steering ? { steering: steeringAvailable } : {}),
      ...(options.rewind
        ? { rewind: { status: "available", scope: "user-turn" } as const }
        : {}),
      ...singleInteractions,
    },
  })
}

function guestRuntimeContext() {
  return {
    runtimeId: "hermes-primary",
    agentId: AGENT_ID,
    conversationRef: REF,
    ui: {
      lang: "en",
      name: "Research brand",
      logoUrl: "https://example.test/brand.png",
      accent: "#2563eb",
      title: "Research assistant",
      message: "Welcome to the conversation.",
    },
    prefill: "Hello from the invitation",
    capabilities: { content: {}, interactions: {} },
    expiresAt: "2026-09-22T08:00:00.000Z",
  }
}

/** The `_hgw/composer_prefill` params the guest listener sends after a run. */
const prefillParams = (text: string) => ({
  sessionId: REF,
  turnId: "run-1",
  text,
})

const authenticationRequired = () => RequestError.authRequired()

type GuestGatewayOptions = {
  token?: string
  /** Whether the invited Session reports steering as available. */
  steering?: boolean
  /** Whether the invited Session reports it can rewind for Edit and Retry. */
  rewind?: boolean
  /** Keeps every run going until `finishRun` settles it. */
  holdRuns?: boolean
  /** The provider no longer has the invited Session. */
  gone?: boolean
}

/** The guest listener of the gateway, in process: one invited conversation. */
function createGuestGatewayAgent(options: GuestGatewayOptions = {}) {
  const accepted = options.token ?? TOKEN
  const calls: string[] = []
  const prompts: PromptRequest[] = []
  const steers: unknown[] = []
  let peer: AgentContext | undefined
  let redeemed = false
  // The gateway streams a Session only to a client that resumed it, so updates
  // raised before the resume wait for the replay that carries them.
  const waiting: SessionUpdate[] = [
    {
      sessionUpdate: "user_message",
      messageId: "history-0",
      content: [{ type: "text", text: "Earlier guest question" }],
      _meta: { [HGW_META_KEY]: { turnId: "run-0", sequence: 0 } },
    },
    {
      sessionUpdate: "agent_message",
      messageId: "history-1",
      content: [{ type: "text", text: "Earlier guest answer" }],
      _meta: { [HGW_META_KEY]: { turnId: "run-0", sequence: 1 } },
    },
  ]
  let resumed = false

  function push(update: SessionUpdate) {
    if (resumed)
      void peer?.notify(methods.client.session.update, {
        sessionId: REF,
        update,
      })
    else waiting.push(update)
  }

  function redeemedOrThrow() {
    if (!redeemed) throw authenticationRequired()
  }

  const app = agent({ name: "fake-guest-gateway" })
    .onRequest(methods.agent.initialize, () => {
      calls.push("initialize")
      return {
        protocolVersion: 2,
        info: { name: "harness-gw", version: "1" },
        capabilities: { session: { prompt: { image: {} } } },
        authMethods: [
          {
            type: "agent" as const,
            methodId: HGW_AUTH_METHOD_INVITE,
            name: "Invitation",
          },
        ],
        _meta: {
          [HGW_META_KEY]: {
            version: HGW_VERSION,
            role: "guest",
            extensions: {
              // The guest listener carries the operator's conversation controls.
              steer: true,
              rewind: true,
              composerPrefill: true,
              agents: false,
              invalidation: false,
              activity: false,
              readState: false,
              focus: false,
              guestProjection: true,
            },
          },
        },
      }
    })
    .onRequest(methods.agent.auth.login, ({ params }) => {
      calls.push(methods.agent.auth.login)
      const meta = params._meta?.[HGW_META_KEY]
      const token =
        typeof meta === "object" && meta !== null && "token" in meta
          ? meta.token
          : undefined
      if (params.methodId !== HGW_AUTH_METHOD_INVITE || token !== accepted)
        throw authenticationRequired()
      redeemed = true
      return {}
    })
    .onRequest(methods.agent.session.resume, ({ params }) => {
      calls.push(methods.agent.session.resume)
      redeemedOrThrow()
      if (options.gone) throw RequestError.resourceNotFound(params.sessionId)
      // What the invited Session supports rides in the answer, and follows it
      // as an update.
      queueMicrotask(() => {
        resumed = true
        for (const update of [
          {
            sessionUpdate: "available_commands_update",
            availableCommands: [],
            _meta: { [HGW_META_KEY]: { capabilities: capabilities(options) } },
          } satisfies SessionUpdate,
          ...waiting.splice(0),
        ])
          void peer?.notify(methods.client.session.update, {
            sessionId: params.sessionId,
            update,
          })
      })
      return {
        availableCommands: [],
        _meta: { [HGW_META_KEY]: { capabilities: capabilities(options) } },
      }
    })
    .onRequest(methods.agent.session.prompt, ({ params }) => {
      calls.push(methods.agent.session.prompt)
      redeemedOrThrow()
      prompts.push(params)
      const messageId = `prompt-${prompts.length}`
      queueMicrotask(() => {
        push({
          sessionUpdate: "state_update",
          state: "running",
          _meta: { [HGW_META_KEY]: { turnId: "run-1", sequence: 0 } },
        })
        push({
          sessionUpdate: "user_message",
          messageId,
          content: params.prompt,
          _meta: { [HGW_META_KEY]: { turnId: "run-1", sequence: 1 } },
        })
        // The guest listener allowlists its output: reasoning and tool calls are
        // dropped server-side, so only prose reaches this surface.
        push({
          sessionUpdate: "agent_message",
          messageId: `answer-${prompts.length}`,
          content: [{ type: "text", text: "Guest-visible answer" }],
          _meta: { [HGW_META_KEY]: { turnId: "run-1", sequence: 2 } },
        })
        if (!options.holdRuns) finishRun()
      })
      return { messageId }
    })
    .onRequest(HGW_METHODS.session.steer, z.unknown(), ({ params }) => {
      steers.push(params)
      return { status: "steered" as const }
    })
    .onNotification(methods.agent.session.cancel, () => {
      calls.push(methods.agent.session.cancel)
    })
    .onConnect((connection) => {
      peer = connection.client
    })

  function finishRun() {
    push({
      sessionUpdate: "state_update",
      state: "idle",
      stopReason: "end_turn",
      _meta: { [HGW_META_KEY]: { turnId: "run-1", sequence: 3 } },
    })
  }

  const CHILD_ID = "guest-child"
  const childTurn = { turnId: "run-0", sequence: 2 }

  return {
    app,
    calls,
    prompts,
    steers,
    finishRun,
    /**
     * A child Session the earlier turn spawned, which offers to be stopped and
     * asks for a permission and a question: what a guest listener never sends,
     * arriving all the same.
     */
    spawnChild() {
      push({
        sessionUpdate: "tool_call_update",
        toolCallId: "spawn",
        name: "delegate_task",
        status: "in_progress",
        _meta: { [HGW_META_KEY]: { ...childTurn, messageId: "history-1" } },
      })
      push({
        sessionUpdate: "subagent_update",
        sessionId: CHILD_ID,
        title: "Read the guest's notes",
        capabilities: { cancel: {} },
        state: { state: "running" },
        _meta: { [HGW_META_KEY]: { ...childTurn, toolCallId: "spawn" } },
      })
      void peer?.notify(methods.client.session.update, {
        sessionId: CHILD_ID,
        update: {
          sessionUpdate: "tool_call_update",
          toolCallId: "child-bash",
          name: "bash",
          status: "pending",
          _meta: { [HGW_META_KEY]: { ...childTurn, messageId: "child-1" } },
        },
      })
      void peer
        ?.request(methods.client.session.requestPermission, {
          sessionId: CHILD_ID,
          title: "Run bash",
          subject: {
            type: "tool_call",
            toolCall: { toolCallId: "child-bash", status: "pending" },
          },
          options: [
            { optionId: "once", name: "Allow once", kind: "allow_once" },
          ],
          _meta: { [HGW_META_KEY]: { requestId: "child-permission" } },
        })
        .catch(() => {})
      void peer
        ?.request(methods.client.elicitation.create, {
          mode: "form",
          sessionId: CHILD_ID,
          message: "The child needs an answer",
          requestedSchema: {
            type: "object",
            properties: { q0: { type: "string", enum: ["Yes", "No"] } },
          },
          _meta: {
            [HGW_META_KEY]: {
              requestId: "child-question",
              questions: [
                {
                  header: "Scope",
                  prompt: "Read the archived notes too?",
                  options: [{ label: "Yes" }, { label: "No" }],
                },
              ],
            },
          },
        })
        .catch(() => {})
    },
    /** The provider's suggested next turn for the invited composer. */
    suggestPrefill(text: string) {
      void peer?.notify(HGW_METHODS.notify.composerPrefill, prefillParams(text))
    },
    /**
     * A question raised inside a tool call the guest listener dropped, so the
     * browser never saw the call it names.
     */
    askQuestion() {
      return peer?.request(methods.client.elicitation.create, {
        mode: "form",
        sessionId: REF,
        toolCallId: "hidden-tool-1",
        message: "The runtime needs an answer",
        requestedSchema: {
          type: "object",
          properties: { q0: { type: "string", enum: ["Yes", "No"] } },
        },
        _meta: {
          [HGW_META_KEY]: {
            requestId: "question-1",
            questions: [
              {
                header: "Confirm",
                prompt: "Continue the interview?",
                options: [{ label: "Yes" }, { label: "No" }],
                multiple: false,
                custom: false,
              },
            ],
          },
        },
      })
    },
  }
}

function stubMatchMedia() {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(() => false),
  }))
}

function mount({
  inviteToken,
  ...options
}: GuestGatewayOptions & { inviteToken?: string } = {}) {
  stubMatchMedia()
  const gateway = createGuestGatewayAgent(options)
  vi.stubGlobal("WebSocket", pipedSockets(() => gateway.app).WebSocket)
  const fetcher = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url === `${BASE_PATH}/runtime`)
      return Response.json(guestRuntimeContext())
    if (url.endsWith(`/sessions/${REF}/attachments/stage`))
      return Response.json({
        stageId: "stage-1",
        attachments: [
          { type: "file", filename: "brief.txt", mimeType: "text/plain" },
        ],
      })
    return new Response(null, { status: 404 })
  })
  vi.stubGlobal("fetch", fetcher)
  render(<GuestAosSurface inviteToken={inviteToken ?? TOKEN} locale="en" />)
  return { gateway, fetcher }
}

describe("AOS guest browser composition", () => {
  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  it("uses the gateway-verified context rather than decoded invitation claims", async () => {
    const fetcher = vi.fn(async () => Response.json(guestRuntimeContext()))

    await expect(fetchGuestRuntimeContext(fetcher, TOKEN)).resolves.toEqual({
      agentId: AGENT_ID,
      conversationRef: REF,
      ui: {
        lang: "en",
        name: "Research brand",
        logoUrl: "https://example.test/brand.png",
        accent: "#2563eb",
        title: "Research assistant",
        message: "Welcome to the conversation.",
      },
      prefill: "Hello from the invitation",
    })
    expect(fetcher).toHaveBeenCalledWith(`${BASE_PATH}/runtime`, {
      credentials: "same-origin",
      headers: {
        accept: "application/json",
        authorization: `Bearer ${TOKEN}`,
      },
    })
  })

  it("redeems the invitation before it resumes the invited conversation", async () => {
    const { gateway } = mount()

    expect(await screen.findByText("Earlier guest answer")).toBeVisible()

    expect(gateway.calls).toEqual([
      "initialize",
      methods.agent.auth.login,
      methods.agent.session.resume,
    ])
    expect(screen.getByText("Research brand")).toBeVisible()
    expect(screen.getByRole("img", { name: "Research brand" })).toHaveAttribute(
      "src",
      "https://example.test/brand.png"
    )
    await waitFor(() =>
      expect(screen.getByRole("textbox")).toHaveValue(
        "Hello from the invitation"
      )
    )
    expect(document.documentElement).toHaveAttribute("lang", "en")
  })

  // The invited Session's own notice: its rejoin and its loss are the
  // notice hook's rules, and this is the one the guest listener reaches cheapest.
  it("tells the guest the invited Session is no longer available", async () => {
    mount({ gone: true })

    expect(
      await screen.findByText("This Session is no longer available.")
    ).toBeInTheDocument()
  })

  it("asks for a new invitation when the gateway refuses the token", async () => {
    const { gateway } = mount({ token: "another.token" })

    expect(
      await screen.findByText(
        "This invitation link is no longer active. Please ask the person who invited you to send a new one."
      )
    ).toBeInTheDocument()
    expect(gateway.calls).not.toContain(methods.agent.session.resume)
  })

  it("streams one guest turn without any execution detail", async () => {
    const user = userEvent.setup()
    const { gateway } = mount()
    await screen.findByText("Earlier guest answer")

    await user.type(
      await screen.findByRole("textbox"),
      "{Control>}a{/Control}Start the interview"
    )
    await user.keyboard("{Enter}")

    expect(await screen.findByText("Guest-visible answer")).toBeVisible()
    await waitFor(() => expect(gateway.prompts).toHaveLength(1))
    expect(gateway.prompts[0]).toMatchObject({
      sessionId: REF,
      prompt: [{ type: "text", text: "Start the interview" }],
    })
    // The invitation's first-turn instruction is applied by the gateway, so the
    // browser sends nothing beyond what the guest wrote.
    expect(gateway.prompts[0]?._meta).toMatchObject({ [HGW_META_KEY]: {} })
    // A guest-safe run carries no execution history, so the invited
    // conversation discloses neither reasoning nor a tool timeline.
    expect(
      screen.queryAllByRole("button", { name: /reasoning|tool call/iu })
    ).toEqual([])
  })

  it("answers a question in the composer even when its tool call never showed", async () => {
    const user = userEvent.setup()
    const { gateway } = mount()
    await screen.findByText("Earlier guest answer")

    const answered = gateway.askQuestion()

    expect(await screen.findByText("Continue the interview?")).toBeVisible()
    await user.click(screen.getByText("Yes"))
    await user.click(screen.getByRole("button", { name: "Send answer" }))

    await expect(answered).resolves.toMatchObject({
      action: "accept",
      content: { q0: "Yes" },
    })
    // The call the question names was dropped server-side, so none appears.
    expect(screen.queryAllByRole("button", { name: /tool call/iu })).toEqual([])
  })

  it("keeps operator notification surfaces out of the invited surface", async () => {
    const requestPermission = vi.fn()
    vi.stubGlobal(
      "Notification",
      Object.assign(vi.fn(), { permission: "default", requestPermission })
    )
    const register = vi.fn()
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: { register },
    })
    try {
      const { fetcher } = mount()
      await screen.findByText("Earlier guest answer")

      expect(screen.queryByText(en.activity.settings)).toBeNull()
      expect(screen.queryByText(en.activity.askTitle)).toBeNull()
      expect(requestPermission).not.toHaveBeenCalled()
      expect(register).not.toHaveBeenCalled()
      // An invited guest never subscribes this device to operator alerts.
      expect(
        fetcher.mock.calls.filter(([input]) => String(input).includes("/push"))
      ).toEqual([])
    } finally {
      Reflect.deleteProperty(navigator, "serviceWorker")
    }
  })

  /** Replaces whatever the composer holds with one guest turn. */
  async function sendTurn(
    user: ReturnType<typeof userEvent.setup>,
    text: string
  ) {
    await user.type(
      screen.getByRole("textbox", { name: "Message input" }),
      `{Control>}a{/Control}${text}`
    )
    await user.keyboard("{Enter}")
  }

  it("edits an earlier turn by rewinding the provider turn it replaces", async () => {
    const user = userEvent.setup()
    const { gateway } = mount({ rewind: true })
    await screen.findByText("Earlier guest answer")

    // An earlier turn shows its actions while the guest points at it, once
    // the invited Session reports it can rewind.
    await user.hover(screen.getByText("Earlier guest question"))
    await user.click(
      await screen.findByRole("button", { name: "Edit message" })
    )
    const editor = screen
      .getAllByRole("textbox")
      .find(
        (box) => (box as HTMLTextAreaElement).value === "Earlier guest question"
      )
    expect(editor).toBeDefined()
    await user.clear(editor!)
    await user.type(editor!, "A better question")
    await user.click(screen.getByRole("button", { name: "Update" }))

    await waitFor(() => expect(gateway.prompts).toHaveLength(1))
    expect(gateway.prompts[0]).toMatchObject({
      sessionId: REF,
      prompt: [{ type: "text", text: "A better question" }],
      _meta: { [HGW_META_KEY]: { rewindSourceId: "history-0" } },
    })
    expect(
      HgwPromptMetaSchema.safeParse(gateway.prompts[0]?._meta?.[HGW_META_KEY])
        .success
    ).toBe(true)
  })

  it("offers neither Edit nor Retry where the invited Session cannot rewind", async () => {
    const user = userEvent.setup()
    mount()
    // The Session's report arrives ahead of the history it replays.
    await screen.findByText("Earlier guest answer")

    await user.hover(screen.getByText("Earlier guest question"))
    expect(screen.getByRole("button", { name: "Copy" })).toBeVisible()
    expect(screen.queryByRole("button", { name: "Edit message" })).toBeNull()
    expect(screen.queryByRole("button", { name: "Retry response" })).toBeNull()
  })

  // The gateway shows a guest nothing of a child, so the guest listener acts for
  // none either: its subagent cards are never handed the child controls.
  it("gives a guest no control over a child Session that reaches it", async () => {
    const { gateway } = mount()
    await screen.findByText("Earlier guest answer")

    gateway.spawnChild()
    expect(await screen.findByText("Read the guest's notes")).toBeVisible()
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50))
    })
    expect(screen.queryByRole("button", { name: "Stop subagent" })).toBeNull()
    expect(screen.queryByRole("group", { name: "Run bash" })).toBeNull()
    expect(screen.queryByText("Read the archived notes too?")).toBeNull()
  })

  it("links a staged attachment batch from the guest prompt", async () => {
    const user = userEvent.setup()
    const { gateway, fetcher } = mount()
    await screen.findByText("Earlier guest answer")

    const composer = screen.getByRole("textbox", { name: "Message input" })
    fireEvent.paste(composer, {
      clipboardData: {
        files: [new File(["notes"], "brief.txt", { type: "text/plain" })],
      },
    })
    await screen.findByRole("button", { name: "Remove attachment" })
    await sendTurn(user, "Read the brief")

    await waitFor(() => expect(gateway.prompts).toHaveLength(1))
    expect(
      fetcher.mock.calls.some(([input]) =>
        String(input).endsWith(`/sessions/${REF}/attachments/stage`)
      )
    ).toBe(true)
    const meta = gateway.prompts[0]?._meta?.[HGW_META_KEY]
    expect(meta).toMatchObject({ attachmentStageId: "stage-1" })
    expect(HgwPromptMetaSchema.safeParse(meta).success).toBe(true)
  })

  it("steers the running turn when the invited Session allows steering", async () => {
    const user = userEvent.setup()
    const { gateway } = mount({ steering: true, holdRuns: true })
    await screen.findByText("Earlier guest answer")
    await sendTurn(user, "Start the interview")
    expect(await screen.findByText("Guest-visible answer")).toBeVisible()

    await user.type(
      screen.getByRole("textbox", { name: "Message input" }),
      "Focus on pricing"
    )
    await user.keyboard("{Control>}{Shift>}{Enter}{/Shift}{/Control}")

    await waitFor(() =>
      expect(gateway.steers).toEqual([
        {
          sessionId: REF,
          requestId: expect.any(String),
          text: "Focus on pricing",
        },
      ])
    )
    expect(HgwSteerRequestSchema.safeParse(gateway.steers[0]).success).toBe(
      true
    )
    expect(gateway.prompts).toHaveLength(1)
  })

  // The guest listener owns `/stop` alone; any other command is the guest's text,
  // which the gateway answers as it would any client's.
  it("stops the running turn on /stop and sends any other command as text", async () => {
    const user = userEvent.setup()
    const { gateway } = mount({ holdRuns: true })
    await screen.findByText("Earlier guest answer")
    await sendTurn(user, "Start the interview")
    expect(await screen.findByText("Guest-visible answer")).toBeVisible()

    // The trailing space closes the `/` menu, so Enter submits.
    await sendTurn(user, "/stop ")
    await waitFor(() =>
      expect(gateway.calls).toContain(methods.agent.session.cancel)
    )
    expect(gateway.prompts).toHaveLength(1)

    gateway.finishRun()
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /stop/iu })).toBeNull()
    )
    await sendTurn(user, "/resume pricing")
    await waitFor(() => expect(gateway.prompts).toHaveLength(2))
    expect(gateway.prompts[1]?.prompt).toEqual([
      { type: "text", text: "/resume pricing" },
    ])
  })

  it.each([
    [
      "while the Agent is idle, is the guest's own turn",
      false,
      "steers",
      true,
      ["append"],
    ],
    [
      "while it works, steers the running turn",
      true,
      "steers",
      true,
      ["steer"],
    ],
    [
      "is refused when the gateway refuses its steer",
      true,
      "refuses",
      false,
      ["steer"],
    ],
    ["is refused where the Session cannot steer", true, undefined, false, []],
  ] as const)(
    "a view's message %s",
    async (_case, running, steering, went, calls) => {
      const made: string[] = []
      const steer =
        steering &&
        (async (text: string) => {
          made.push("steer")
          expect(text).toBe('c1 · "pricing" — use 2026 prices')
          if (steering === "refuses") throw new Error("refused")
        })
      await expect(
        sendGuestAppMessage('c1 · "pricing" — use 2026 prices', {
          running,
          append: () => made.push("append"),
          steer,
        })
      ).resolves.toBe(went)
      expect(made).toEqual(calls)
    }
  )

  it("sends to wait, not steer, when the invited Session reports steering unavailable", async () => {
    const user = userEvent.setup()
    const { gateway } = mount({ holdRuns: true })
    await screen.findByText("Earlier guest answer")
    await sendTurn(user, "Start the interview")
    expect(await screen.findByText("Guest-visible answer")).toBeVisible()

    const composer = screen.getByRole("textbox", { name: "Message input" })
    await user.type(composer, "Focus on pricing")
    await user.keyboard("{Control>}{Shift>}{Enter}{/Shift}{/Control}")

    await waitFor(() => expect(gateway.prompts).toHaveLength(2))
    expect(gateway.prompts[1]?.prompt).toEqual([
      { type: "text", text: "Focus on pricing" },
    ])
    expect(gateway.steers).toEqual([])
    expect(composer).toHaveValue("")
  })

  it("fills an empty composer with the suggested turn once the run settles", async () => {
    const user = userEvent.setup()
    const { gateway } = mount({ holdRuns: true })
    await screen.findByText("Earlier guest answer")
    await sendTurn(user, "Start the interview")
    expect(await screen.findByText("Guest-visible answer")).toBeVisible()
    const composer = screen.getByRole("textbox", { name: "Message input" })

    gateway.suggestPrefill("What about pricing?")
    // A suggestion waits for the run it came from to settle.
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(composer).toHaveValue("")

    gateway.finishRun()
    await waitFor(() => expect(composer).toHaveValue("What about pricing?"))
  })

  it("never lets a suggested turn overwrite what the guest typed", async () => {
    const user = userEvent.setup()
    const { gateway } = mount({ holdRuns: true })
    await screen.findByText("Earlier guest answer")
    await sendTurn(user, "Start the interview")
    expect(await screen.findByText("Guest-visible answer")).toBeVisible()
    const composer = screen.getByRole("textbox", { name: "Message input" })
    await user.type(composer, "My own follow-up")

    gateway.suggestPrefill("What about pricing?")
    gateway.finishRun()

    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /stop/iu })).toBeNull()
    )
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(composer).toHaveValue("My own follow-up")
  })
})
