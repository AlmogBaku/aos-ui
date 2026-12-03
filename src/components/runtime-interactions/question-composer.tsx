"use client"

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from "react"

import {
  OptionList,
  ToolChrome,
  ToolUiLocaleProvider,
} from "@/components/tool-ui"
import type { RichToolState } from "@/components/tool-ui"
import { Button } from "@/components/ui/button"
import type { Locale } from "@/lib/i18n/config"
import type {
  RuntimeInteractionAdapter,
  RuntimeQuestionRequest,
} from "@/runtime-adapters/contracts"

type QuestionCopy = {
  questionsLabel: string
  /** The label for a question the provider gave no short label of its own. */
  questionLabel: (index: number, count: number) => string
  answerFor: (header: string) => string
  otherAnswerFor: (header: string) => string
  typeAnswer: string
  other: string
  customPlaceholder: string
  send: string
  sending: string
  discard: string
  discarding: string
  back: string
  next: string
  retry: string
  replyFailed: string
  rejectFailed: string
  expired: string
  dismiss: string
}

const questionCopy: Record<Locale, QuestionCopy> = {
  en: {
    questionsLabel: "Questions",
    questionLabel: (index: number, count: number) =>
      count === 1 ? "Question" : `Question ${index + 1}`,
    answerFor: (header: string) => `Your answer for ${header}`,
    otherAnswerFor: (header: string) => `Other answer for ${header}`,
    typeAnswer: "Type an answer",
    other: "Other (type your answer)",
    customPlaceholder: "Type your answer…",
    send: "Send answer",
    sending: "Sending…",
    discard: "Discard",
    discarding: "Discarding…",
    back: "Back",
    next: "Next",
    retry: "Try again",
    replyFailed: "Your answer could not be sent.",
    rejectFailed: "The request could not be discarded.",
    expired: "This question expired before an answer was recorded.",
    dismiss: "Dismiss",
  },
  he: {
    questionsLabel: "שאלות",
    questionLabel: (index: number, count: number) =>
      count === 1 ? "שאלה" : `שאלה ${index + 1}`,
    answerFor: (header: string) => `התשובה שלך עבור ${header}`,
    otherAnswerFor: (header: string) => `תשובה אחרת עבור ${header}`,
    typeAnswer: "הקלדת תשובה",
    other: "אחר (הקלידו תשובה)",
    customPlaceholder: "אפשר להקליד תשובה…",
    send: "שליחת תשובה",
    sending: "שולח…",
    discard: "ביטול",
    discarding: "מבטל…",
    back: "חזרה",
    next: "הבא",
    retry: "ניסיון חוזר",
    replyFailed: "לא ניתן לשלוח את התשובה.",
    rejectFailed: "לא ניתן לבטל את הבקשה.",
    expired: "תוקף השאלה פג לפני שנשמרה תשובה.",
    dismiss: "סגירה",
  },
}

type AnswerDraft = {
  selected: readonly { id: string; value: string }[]
  custom: string
  customActive: boolean
}

/** What the operator has filled in on one request, and the question shown. */
type KeptAnswers = {
  readonly drafts: readonly AnswerDraft[]
  readonly questionIndex: number
}

/**
 * Answers started on a request, per interaction adapter. Opening another
 * Session unmounts the form, so they wait here until it mounts again, and go
 * once the request is answered or discarded.
 */
const keptAnswers = new WeakMap<object, Map<string, KeptAnswers>>()

function keepAnswers(
  interactions: object,
  key: string,
  answers: KeptAnswers | undefined
) {
  let kept = keptAnswers.get(interactions)
  if (!kept) {
    kept = new Map()
    keptAnswers.set(interactions, kept)
  }
  if (answers) kept.set(key, answers)
  else kept.delete(key)
}

export function RuntimeQuestionComposer({
  locale,
  request,
  interactions,
  expired,
  recovered,
  onDismissExpired,
  onResponsePending,
  onResolved,
}: {
  locale: Locale
  request: RuntimeQuestionRequest
  interactions: Pick<RuntimeInteractionAdapter, "respond" | "reject">
  expired?: boolean
  recovered?: boolean
  onDismissExpired: () => void
  onResponsePending: (request: RuntimeQuestionRequest, pending: boolean) => void
  onResolved: (request: RuntimeQuestionRequest) => void
}) {
  const copy = questionCopy[locale]
  const keptKey = `${request.sessionId}:${request.requestId}`
  const [drafts, setDrafts] = useState<readonly AnswerDraft[]>(
    () =>
      keptAnswers.get(interactions)?.get(keptKey)?.drafts ??
      request.questions.map(() => ({
        selected: [],
        custom: "",
        customActive: false,
      }))
  )
  const [questionIndex, setQuestionIndex] = useState(
    () => keptAnswers.get(interactions)?.get(keptKey)?.questionIndex ?? 0
  )
  const [phase, setPhase] = useState<
    "pending" | "submitting" | "rejecting" | "answered" | "failed"
  >("pending")

  useEffect(() => {
    if (phase !== "answered")
      keepAnswers(interactions, keptKey, { drafts, questionIndex })
  }, [drafts, interactions, keptKey, phase, questionIndex])
  const [failedAction, setFailedAction] = useState<"reply" | "reject">("reply")
  const inFlight = useRef(false)
  const questionPanelRef = useRef<HTMLDivElement>(null)
  const focusAfterNavigation = useRef<number | null>(null)
  const focusAfterCustomActivation = useRef<number | null>(null)

  useEffect(() => {
    if (questionPanelRef.current) questionPanelRef.current.scrollTop = 0
  }, [questionIndex])

  const focusAnswerControl = useCallback(
    (index: number) => {
      const panel = document.getElementById(
        `${request.requestId}-panel-${index}`
      )
      const control = panel?.querySelector<HTMLElement>(
        '[role="option"], input, [data-question-custom-trigger]'
      )
      control?.focus()
    },
    [request.requestId]
  )

  useEffect(() => {
    if (focusAfterNavigation.current !== questionIndex) return
    focusAfterNavigation.current = null
    focusAnswerControl(questionIndex)
  }, [focusAnswerControl, questionIndex])

  const answers = drafts.map(({ selected, custom, customActive }) => [
    ...selected.map((option) => option.value),
    ...(customActive && custom.trim() ? [custom.trim()] : []),
  ])
  const activeQuestion = request.questions[questionIndex]
  const activeDraft = drafts[questionIndex]
  /** A provider's own short label, or this question's place in the batch. */
  const headerAt = (index: number) =>
    request.questions[index]?.header ??
    copy.questionLabel(index, request.questions.length)
  const isLastQuestion = questionIndex === request.questions.length - 1

  useEffect(() => {
    if (
      focusAfterCustomActivation.current !== questionIndex ||
      !activeDraft?.customActive
    ) {
      return
    }
    focusAfterCustomActivation.current = null
    document
      .getElementById(`${request.requestId}-custom-${questionIndex}`)
      ?.focus()
  }, [activeDraft?.customActive, questionIndex, request.requestId])

  function selectOptions(index: number, selected: AnswerDraft["selected"]) {
    setDrafts((current) =>
      current.map((draft, draftIndex) => {
        if (draftIndex !== index) return draft
        return {
          selected,
          custom: draft.custom,
          customActive: activeQuestion?.multiple ? draft.customActive : false,
        }
      })
    )
  }

  function activateCustom(index: number) {
    focusAfterCustomActivation.current = index
    setDrafts((current) =>
      current.map((draft, draftIndex) => {
        if (draftIndex !== index) return draft
        return {
          selected: activeQuestion?.multiple ? draft.selected : [],
          custom: draft.custom,
          customActive: true,
        }
      })
    )
  }

  function writeCustom(index: number, value: string) {
    setDrafts((current) =>
      current.map((draft, draftIndex) =>
        draftIndex === index
          ? { selected: draft.selected, custom: value, customActive: true }
          : draft
      )
    )
  }

  function finishCustom(index: number) {
    setDrafts((current) =>
      current.map((draft, draftIndex) =>
        draftIndex === index && !draft.custom.trim()
          ? { ...draft, customActive: false }
          : draft
      )
    )
  }

  function goToQuestion(nextIndex: number, focusAnswer = false) {
    const boundedIndex = Math.max(
      0,
      Math.min(request.questions.length - 1, nextIndex)
    )
    if (focusAnswer) focusAfterNavigation.current = boundedIndex
    setQuestionIndex(boundedIndex)
  }

  async function respond(action: "reply" | "reject") {
    if (expired || recovered || inFlight.current) return

    inFlight.current = true
    onResponsePending(request, true)
    setFailedAction(action)
    setPhase(action === "reply" ? "submitting" : "rejecting")
    try {
      if (action === "reply") {
        await interactions.respond(request, { kind: "question", answers })
      } else {
        await interactions.reject(request)
      }
      onResponsePending(request, false)
      keepAnswers(interactions, keptKey, undefined)
      setPhase("answered")
      onResolved(request)
    } catch {
      inFlight.current = false
      onResponsePending(request, false)
      setPhase("failed")
    }
  }

  const busy = phase === "submitting" || phase === "rejecting"
  const toolState: RichToolState = {
    phase:
      expired || recovered
        ? "expired"
        : phase === "rejecting" || phase === "submitting"
          ? "submitting"
          : phase,
    label: "",
    canRespond: !expired && !recovered && !busy && phase !== "answered",
  }

  const optionEntries = (activeQuestion?.options ?? []).map(
    (option, index) => ({
      id: `${request.requestId}-${questionIndex}-${index}`,
      label: option.label,
      value: option.value ?? option.label,
      description: option.description,
      disabled: busy || Boolean(recovered),
    })
  )
  const customAllowed = activeQuestion ? activeQuestion.custom !== false : false
  // The native contract appends an "Other" row to the offered choices, so free
  // text stays a valid answer even when the provider listed options.
  const offersOther = customAllowed && optionEntries.length > 0
  const hasAnswer = answers.some((answer) => answer.length > 0)
  const sendAction =
    phase === "failed" ? "retry" : isLastQuestion ? "send" : "next"
  const optionById = new Map(optionEntries.map((option) => [option.id, option]))

  function handleTabKeyDown(
    event: KeyboardEvent<HTMLButtonElement>,
    tabIndex: number
  ) {
    const lastIndex = request.questions.length - 1
    const direction = locale === "he" ? -1 : 1
    const nextIndex =
      event.key === "ArrowRight"
        ? (tabIndex + direction + request.questions.length) %
          request.questions.length
        : event.key === "ArrowLeft"
          ? (tabIndex - direction + request.questions.length) %
            request.questions.length
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? lastIndex
              : null

    if (nextIndex == null) return
    event.preventDefault()
    goToQuestion(nextIndex)
    document.getElementById(`${request.requestId}-tab-${nextIndex}`)?.focus()
  }

  return (
    <section
      aria-label={copy.questionsLabel}
      className="w-full"
      data-slot="question-composer"
    >
      <ToolUiLocaleProvider locale={locale}>
        <ToolChrome
          title={copy.questionsLabel}
          state={toolState}
          showHeader={false}
        >
          {expired ? (
            <div className="flex flex-col items-start gap-3">
              <p className="text-sm text-muted-foreground" role="status">
                {copy.expired}
              </p>
              <Button
                type="button"
                variant="outline"
                onClick={onDismissExpired}
              >
                {copy.dismiss}
              </Button>
            </div>
          ) : (
            <form
              className="flex max-h-[min(28rem,calc(100dvh-16rem))] min-h-0 flex-col gap-4"
              onKeyDown={(event) => {
                if (event.key !== "Escape") return
                event.preventDefault()
                event.stopPropagation()
              }}
              onSubmit={(event) => {
                event.preventDefault()
                if (phase === "failed") {
                  void respond(failedAction)
                  return
                }
                if (!isLastQuestion) {
                  goToQuestion(questionIndex + 1, true)
                  return
                }
                void respond("reply")
              }}
            >
              {request.questions.length > 1 ? (
                <div
                  aria-label={copy.questionsLabel}
                  className="flex w-full gap-1 overflow-x-auto rounded-lg bg-muted/50 p-1"
                  role="tablist"
                >
                  {request.questions.map((question, index) => {
                    const selected = index === questionIndex
                    const answered = Boolean(answers[index]?.length)
                    return (
                      <button
                        key={`${request.requestId}-tab-${index}`}
                        id={`${request.requestId}-tab-${index}`}
                        type="button"
                        role="tab"
                        aria-controls={`${request.requestId}-panel-${index}`}
                        aria-selected={selected}
                        data-answered={answered ? "true" : "false"}
                        disabled={busy}
                        tabIndex={selected ? 0 : -1}
                        className="flex min-h-8 shrink-0 items-center gap-2 rounded-md px-2.5 text-xs font-medium text-muted-foreground transition-colors outline-none hover:bg-background/70 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 aria-selected:bg-background aria-selected:text-foreground aria-selected:shadow-xs"
                        onClick={() => goToQuestion(index)}
                        onKeyDown={(event) => handleTabKeyDown(event, index)}
                      >
                        <span
                          aria-hidden="true"
                          className="flex size-4 items-center justify-center rounded-full border border-current text-[10px] tabular-nums data-[answered=true]:bg-primary data-[answered=true]:text-primary-foreground"
                          data-answered={answered ? "true" : "false"}
                        >
                          {index + 1}
                        </span>
                        <bdi dir="auto">{headerAt(index)}</bdi>
                      </button>
                    )
                  })}
                </div>
              ) : null}

              <div
                ref={questionPanelRef}
                className="min-h-0 space-y-4 overflow-y-auto pe-1"
                data-slot="question-carousel-panel"
              >
                {activeQuestion && activeDraft ? (
                  <fieldset
                    id={`${request.requestId}-panel-${questionIndex}`}
                    className="space-y-3"
                    role={request.questions.length > 1 ? "tabpanel" : undefined}
                    aria-labelledby={
                      request.questions.length > 1
                        ? `${request.requestId}-tab-${questionIndex}`
                        : undefined
                    }
                  >
                    <legend className="space-y-1">
                      {request.questions.length === 1 ? (
                        <span className="block text-xs font-medium tracking-wide text-muted-foreground">
                          <bdi dir="auto">{headerAt(questionIndex)}</bdi>
                        </span>
                      ) : null}
                      <span className="block text-sm font-medium" dir="auto">
                        {activeQuestion.prompt}
                      </span>
                    </legend>

                    {optionEntries.length > 0 || customAllowed ? (
                      <div
                        className="overflow-hidden rounded-xl border bg-card"
                        data-slot="question-answer-block"
                      >
                        {optionEntries.length > 0 ? (
                          <OptionList
                            id={`${request.requestId}-${questionIndex}`}
                            ariaLabel={headerAt(questionIndex)}
                            options={optionEntries}
                            selectionMode={
                              activeQuestion.multiple ? "multi" : "single"
                            }
                            value={
                              activeQuestion.multiple
                                ? activeDraft.selected.map(
                                    (option) => option.id
                                  )
                                : (activeDraft.selected[0]?.id ?? null)
                            }
                            onChange={(value) => {
                              const selectedIds =
                                value == null
                                  ? []
                                  : typeof value === "string"
                                    ? [value]
                                    : value
                              selectOptions(
                                questionIndex,
                                selectedIds.flatMap((id) => {
                                  const option = optionById.get(id)
                                  return option
                                    ? [{ id, value: option.value }]
                                    : []
                                })
                              )
                            }}
                            actions={[]}
                            className="max-w-none min-w-0 gap-0 [&>[role=listbox]]:rounded-none [&>[role=listbox]]:border-0 [&>[role=listbox]]:bg-transparent [&>[role=listbox]]:shadow-none"
                          />
                        ) : null}
                        {customAllowed ? (
                          <div
                            className={
                              optionEntries.length > 0 ? "border-t" : undefined
                            }
                          >
                            {activeDraft.customActive ? (
                              <input
                                aria-label={
                                  offersOther
                                    ? copy.otherAnswerFor(
                                        headerAt(questionIndex)
                                      )
                                    : copy.answerFor(headerAt(questionIndex))
                                }
                                id={`${request.requestId}-custom-${questionIndex}`}
                                type="text"
                                className="min-h-[50px] w-full bg-transparent ps-11 pe-4 text-base font-medium text-foreground outline-none placeholder:font-normal placeholder:text-muted-foreground disabled:pointer-events-none disabled:opacity-50 sm:text-sm"
                                dir="auto"
                                disabled={busy || recovered}
                                value={activeDraft.custom}
                                placeholder={copy.customPlaceholder}
                                onBlur={() => finishCustom(questionIndex)}
                                onChange={(event) =>
                                  writeCustom(
                                    questionIndex,
                                    event.currentTarget.value
                                  )
                                }
                                onKeyDown={(event) => {
                                  if (event.key !== "Enter") return
                                  if (
                                    event.repeat ||
                                    event.nativeEvent.isComposing ||
                                    event.nativeEvent.keyCode === 229
                                  ) {
                                    return
                                  }
                                  event.preventDefault()
                                  event.stopPropagation()
                                  event.currentTarget.blur()
                                  document
                                    .getElementById(
                                      `${request.requestId}-${sendAction}`
                                    )
                                    ?.focus()
                                }}
                              />
                            ) : (
                              <button
                                type="button"
                                data-question-custom-trigger
                                className="flex min-h-[50px] w-full items-center bg-transparent ps-11 pe-4 text-start text-base font-normal text-muted-foreground transition-colors outline-none hover:bg-primary/5 hover:text-foreground focus-visible:bg-primary/5 focus-visible:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:pointer-events-none disabled:opacity-50 sm:text-sm"
                                disabled={busy || recovered}
                                onClick={() => activateCustom(questionIndex)}
                              >
                                <span dir="auto">
                                  {offersOther ? copy.other : copy.typeAnswer}
                                </span>
                              </button>
                            )}
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                  </fieldset>
                ) : null}
              </div>

              {phase === "failed" ? (
                <p className="text-sm text-destructive" role="alert">
                  {failedAction === "reply"
                    ? copy.replyFailed
                    : copy.rejectFailed}
                </p>
              ) : null}

              {!recovered ? (
                <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-4">
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => void respond("reject")}
                  >
                    {phase === "rejecting" ? copy.discarding : copy.discard}
                  </Button>
                  <div className="flex items-center gap-2">
                    {request.questions.length > 1 ? (
                      <Button
                        type="button"
                        variant="outline"
                        disabled={busy || questionIndex === 0}
                        id={`${request.requestId}-back`}
                        onClick={() => goToQuestion(questionIndex - 1, true)}
                      >
                        {copy.back}
                      </Button>
                    ) : null}
                    <Button
                      id={`${request.requestId}-${sendAction}`}
                      type="submit"
                      disabled={busy || (sendAction === "send" && !hasAnswer)}
                    >
                      {phase === "submitting"
                        ? copy.sending
                        : sendAction === "retry"
                          ? copy.retry
                          : sendAction === "send"
                            ? copy.send
                            : copy.next}
                    </Button>
                  </div>
                </div>
              ) : null}
            </form>
          )}
        </ToolChrome>
      </ToolUiLocaleProvider>
    </section>
  )
}
