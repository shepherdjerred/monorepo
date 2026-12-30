import type {
  AnswerQuestionInput,
  PendingQuestion,
  QuestionItem,
} from "@shepherdjerred/iris-protocol/interactive";
import { HelpCircle, Loader2 } from "lucide-react";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  buildQuestionAnswers,
  dispatchQuestionShortcut,
  EMPTY_QUESTION_DRAFT,
  isQuestionDraftAnswered,
  selectSingleOption,
  toggleMultiOption,
  updateOtherText,
  type QuestionDraft,
  type QuestionShortcutContext,
} from "#src/features/chat/interactive/interactive-helpers.ts";
import { QuestionItemBlock } from "#src/features/chat/interactive/question-item-block.tsx";
import { useLatestRef } from "#src/sync/use-latest-ref.ts";

const EMPTY_DRAFTS: Readonly<Record<string, QuestionDraft>> = {};

function QuestionStepPills(props: {
  readonly questions: readonly QuestionItem[];
  readonly activeIndex: number;
  readonly drafts: Readonly<Record<string, QuestionDraft>>;
  readonly disabled: boolean;
  readonly onSelectStep: (idx: number) => void;
}) {
  const { questions, activeIndex, drafts, disabled, onSelectStep } = props;
  if (questions.length <= 1) return null;

  return (
    <nav
      className="iris-question-steps iris-ic-fixed"
      aria-label="Question steps"
    >
      {questions.map((item, idx) => {
        const answered = isQuestionDraftAnswered(item, drafts[item.id]);
        const isCurrent = idx === activeIndex;
        return (
          <button
            key={item.id}
            type="button"
            className="iris-question-step-pill"
            aria-current={isCurrent ? "step" : undefined}
            aria-label={`Question ${String(idx + 1)} of ${String(questions.length)}${answered ? ", answered" : ""}`}
            data-active={isCurrent ? "true" : "false"}
            data-answered={answered ? "true" : "false"}
            disabled={disabled}
            onClick={() => {
              onSelectStep(idx);
            }}
          >
            <span className="iris-ic-tabular">{String(idx + 1)}</span>
            {answered ? (
              <span className="iris-question-step-dot" aria-hidden="true" />
            ) : null}
          </button>
        );
      })}
    </nav>
  );
}

function QuestionCardFooter(props: {
  readonly optionCount: number;
  readonly activeIndex: number;
  readonly total: number;
  readonly canSubmit: boolean;
  readonly isPending: boolean;
  readonly onSkip: () => void;
  readonly onBack: () => void;
}) {
  const {
    optionCount,
    activeIndex,
    total,
    canSubmit,
    isPending,
    onSkip,
    onBack,
  } = props;
  const isLastStep = activeIndex >= total - 1;
  const enterLabel = isLastStep ? "Enter submit" : "Enter next";
  const hint =
    optionCount > 0
      ? `1–${String(Math.min(optionCount, 9))} select · ${enterLabel} · Esc skip`
      : `${enterLabel} · Esc skip`;

  return (
    <div className="iris-ic-footer iris-ic-row iris-ic-between">
      <span className="iris-question-shortcuts iris-ic-muted">{hint}</span>
      <div className="iris-ic-actions iris-ic-row">
        <button
          type="button"
          className="iris-btn iris-btn-ghost iris-btn-sm"
          disabled={isPending}
          onClick={onSkip}
        >
          Skip
        </button>
        {total > 1 && activeIndex > 0 ? (
          <button
            type="button"
            className="iris-btn iris-btn-ghost iris-btn-sm"
            disabled={isPending}
            onClick={onBack}
          >
            Back
          </button>
        ) : null}
        {isLastStep ? (
          <button
            type="submit"
            className="iris-btn iris-btn-primary iris-btn-sm"
            disabled={isPending || !canSubmit}
          >
            {isPending ? (
              <>
                <Loader2 size={13} className="iris-spin" aria-hidden="true" />
                Sending…
              </>
            ) : (
              "Submit"
            )}
          </button>
        ) : (
          <button
            type="submit"
            className="iris-btn iris-btn-primary iris-btn-sm"
            disabled={isPending}
          >
            Next
          </button>
        )}
      </div>
    </div>
  );
}

function useQuestionKeyboard(opts: QuestionShortcutContext) {
  const latestRef = useLatestRef(opts);
  useEffect(() => {
    if (typeof globalThis.addEventListener !== "function") return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      dispatchQuestionShortcut(event, latestRef.current);
    };
    globalThis.addEventListener("keydown", onKeyDown);
    return () => {
      globalThis.removeEventListener("keydown", onKeyDown);
    };
  }, [latestRef]);
}

export type QuestionCardProps = {
  readonly sessionId: string;
  readonly question: PendingQuestion;
  readonly onAnswer: (input: AnswerQuestionInput) => void;
  readonly isPending?: boolean;
};

export function QuestionCard(props: QuestionCardProps) {
  const { sessionId, question, onAnswer, isPending = false } = props;
  const titleId = useId();
  const promptRef = useRef<HTMLLegendElement>(null);
  const [draftState, setDraftState] = useState<{
    readonly questionId: string;
    readonly drafts: Readonly<Record<string, QuestionDraft>>;
    readonly activeIndex: number;
  }>({ questionId: question.id, drafts: {}, activeIndex: 0 });

  const drafts =
    draftState.questionId === question.id ? draftState.drafts : EMPTY_DRAFTS;
  const total = question.questions.length;
  const activeIndex =
    draftState.questionId === question.id
      ? Math.min(draftState.activeIndex, Math.max(0, total - 1))
      : 0;
  const currentItem = question.questions[activeIndex];
  const isLastStep = activeIndex >= total - 1;

  const updateDraft = useCallback(
    (
      itemId: string,
      updater: (prev: QuestionDraft | undefined) => QuestionDraft,
    ) => {
      setDraftState((prev) => {
        const same = prev.questionId === question.id;
        const base = same ? prev.drafts : {};
        return {
          questionId: question.id,
          activeIndex: same ? prev.activeIndex : 0,
          drafts: { ...base, [itemId]: updater(base[itemId]) },
        };
      });
    },
    [question.id],
  );

  const goToStep = useCallback(
    (nextIdx: number) => {
      const clamped = Math.max(0, Math.min(total - 1, nextIdx));
      setDraftState((prev) => ({
        questionId: question.id,
        drafts: prev.questionId === question.id ? prev.drafts : {},
        activeIndex: clamped,
      }));
      if (typeof globalThis.queueMicrotask === "function") {
        globalThis.queueMicrotask(() => {
          promptRef.current?.focus();
        });
      }
    },
    [question.id, total],
  );

  const handleSkip = useCallback(() => {
    if (isPending) return;
    onAnswer({
      sessionId,
      questionId: question.id,
      skipped: true,
      answers: [],
    });
  }, [isPending, onAnswer, question.id, sessionId]);

  const canSubmit = useMemo(
    () =>
      question.questions.every((item) =>
        isQuestionDraftAnswered(item, drafts[item.id]),
      ),
    [question.questions, drafts],
  );

  const isCurrentAnswered =
    currentItem !== undefined &&
    isQuestionDraftAnswered(currentItem, drafts[currentItem.id]);

  const submitAnswers = useCallback(() => {
    if (isPending || !canSubmit) return;
    onAnswer({
      sessionId,
      questionId: question.id,
      skipped: false,
      answers: [...buildQuestionAnswers(question.questions, drafts)],
    });
  }, [canSubmit, drafts, isPending, onAnswer, question, sessionId]);

  const pickOption = useCallback(
    (item: QuestionItem, optionId: string) => {
      updateDraft(item.id, (prev) =>
        item.multiSelect
          ? toggleMultiOption(prev, optionId)
          : selectSingleOption(prev, optionId),
      );
    },
    [updateDraft],
  );

  useQuestionKeyboard({
    currentItem,
    isPending,
    isLastStep,
    isCurrentAnswered,
    canSubmit,
    onSkip: handleSkip,
    onAdvance: () => {
      goToStep(activeIndex + 1);
    },
    onSubmit: submitAnswers,
    onPickOption: pickOption,
  });

  return (
    <form
      className="iris-question-card iris-ic-col iris-ic-card"
      aria-labelledby={titleId}
      onSubmit={(event) => {
        event.preventDefault();
        if (isLastStep) submitAnswers();
        else goToStep(activeIndex + 1);
      }}
    >
      <div className="iris-ic-row iris-ic-between">
        <div className="iris-ic-row">
          <HelpCircle
            size={15}
            className="iris-ic-fixed"
            data-ic-tone="accent"
            aria-hidden="true"
          />
          <h3 id={titleId} className="iris-ic-card-title">
            {question.title ?? "Iris needs your input"}
          </h3>
        </div>
        <QuestionStepPills
          questions={question.questions}
          activeIndex={activeIndex}
          drafts={drafts}
          disabled={isPending}
          onSelectStep={goToStep}
        />
      </div>

      {currentItem === undefined ? null : (
        <QuestionItemBlock
          key={currentItem.id}
          item={currentItem}
          index={activeIndex}
          total={total}
          draft={drafts[currentItem.id] ?? EMPTY_QUESTION_DRAFT}
          isLastStep={isLastStep}
          disabled={isPending}
          promptRef={promptRef}
          onPickOption={(optionId) => {
            pickOption(currentItem, optionId);
          }}
          onChangeOther={(text) => {
            updateDraft(currentItem.id, (prev) =>
              updateOtherText(currentItem, prev, text),
            );
          }}
        />
      )}

      <QuestionCardFooter
        optionCount={currentItem?.options.length ?? 0}
        activeIndex={activeIndex}
        total={total}
        canSubmit={canSubmit}
        isPending={isPending}
        onSkip={handleSkip}
        onBack={() => {
          goToStep(activeIndex - 1);
        }}
      />
    </form>
  );
}
