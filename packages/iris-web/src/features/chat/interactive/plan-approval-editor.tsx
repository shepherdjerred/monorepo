import type { PlanEditedStep } from "@shepherdjerred/iris-protocol/interactive";
import { Plus, X } from "lucide-react";
import { useId } from "react";
import { MAX_PLAN_STEPS } from "#src/features/chat/interactive/interactive-helpers.ts";

export type PlanApprovalEditorProps = {
  readonly draftSteps: readonly PlanEditedStep[];
  readonly isPending: boolean;
  readonly onUpdateStepTitle: (stepId: string, title: string) => void;
  readonly onRemoveStep: (stepId: string) => void;
  readonly onAddStep: () => void;
};

export function PlanApprovalEditor(props: PlanApprovalEditorProps) {
  const { draftSteps, isPending } = props;
  const listIdPrefix = useId();

  return (
    <div className="iris-ic-col">
      <ol className="iris-plan-steps iris-ic-col" role="list">
        {draftSteps.map((step, idx) => {
          const inputId = `${listIdPrefix}-step-${step.id}`;
          return (
            <li key={step.id} className="iris-plan-edit-row iris-ic-row">
              <span
                className="iris-plan-review-index iris-ic-fixed iris-ic-tabular"
                aria-hidden="true"
              >
                {String(idx + 1)}
              </span>
              <label htmlFor={inputId} className="visually-hidden">
                Step {String(idx + 1)} title
              </label>
              <input
                id={inputId}
                type="text"
                className="iris-ic-input iris-plan-inline-input iris-ic-grow"
                value={step.title}
                maxLength={200}
                placeholder="Describe this step…"
                disabled={isPending}
                onChange={(event) => {
                  props.onUpdateStepTitle(step.id, event.target.value);
                }}
              />
              {draftSteps.length > 1 ? (
                <button
                  type="button"
                  className="iris-icon-btn iris-plan-step-remove iris-ic-fixed"
                  aria-label={`Remove step ${String(idx + 1)}`}
                  data-iris-tooltip="Remove step"
                  disabled={isPending}
                  onClick={() => {
                    props.onRemoveStep(step.id);
                  }}
                >
                  <X size={13} aria-hidden="true" />
                </button>
              ) : null}
            </li>
          );
        })}
      </ol>

      <button
        type="button"
        className="iris-quiet-btn iris-plan-add-step"
        disabled={isPending || draftSteps.length >= MAX_PLAN_STEPS}
        onClick={props.onAddStep}
      >
        <Plus size={13} aria-hidden="true" />
        <span>Add step</span>
      </button>
    </div>
  );
}
