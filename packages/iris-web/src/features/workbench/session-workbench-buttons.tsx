import type {
  ResearchWorkerState,
  SessionPlan,
} from "@shepherdjerred/iris-protocol/interactive";
import { ListChecks, Loader2, Microscope } from "lucide-react";
import { useMemo, useSyncExternalStore } from "react";
import { countDonePlanSteps } from "#src/features/chat/interactive/interactive-helpers.ts";
import { summarizeResearchWorkers } from "#src/features/workbench/research-progress-view.tsx";
import { useWorkbench } from "#src/features/workbench/workbench-context.tsx";
import { getOrCreateSessionStreamStore } from "#src/sync/stream-store.ts";

const noopUnsubscribe = () => {
  // No-op unsubscribe when route is not a chat session.
};
const noopSubscribe = () => noopUnsubscribe;
const getNullSnapshot = () => null;

function PlanWorkbenchButton({
  sessionId,
  plan,
  mobile,
}: {
  readonly sessionId: string;
  readonly plan: SessionPlan;
  readonly mobile: boolean;
}) {
  const { item, openWorkbench, closeWorkbench } = useWorkbench();
  const isOpen = item?.kind === "session_plan" && item.sessionId === sessionId;
  const count = `${String(countDonePlanSteps(plan.steps))}/${String(plan.steps.length)}`;
  return (
    <button
      type="button"
      className="iris-quiet-btn iris-scratch-files-btn"
      aria-label={mobile ? `Plan: ${plan.title}` : undefined}
      aria-pressed={isOpen}
      data-iris-tooltip={
        isOpen ? "Close plan sidebar" : `Open plan in sidebar (${plan.title})`
      }
      onClick={() => {
        if (isOpen) closeWorkbench();
        else
          openWorkbench({
            kind: "session_plan",
            sessionId,
            title: plan.title,
          });
      }}
    >
      <ListChecks size={14} aria-hidden="true" />
      {mobile ? null : <span>Plan</span>}
      <span className="iris-pill">{count}</span>
    </button>
  );
}

function ResearchWorkbenchButton({
  sessionId,
  workers,
  mobile,
}: {
  readonly sessionId: string;
  readonly workers: readonly ResearchWorkerState[];
  readonly mobile: boolean;
}) {
  const { item, openWorkbench, closeWorkbench } = useWorkbench();
  const isOpen =
    item?.kind === "research_progress" && item.sessionId === sessionId;
  const summary = summarizeResearchWorkers(workers);
  return (
    <button
      type="button"
      className="iris-quiet-btn iris-scratch-files-btn"
      aria-label={mobile ? "Research progress" : undefined}
      aria-pressed={isOpen}
      data-iris-tooltip={
        isOpen ? "Close research sidebar" : "Open research progress in sidebar"
      }
      onClick={() => {
        if (isOpen) closeWorkbench();
        else
          openWorkbench({
            kind: "research_progress",
            sessionId,
            title: "Research progress",
          });
      }}
    >
      {summary.running > 0 ? (
        <Loader2 size={14} className="iris-spin" aria-hidden="true" />
      ) : (
        <Microscope size={14} aria-hidden="true" />
      )}
      {mobile ? null : <span>Research</span>}
      <span className="iris-pill">
        {String(summary.done)}/{String(summary.total)}
      </span>
    </button>
  );
}

export function SessionWorkbenchButtons({
  sessionId,
  mobile,
}: {
  readonly sessionId: string;
  readonly mobile: boolean;
}) {
  const isChatRoute = sessionId === "home" || sessionId.startsWith("topic-");
  const store = useMemo(
    () => (isChatRoute ? getOrCreateSessionStreamStore(sessionId) : null),
    [isChatRoute, sessionId],
  );
  const snapshot = useSyncExternalStore(
    store?.subscribe ?? noopSubscribe,
    store?.getSnapshot ?? getNullSnapshot,
    store?.getSnapshot ?? getNullSnapshot,
  );
  if (!isChatRoute || snapshot === null) return null;

  const { plan, researchWorkers } = snapshot.stream;
  const visiblePlan = plan?.status === "awaiting_approval" ? null : plan;
  return (
    <>
      {visiblePlan === null ? null : (
        <PlanWorkbenchButton
          sessionId={sessionId}
          plan={visiblePlan}
          mobile={mobile}
        />
      )}
      {researchWorkers.length === 0 ? null : (
        <ResearchWorkbenchButton
          sessionId={sessionId}
          workers={researchWorkers}
          mobile={mobile}
        />
      )}
    </>
  );
}
