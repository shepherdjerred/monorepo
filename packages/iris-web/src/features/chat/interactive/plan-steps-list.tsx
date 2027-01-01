import type {
  PlanStep,
  PlanStepStatus,
} from "@shepherdjerred/iris-protocol/interactive";
import {
  CheckCircle2,
  Circle,
  Loader2,
  MinusCircle,
  XCircle,
} from "lucide-react";
import { stepStatusLabel } from "#src/features/chat/interactive/interactive-helpers.ts";

function PlanStepIcon({ status }: { readonly status: PlanStepStatus }) {
  if (status === "in_progress") {
    return (
      <Loader2
        size={14}
        className="iris-plan-step-icon iris-ic-fixed iris-spin"
        data-ic-tone="accent"
        aria-hidden="true"
      />
    );
  }
  const Icon =
    status === "done"
      ? CheckCircle2
      : status === "skipped"
        ? MinusCircle
        : status === "failed"
          ? XCircle
          : Circle;
  const tone =
    status === "done" ? "success" : status === "failed" ? "danger" : undefined;
  return (
    <Icon
      size={14}
      className={
        tone === undefined
          ? "iris-plan-step-icon iris-ic-fixed iris-ic-muted"
          : "iris-plan-step-icon iris-ic-fixed"
      }
      data-ic-tone={tone}
      aria-hidden="true"
    />
  );
}

export function PlanStepsList({
  steps,
}: {
  readonly steps: readonly PlanStep[];
}) {
  return (
    <ol className="iris-plan-steps iris-ic-col" role="list">
      {steps.map((step) => (
        <li
          key={step.id}
          className="iris-plan-step iris-ic-row"
          data-step-status={step.status}
        >
          <PlanStepIcon status={step.status} />
          <div className="iris-ic-grow">
            <span className="iris-plan-step-title">
              <span className="visually-hidden">
                {stepStatusLabel(step.status)}:{" "}
              </span>
              {step.title}
            </span>
            {step.note !== undefined && step.note !== "" ? (
              <p className="iris-plan-step-note iris-ic-muted">{step.note}</p>
            ) : null}
          </div>
        </li>
      ))}
    </ol>
  );
}
