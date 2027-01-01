import type { PlanStatus } from "@shepherdjerred/iris-protocol/interactive";
import { Check, FileText, ListChecks, Microscope } from "lucide-react";
import { useMemo, useSyncExternalStore } from "react";
import { countDonePlanSteps } from "#src/features/chat/interactive/interactive-helpers.ts";
import { PlanStepsList } from "#src/features/chat/interactive/plan-steps-list.tsx";
import { useWorkbench } from "#src/features/workbench/workbench-context.tsx";
import { getOrCreateSessionStreamStore } from "#src/sync/stream-store.ts";

function formatPlanStatusLabel(status: PlanStatus): string {
  switch (status) {
    case "awaiting_approval":
      return "Awaiting approval";
    case "approved":
      return "Approved";
    case "active":
      return "In progress";
    case "completed":
      return "Completed";
    case "cancelled":
      return "Cancelled";
  }
}

export function SessionPlanView({ sessionId }: { readonly sessionId: string }) {
  const { openWorkbench } = useWorkbench();
  const store = useMemo(
    () => getOrCreateSessionStreamStore(sessionId),
    [sessionId],
  );
  const snapshot = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot,
  );
  const { plan, researchWorkers } = snapshot.stream;

  if (plan === null) {
    return (
      <div className="iris-wb-empty">
        <ListChecks size={26} aria-hidden="true" />
        <p>No active plan in this chat.</p>
      </div>
    );
  }

  const doneCount = countDonePlanSteps(plan.steps);
  const totalCount = plan.steps.length;

  return (
    <div className="iris-research-wb">
      <div className="iris-research-summary iris-ic-tabular">
        {plan.status === "active" ? (
          <span className="iris-thinking-dot" aria-hidden="true" />
        ) : plan.status === "completed" ? (
          <Check size={13} data-ic-tone="success" aria-hidden="true" />
        ) : null}
        <span className="iris-research-summary-primary">
          {formatPlanStatusLabel(plan.status)}
        </span>
        <span aria-hidden="true">·</span>
        <span>
          {String(doneCount)}/{String(totalCount)} steps done
        </span>
      </div>

      {plan.summary !== undefined && plan.summary !== "" ? (
        <p className="iris-plan-summary" style={{ margin: 0 }}>
          {plan.summary}
        </p>
      ) : null}

      <div className="iris-research-actions">
        <button
          type="button"
          className="iris-btn iris-btn-sm"
          onClick={() => {
            openWorkbench({
              kind: "scratch_files",
              sessionId,
              title: "Workspace files",
              initialPath: "plan.md",
            });
          }}
        >
          <FileText size={13} aria-hidden="true" /> Open plan.md
        </button>
        {researchWorkers.length > 0 ? (
          <button
            type="button"
            className="iris-btn iris-btn-ghost iris-btn-sm"
            onClick={() => {
              openWorkbench({
                kind: "research_progress",
                sessionId,
                title: "Research progress",
              });
            }}
          >
            <Microscope size={13} aria-hidden="true" /> Research (
            {researchWorkers.length})
          </button>
        ) : null}
      </div>

      <PlanStepsList steps={plan.steps} />
    </div>
  );
}
