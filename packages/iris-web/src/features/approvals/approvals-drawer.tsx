import type { PermissionTask } from "@shepherdjerred/iris-protocol/permissions";
import type { SessionMeta } from "@shepherdjerred/iris-protocol/sessions";
import { useQuery } from "@tanstack/react-query";
import { ShieldCheck, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import {
  labelForSession,
  selectPendingApproval,
} from "#src/features/approvals/approval-drawer-target.ts";
import { VaultSummaryCard } from "#src/features/approvals/approval-details-view.tsx";
import { PermissionsList } from "#src/features/approvals/permissions-list.tsx";
import { TaskCard } from "#src/features/approvals/task-card.tsx";
import { useIsMobileViewport } from "#src/features/mobile/mobile-hooks.ts";
import { useLiveSheetDrag } from "#src/features/mobile/use-sheet-drag.ts";
import {
  closeAnimatedDialog,
  commandCloseAttrs,
  DIALOG_LIGHT_DISMISS_ATTRS,
  useDialogLightDismiss,
} from "#src/features/shell/menu-hooks.tsx";
import { useTRPC } from "#src/sync/trpc.ts";

function PendingList({
  pending,
  emptyNotice,
  sessionsById,
  onJumpToSession,
}: {
  readonly pending: readonly PermissionTask[];
  readonly emptyNotice?: string | undefined;
  readonly sessionsById: ReadonlyMap<string, SessionMeta>;
  readonly onJumpToSession: (sessionId: string) => void;
}) {
  if (pending.length === 0) {
    return (
      <p className="iris-message-meta" role="status">
        <ShieldCheck size={16} aria-hidden="true" />{" "}
        {emptyNotice ?? "Nothing is waiting for you."}
      </p>
    );
  }
  return (
    <>
      {pending.map((task) => {
        const chatLabel = labelForSession(task.chatId, sessionsById);
        return (
          <TaskCard
            key={task.id}
            task={task}
            className="iris-approval-card"
            headerEnd={
              sessionsById.has(task.chatId) ? (
                <button
                  type="button"
                  className="iris-approval-session-chip"
                  onClick={() => {
                    onJumpToSession(task.chatId);
                  }}
                >
                  {chatLabel}
                </button>
              ) : (
                <span className="iris-approval-tag">{chatLabel}</span>
              )
            }
          />
        );
      })}
    </>
  );
}

export function ApprovalsDrawer({
  open,
  targetApprovalId,
  vaultUrl,
  sessions,
  onNavigateSession,
  onClose,
}: {
  readonly open: boolean;
  readonly targetApprovalId: string | null;
  readonly vaultUrl: string | null;
  readonly sessions: readonly SessionMeta[];
  readonly onNavigateSession: (sessionId: string) => void;
  readonly onClose: () => void;
}) {
  const dialogId = useId();
  const isMobile = useIsMobileViewport();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [tab, setTab] = useState<"pending" | "allowed">("pending");
  useDialogLightDismiss(dialogRef, open);
  const dragProps = useLiveSheetDrag({
    sheetRef: dialogRef,
    onClose: () => {
      dialogRef.current?.close();
    },
    enabled: isMobile,
  });
  const trpc = useTRPC();
  const sessionsById = new Map(sessions.map((s) => [s.id, s]));

  const pendingQuery = useQuery({
    ...trpc.approvals.listPending.queryOptions(),
    staleTime: 4000,
    refetchInterval: open ? 15_000 : false,
    refetchIntervalInBackground: false,
  });

  const vaultSummaryQuery = useQuery({
    ...trpc.host.vaultSummary.queryOptions(),
    enabled: open,
    staleTime: 10_000,
  });

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog === null) return;
    if (open && !dialog.open) dialog.showModal();
    else if (!open && dialog.open) closeAnimatedDialog(dialog);
  }, [open]);

  const selected = selectPendingApproval(
    pendingQuery.data,
    targetApprovalId,
    pendingQuery.status,
  );

  return (
    <dialog
      ref={dialogRef}
      id={dialogId}
      className="iris-sheet-modal"
      aria-labelledby="iris-approvals-title"
      {...DIALOG_LIGHT_DISMISS_ATTRS}
      onClose={() => {
        if (dialogRef.current !== null) dialogRef.current.returnValue = "";
        onClose();
        document
          .querySelector<HTMLTextAreaElement>("#iris-composer-input")
          ?.focus();
      }}
    >
      <div className="iris-dialog-inner">
        <div className="iris-sheet-grabber-bar" {...dragProps}>
          <span className="iris-sheet-grabber" aria-hidden="true" />
        </div>
        <header className="iris-dialog-header" {...dragProps}>
          <h1
            id="iris-approvals-title"
            tabIndex={-1}
            className="iris-dialog-title"
          >
            Approvals
          </h1>
          <button
            type="button"
            className="iris-icon-btn"
            aria-label="Close approvals"
            onClick={onClose}
            {...commandCloseAttrs(dialogId)}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </header>

        <div className="iris-dialog-body">
          <VaultSummaryCard
            vaultUrl={vaultUrl ?? vaultSummaryQuery.data?.vaultUrl ?? null}
            summary={vaultSummaryQuery.data?.summary}
          />
          <div
            className="iris-context-tabs"
            role="tablist"
            aria-label="Approval views"
          >
            <button
              type="button"
              role="tab"
              aria-selected={tab === "pending"}
              className="iris-context-tab"
              onClick={() => {
                setTab("pending");
              }}
            >
              Waiting ({selected.pending.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "allowed"}
              className="iris-context-tab"
              onClick={() => {
                setTab("allowed");
              }}
            >
              Allowed
            </button>
          </div>

          {tab === "pending" ? (
            <PendingList
              pending={selected.pending}
              emptyNotice={selected.notice}
              sessionsById={sessionsById}
              onJumpToSession={(targetId) => {
                onClose();
                onNavigateSession(targetId);
              }}
            />
          ) : (
            <PermissionsList
              labelForChat={(chatId) => labelForSession(chatId, sessionsById)}
            />
          )}
        </div>
      </div>
    </dialog>
  );
}
