import type {
  PlanEditedStep,
  PlanStep,
  RespondPlanInput,
  SessionPlan,
} from "@shepherdjerred/iris-protocol/interactive";
import { Check, ListChecks, Loader2, Pencil } from "lucide-react";
import { useId, useMemo, useRef, useState } from "react";
import {
  buildPlanRespondPayload,
  MAX_PLAN_STEPS,
} from "#src/features/chat/interactive/interactive-helpers.ts";
import { PlanApprovalEditor } from "#src/features/chat/interactive/plan-approval-editor.tsx";

function PlanReviewReadList(props: {
  readonly draftSteps: readonly PlanEditedStep[];
  readonly originalSteps: readonly PlanStep[];
}) {
  const { draftSteps, originalSteps } = props;
  const noteById = useMemo(() => {
    const map = new Map<string, string>();
    for (const step of originalSteps) {
      if (step.note !== undefined && step.note !== "") {
        map.set(step.id, step.note);
      }
    }
    return map;
  }, [originalSteps]);

  return (
    <ol className="iris-plan-steps iris-ic-col" role="list">
      {draftSteps.map((step, idx) => {
        const note = noteById.get(step.id);
        return (
          <li key={step.id} className="iris-plan-review-row iris-ic-row">
            <span
              className="iris-plan-review-index iris-ic-fixed iris-ic-tabular"
              aria-hidden="true"
            >
              {String(idx + 1)}
            </span>
            <div className="iris-ic-grow">
              <span className="iris-plan-review-step-title">{step.title}</span>
              {note === undefined ? null : (
                <p className="iris-ic-muted">{note}</p>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

export type PlanReviewCardProps = {
  readonly sessionId: string;
  readonly plan: SessionPlan;
  readonly onRespond: (input: RespondPlanInput) => void;
  readonly isPending?: boolean;
};

export function PlanReviewCard(props: PlanReviewCardProps) {
  const { sessionId, plan, onRespond, isPending = false } = props;
  const titleId = useId();
  const customStepSeqRef = useRef(0);
  const versionKey = `${plan.id}\0${plan.updatedAt}`;

  const [state, setState] = useState<{
    readonly versionKey: string;
    readonly editing: boolean;
    readonly steps: readonly PlanEditedStep[];
    readonly comment: string;
  }>(() => ({
    versionKey,
    editing: false,
    steps: plan.steps.map(({ id, title }) => ({ id, title })),
    comment: "",
  }));

  const isCurrent = state.versionKey === versionKey;
  const editing = isCurrent ? state.editing : false;
  const draftSteps = isCurrent
    ? state.steps
    : plan.steps.map(({ id, title }) => ({ id, title }));
  const comment = isCurrent ? state.comment : "";
  const allStepsNonEmpty =
    draftSteps.length > 0 && draftSteps.every((s) => s.title.trim() !== "");

  const updateDraftSteps = (
    updater: (prev: readonly PlanEditedStep[]) => readonly PlanEditedStep[],
  ) => {
    setState((prev) => {
      const same = prev.versionKey === versionKey;
      const base = same
        ? prev.steps
        : plan.steps.map(({ id, title }) => ({ id, title }));
      return {
        versionKey,
        editing: same ? prev.editing : true,
        steps: updater(base),
        comment: same ? prev.comment : "",
      };
    });
  };

  const submitAction = (action: "approve" | "reject") => {
    if (isPending) return;
    if (action === "approve" && !allStepsNonEmpty) return;
    onRespond(
      buildPlanRespondPayload({
        sessionId,
        plan,
        action,
        draftSteps,
        comment,
      }),
    );
  };

  return (
    <div
      className="iris-plan-review-card iris-ic-col iris-ic-card"
      role="region"
      aria-labelledby={titleId}
    >
      <div className="iris-ic-row iris-ic-between">
        <div className="iris-ic-row iris-ic-grow">
          <ListChecks
            size={16}
            className="iris-ic-fixed"
            data-ic-tone="accent"
            aria-hidden="true"
          />
          <h3 id={titleId} className="iris-ic-card-title">
            {plan.title}
          </h3>
          <span className="iris-pill iris-ic-pill is-review-quiet iris-ic-fixed">
            Plan review
          </span>
        </div>
        <button
          type="button"
          className="iris-btn iris-btn-ghost iris-btn-sm iris-plan-edit-toggle"
          aria-pressed={editing}
          disabled={isPending}
          onClick={() => {
            setState((prev) => {
              const same = prev.versionKey === versionKey;
              return {
                versionKey,
                editing: same ? !prev.editing : true,
                steps: same
                  ? prev.steps
                  : plan.steps.map(({ id, title }) => ({ id, title })),
                comment: same ? prev.comment : "",
              };
            });
          }}
        >
          {editing ? (
            <>
              <Check size={12} aria-hidden="true" />
              <span>Done editing</span>
            </>
          ) : (
            <>
              <Pencil size={12} aria-hidden="true" />
              <span>Edit steps</span>
            </>
          )}
        </button>
      </div>

      {plan.summary !== undefined && plan.summary !== "" ? (
        <p className="iris-plan-summary">{plan.summary}</p>
      ) : null}

      <div className="iris-plan-review-scroll">
        {editing ? (
          <PlanApprovalEditor
            draftSteps={draftSteps}
            isPending={isPending}
            onUpdateStepTitle={(stepId, title) => {
              updateDraftSteps((steps) =>
                steps.map((s) => (s.id === stepId ? { ...s, title } : s)),
              );
            }}
            onRemoveStep={(stepId) => {
              updateDraftSteps((steps) =>
                steps.length <= 1
                  ? steps
                  : steps.filter((s) => s.id !== stepId),
              );
            }}
            onAddStep={() => {
              customStepSeqRef.current += 1;
              const newId = `step-added-${String(customStepSeqRef.current)}`;
              updateDraftSteps((steps) =>
                steps.length >= MAX_PLAN_STEPS
                  ? steps
                  : [...steps, { id: newId, title: "" }],
              );
            }}
          />
        ) : (
          <PlanReviewReadList
            draftSteps={draftSteps}
            originalSteps={plan.steps}
          />
        )}
      </div>

      <div className="iris-ic-footer iris-ic-row iris-ic-between">
        <input
          type="text"
          className="iris-ic-input iris-plan-note-input iris-ic-grow"
          aria-label="Add a note or tweak (optional)"
          placeholder="Add a note or tweak (optional)…"
          value={comment}
          maxLength={1000}
          disabled={isPending}
          onChange={(event) => {
            const nextComment = event.target.value;
            setState((prev) => ({
              versionKey,
              editing: prev.versionKey === versionKey ? prev.editing : false,
              steps:
                prev.versionKey === versionKey
                  ? prev.steps
                  : plan.steps.map(({ id, title }) => ({ id, title })),
              comment: nextComment,
            }));
          }}
        />
        <div className="iris-ic-actions iris-ic-row">
          <button
            type="button"
            className="iris-btn iris-btn-ghost iris-btn-sm"
            disabled={isPending}
            onClick={() => {
              submitAction("reject");
            }}
          >
            Request changes
          </button>
          <button
            type="button"
            className="iris-btn iris-btn-primary iris-btn-sm"
            disabled={isPending || !allStepsNonEmpty}
            onClick={() => {
              submitAction("approve");
            }}
          >
            {isPending ? (
              <>
                <Loader2 size={13} className="iris-spin" aria-hidden="true" />
                Saving…
              </>
            ) : (
              "Approve & run"
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
