import type {
  AnswerQuestionInput,
  PendingQuestion,
  ResearchWorkerState,
  RespondPlanInput,
  SessionPlan,
} from "@shepherdjerred/iris-protocol/interactive";
import { useMutation } from "@tanstack/react-query";
import { X } from "lucide-react";
import { useEffect, useState } from "react";
import { PlanReviewCard } from "#src/features/chat/interactive/plan-review-card.tsx";
import { PlanStateStrip } from "#src/features/chat/interactive/plan-state-strip.tsx";
import { QuestionCard } from "#src/features/chat/interactive/question-card.tsx";
import { useWorkbench } from "#src/features/workbench/workbench-context.tsx";
import { announceStatus } from "#src/sync/announcer.ts";
import { useTRPCClient } from "#src/sync/trpc.ts";

function InteractiveErrorBanner(props: {
  readonly message: string;
  readonly dismissLabel: string;
  readonly onDismiss: () => void;
}) {
  return (
    <div
      className="iris-error-banner iris-error-banner-dismissible iris-ic-row iris-ic-between"
      role="alert"
    >
      <span>{props.message}</span>
      <button
        type="button"
        className="iris-icon-btn"
        aria-label={props.dismissLabel}
        data-iris-tooltip="Dismiss"
        onClick={props.onDismiss}
      >
        <X size={13} aria-hidden="true" />
      </button>
    </div>
  );
}

function formatError(error: unknown, fallback: string): string {
  return error instanceof Error && error.message !== ""
    ? error.message
    : fallback;
}

function readDismissedTrayKey(sessionId: string): string | null {
  try {
    return globalThis.localStorage.getItem(
      `iris.dismissedRunTray:${sessionId}`,
    );
  } catch {
    return null;
  }
}

function writeDismissedTrayKey(sessionId: string, signature: string): void {
  try {
    globalThis.localStorage.setItem(
      `iris.dismissedRunTray:${sessionId}`,
      signature,
    );
  } catch (error: unknown) {
    console.warn("[iris] Could not persist dismissed run tray state:", error);
  }
}

export function ChatPlanHeader(props: {
  readonly sessionId: string;
  readonly plan: SessionPlan | null;
  readonly researchWorkers?: readonly ResearchWorkerState[];
}) {
  const { sessionId, plan, researchWorkers = [] } = props;
  const { item, openWorkbench, closeWorkbench } = useWorkbench();
  const [dismissedSig, setDismissedSig] = useState<string | null>(() =>
    readDismissedTrayKey(sessionId),
  );
  const visiblePlan = plan?.status === "awaiting_approval" ? null : plan;

  if (visiblePlan === null && researchWorkers.length === 0) return null;

  const runningResearch = researchWorkers.filter(
    (w) => w.status === "running",
  ).length;
  const traySignature = [
    visiblePlan?.id ?? "",
    visiblePlan?.status ?? "",
    String(researchWorkers.length),
    String(runningResearch > 0 ? 1 : 0),
  ].join("|");

  if (dismissedSig === traySignature) return null;

  const isResearchWorkbenchOpen =
    item?.kind === "research_progress" && item.sessionId === sessionId;

  const handleDismiss = () => {
    setDismissedSig(traySignature);
    writeDismissedTrayKey(sessionId, traySignature);
    announceStatus("Banner dismissed. Reopen anytime from the top bar.");
  };

  const handleToggleWorkbench = () => {
    if (isResearchWorkbenchOpen) {
      closeWorkbench();
      return;
    }
    openWorkbench({
      kind: "research_progress",
      sessionId,
      title: "Research progress",
    });
  };

  const handleOpenPlanSidebar = () => {
    if (visiblePlan === null) return;
    openWorkbench({
      kind: "session_plan",
      sessionId,
      title: visiblePlan.title,
    });
    setDismissedSig(traySignature);
    writeDismissedTrayKey(sessionId, traySignature);
  };

  return (
    <div className="iris-plan-header-wrap">
      <div className="iris-ic-container">
        <PlanStateStrip
          plan={visiblePlan}
          researchWorkers={researchWorkers}
          isWorkbenchOpen={isResearchWorkbenchOpen}
          onToggleWorkbench={handleToggleWorkbench}
          onOpenPlanSidebar={handleOpenPlanSidebar}
          onDismiss={handleDismiss}
          onInspectPlanFile={() => {
            openWorkbench({
              kind: "scratch_files",
              sessionId,
              title: "Workspace files",
              initialPath: "plan.md",
            });
          }}
        />
      </div>
    </div>
  );
}

export function ChatInteractiveDock(props: {
  readonly sessionId: string;
  readonly question: PendingQuestion | null;
  readonly plan?: SessionPlan | null | undefined;
}) {
  const { sessionId, question, plan = null } = props;
  const client = useTRPCClient();
  const answerMutation = useMutation({
    mutationFn: (input: AnswerQuestionInput) =>
      client.sessions.answerQuestion.mutate(input),
    onSuccess: (_data, vars) => {
      announceStatus(vars.skipped ? "Question skipped." : "Answer submitted.");
    },
  });
  const respondMutation = useMutation({
    mutationFn: (input: RespondPlanInput) =>
      client.sessions.respondPlan.mutate(input),
    onSuccess: (_data, vars) => {
      announceStatus(
        vars.action === "approve"
          ? "Plan approved."
          : "Requested changes to plan.",
      );
    },
  });

  const questionId = question?.id ?? null;
  const resetAnswerError = answerMutation.reset;
  useEffect(() => {
    resetAnswerError();
  }, [questionId, resetAnswerError]);

  const planId = plan?.id ?? null;
  const resetPlanError = respondMutation.reset;
  useEffect(() => {
    resetPlanError();
  }, [planId, resetPlanError]);

  const reviewPlan = plan?.status === "awaiting_approval" ? plan : null;
  if (question === null && reviewPlan === null) return null;

  return (
    <div className="iris-question-dock">
      <div className="iris-ic-container iris-ic-col">
        {reviewPlan === null ? null : (
          <>
            <PlanReviewCard
              key={reviewPlan.id}
              sessionId={sessionId}
              plan={reviewPlan}
              isPending={respondMutation.isPending}
              onRespond={(input) => {
                respondMutation.mutate(input);
              }}
            />
            {respondMutation.isError ? (
              <InteractiveErrorBanner
                message={formatError(
                  respondMutation.error,
                  "Could not submit plan response.",
                )}
                dismissLabel="Dismiss plan error"
                onDismiss={() => {
                  respondMutation.reset();
                }}
              />
            ) : null}
          </>
        )}
        {question === null ? null : (
          <>
            <QuestionCard
              key={question.id}
              sessionId={sessionId}
              question={question}
              isPending={answerMutation.isPending}
              onAnswer={(input) => {
                answerMutation.mutate(input);
              }}
            />
            {answerMutation.isError ? (
              <InteractiveErrorBanner
                message={formatError(
                  answerMutation.error,
                  "Could not submit answer.",
                )}
                dismissLabel="Dismiss question error"
                onDismiss={() => {
                  answerMutation.reset();
                }}
              />
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}
