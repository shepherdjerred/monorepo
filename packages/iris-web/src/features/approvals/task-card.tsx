import type {
  PermissionDuration,
  PermissionTask,
} from "@shepherdjerred/iris-protocol/permissions";
import { KeyRound, Loader2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import { describeApprovalError } from "#src/features/approvals/passkey.ts";
import { SafariApprovalLink } from "#src/features/approvals/safari-approval-link.tsx";
import {
  canFillAll,
  describeLongerCover,
  DURATION_LABELS,
  resolvePicks,
  type FillPicks,
} from "#src/features/approvals/task-choice.ts";
import { TaskItems } from "#src/features/approvals/task-items.tsx";
import { useTaskApproval } from "#src/features/approvals/use-task-approval.ts";
import { isIrisApp } from "#src/sync/ios-bridge.ts";

function ChoiceButton({
  duration,
  isMain,
  isBusy,
  disabled,
  onChoose,
}: {
  readonly duration: PermissionDuration;
  readonly isMain: boolean;
  readonly isBusy: boolean;
  readonly disabled: boolean;
  readonly onChoose: () => void;
}) {
  const icon = isBusy ? (
    <Loader2 size={13} className="iris-spin" aria-hidden="true" />
  ) : isMain ? (
    <KeyRound size={13} aria-hidden="true" />
  ) : null;
  return (
    <button
      type="button"
      className={`iris-btn iris-btn-sm ${isMain ? "iris-btn-primary" : "iris-btn-quiet"}`}
      disabled={disabled}
      aria-busy={isBusy}
      onClick={onChoose}
    >
      {icon}
      {isMain && duration === "once" ? "Approve" : DURATION_LABELS[duration]}
    </button>
  );
}

/** One request from Iris: everything it wants to do, and how long to allow it. */
export function TaskCard({
  task,
  className,
  compact = false,
  headerEnd,
}: {
  readonly task: PermissionTask;
  readonly className: string;
  readonly compact?: boolean;
  readonly headerEnd?: ReactNode;
}) {
  const [changedPicks, setChangedPicks] = useState<FillPicks>({});
  const approval = useTaskApproval();
  const picks = resolvePicks(task, changedPicks);
  const busy = approval.isPending ? approval.variables : undefined;
  const inApp = isIrisApp();
  const canApprove = canFillAll(task);
  const covered = describeLongerCover(task);
  const mainDuration: PermissionDuration = task.durations.includes("chat")
    ? "chat"
    : "once";
  const others = task.durations.filter((entry) => entry !== mainDuration);

  function choiceButton(duration: PermissionDuration) {
    return (
      <ChoiceButton
        key={duration}
        duration={duration}
        isMain={duration === mainDuration}
        isBusy={busy?.type === "approve" && busy.choice.duration === duration}
        disabled={!canApprove || approval.isPending}
        onChoose={() => {
          approval.mutate({
            type: "approve",
            taskId: task.id,
            choice: { duration, fills: picks },
          });
        }}
      />
    );
  }

  return (
    <article className={className} aria-busy={approval.isPending}>
      <div className="iris-approval-dock-head">
        <h2 className="iris-approval-title iris-task-title">{task.title}</h2>
        <div className="iris-approval-head-right">{headerEnd}</div>
      </div>
      <TaskItems
        task={task}
        picks={picks}
        disabled={inApp || approval.isPending}
        compact={compact}
        onPick={(index, pick) => {
          setChangedPicks((current) => ({ ...current, [index]: pick }));
        }}
      />
      {approval.isError ? (
        <p className="iris-error-banner iris-task-error" role="alert">
          {describeApprovalError(approval.error)}
        </p>
      ) : null}
      <div className="iris-approval-footer">
        <button
          type="button"
          className="iris-btn iris-btn-sm iris-btn-ghost-danger"
          disabled={approval.isPending}
          aria-busy={busy?.type === "deny"}
          onClick={() => {
            approval.mutate({ type: "deny", taskId: task.id });
          }}
        >
          Deny
        </button>
        <div className="iris-approval-footer-grants">
          {inApp ? (
            <SafariApprovalLink taskId={task.id} />
          ) : (
            <>
              {others.map((duration) => choiceButton(duration))}
              {choiceButton(mainDuration)}
            </>
          )}
        </div>
      </div>
      {mainDuration === "chat" && !inApp ? (
        <p className="iris-approval-hint">
          Any choice but Once also allows {covered.join(", ")} without asking
          again. This chat lasts 30 days.
        </p>
      ) : null}
    </article>
  );
}
