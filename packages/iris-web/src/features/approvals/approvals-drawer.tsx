import type {
  ApprovalPolicyRule,
  ApprovalRequest,
} from "@shepherdjerred/iris-protocol/approvals";
import type { SessionMeta } from "@shepherdjerred/iris-protocol/sessions";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ShieldCheck, Trash2, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import {
  labelForSession,
  selectPendingApproval,
} from "#src/features/approvals/approval-drawer-target.ts";
import {
  ApprovalGrantFooter,
  ApprovalRiskBadge,
} from "#src/features/approvals/approval-controls.tsx";
import {
  ApprovalDetailsView,
  formatRuleExpiry,
  VaultSummaryCard,
} from "#src/features/approvals/approval-details-view.tsx";
import { ApprovalKindIcon } from "#src/features/approvals/approval-field-utils.tsx";
import {
  getApprovalMeta,
  getGrantButtons,
  isVaultKind,
  shouldShowApprovalSummary,
} from "#src/features/approvals/approval-meta.ts";
import {
  useResolveApprovalMutation,
  type ApprovalActionDecision,
} from "#src/features/approvals/use-resolve-approval.ts";
import { safeHttpsUrl } from "#src/features/approvals/vault-links.ts";
import { useIsMobileViewport } from "#src/features/mobile/mobile-hooks.ts";
import { useLiveSheetDrag } from "#src/features/mobile/use-sheet-drag.ts";
import {
  closeAnimatedDialog,
  commandCloseAttrs,
  DIALOG_LIGHT_DISMISS_ATTRS,
  useDialogLightDismiss,
} from "#src/features/shell/menu-hooks.tsx";
import { announceStatus } from "#src/sync/announcer.ts";
import { useTRPC, useTRPCClient } from "#src/sync/trpc.ts";

function PendingList({
  pending,
  emptyNotice,
  sessionsById,
  resolving,
  activeApprovalId,
  activeDecision,
  onJumpToSession,
  onResolve,
}: {
  readonly pending: readonly ApprovalRequest[];
  readonly emptyNotice?: string | undefined;
  readonly sessionsById: ReadonlyMap<string, SessionMeta>;
  readonly resolving: boolean;
  readonly activeApprovalId: string | undefined;
  readonly activeDecision: ApprovalActionDecision | undefined;
  readonly onJumpToSession: (sessionId: string) => void;
  readonly onResolve: (
    approvalId: string,
    decision: ApprovalActionDecision,
  ) => void;
}) {
  if (pending.length === 0) {
    return (
      <p className="iris-message-meta" role="status">
        <ShieldCheck size={16} aria-hidden="true" />{" "}
        {emptyNotice ?? "No pending credential or messaging approvals."}
      </p>
    );
  }
  return (
    <>
      {pending.map((item, idx) => {
        const passkeyUrl = safeHttpsUrl(item.externalApprovalUrl);
        const sessionLabel = labelForSession(item.sessionId, sessionsById);
        const meta = getApprovalMeta(item);
        const grantButtons = getGrantButtons(item, {
          includeAlwaysAllow: true,
        });
        const showSummary = shouldShowApprovalSummary(item);
        return (
          <article
            key={item.id}
            className="iris-approval-card"
            data-risk={meta.risk}
          >
            <div className="iris-approval-dock-head">
              <div className="iris-approval-dock-meta">
                <span className="iris-approval-kind-icon" aria-hidden="true">
                  <ApprovalKindIcon
                    kind={item.kind}
                    isVault={passkeyUrl !== null}
                    size={14}
                  />
                </span>
                <span className="iris-approval-title">{meta.title}</span>
                <span className="iris-approval-scope" aria-hidden="true">
                  ·
                </span>
                <span className="iris-approval-scope">{meta.scopeLabel}</span>
              </div>
              <div className="iris-approval-head-right">
                {sessionsById.has(item.sessionId) ? (
                  <button
                    type="button"
                    className="iris-approval-session-chip"
                    onClick={() => {
                      onJumpToSession(item.sessionId);
                    }}
                  >
                    {sessionLabel}
                  </button>
                ) : (
                  <span className="iris-approval-tag">{sessionLabel}</span>
                )}
                <ApprovalRiskBadge risk={meta.risk} label={meta.riskLabel} />
              </div>
            </div>
            {showSummary ? (
              <p className="iris-approval-dock-summary">{item.summary}</p>
            ) : null}
            <ApprovalDetailsView item={item} />
            <ApprovalGrantFooter
              passkeyUrl={passkeyUrl}
              grantButtons={grantButtons}
              disabled={resolving}
              activeDecision={
                activeApprovalId === item.id ? activeDecision : undefined
              }
              autoFocusDeny={idx === 0 && passkeyUrl === null}
              onDecide={(decision) => {
                onResolve(item.id, decision);
              }}
            />
          </article>
        );
      })}
    </>
  );
}

function RulesList({
  rules,
  sessionsById,
  nowMs,
  onRevoke,
}: {
  readonly rules: readonly ApprovalPolicyRule[];
  readonly sessionsById: ReadonlyMap<string, SessionMeta>;
  readonly nowMs: number;
  readonly onRevoke: (ruleId: string) => void;
}) {
  if (rules.length === 0) {
    return (
      <p className="iris-message-meta">No saved chat or global rules yet.</p>
    );
  }
  return (
    <>
      {rules.map((rule) => {
        const expiry = formatRuleExpiry(rule.expiresAt, nowMs);
        const chatScope =
          rule.sessionId === undefined
            ? "All chats"
            : `Chat: ${labelForSession(rule.sessionId, sessionsById)}`;
        const meta = getApprovalMeta({
          kind: rule.kind,
          scopeKey: rule.scopeKey,
        });
        return (
          <article key={rule.id} className="iris-approval-card">
            <div className="iris-queue-item">
              <div>
                <div className="iris-approval-meta-row">
                  <span className="iris-approval-kind-icon" aria-hidden="true">
                    <ApprovalKindIcon
                      kind={rule.kind}
                      isVault={isVaultKind(rule.kind)}
                      size={13}
                    />
                  </span>
                  <span className="iris-approval-title">{rule.label}</span>
                  <ApprovalRiskBadge risk={meta.risk} label={meta.riskLabel} />
                </div>
                <div className="iris-message-meta">
                  <span className="iris-approval-tag">{chatScope}</span>
                  {expiry === null ? null : (
                    <span className="iris-approval-tag">{expiry}</span>
                  )}
                  <span className="iris-approval-scope">
                    {meta.title} · {meta.scopeLabel}
                  </span>
                </div>
              </div>
              <button
                type="button"
                className="iris-btn iris-btn-ghost-danger iris-btn-sm"
                aria-label={`Revoke rule ${meta.scopeLabel}`}
                onClick={() => {
                  onRevoke(rule.id);
                }}
              >
                <Trash2 size={14} aria-hidden="true" /> Revoke
              </button>
            </div>
          </article>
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
  const [tab, setTab] = useState<"pending" | "rules">("pending");
  useDialogLightDismiss(dialogRef, open);
  const dragProps = useLiveSheetDrag({
    sheetRef: dialogRef,
    onClose: () => {
      dialogRef.current?.close();
    },
    enabled: isMobile,
  });
  const trpc = useTRPC();
  const client = useTRPCClient();
  const queryClient = useQueryClient();
  const sessionsById = new Map(sessions.map((s) => [s.id, s]));

  const pendingQuery = useQuery({
    ...trpc.approvals.listPending.queryOptions(),
    staleTime: 4000,
    refetchInterval: open ? 15_000 : false,
    refetchIntervalInBackground: false,
  });

  const rulesQuery = useQuery({
    ...trpc.approvals.listRules.queryOptions(),
    enabled: open,
    refetchInterval: open ? 15_000 : false,
    refetchIntervalInBackground: false,
  });

  const vaultSummaryQuery = useQuery({
    ...trpc.host.vaultSummary.queryOptions(),
    enabled: open,
    staleTime: 10_000,
  });

  const resolveMutation = useResolveApprovalMutation();
  const revokeMutation = useMutation({
    mutationFn: (ruleId: string) =>
      client.approvals.revokeRule.mutate({ ruleId }),
    onSuccess: () => {
      announceStatus("Approval rule revoked.");
      void queryClient.invalidateQueries({
        queryKey: trpc.approvals.listRules.queryKey(),
      });
    },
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
  const rules = rulesQuery.data ?? [];
  const pendingVars = resolveMutation.isPending
    ? resolveMutation.variables
    : undefined;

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
            Approvals &amp; Guardrails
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
              Pending ({selected.pending.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "rules"}
              className="iris-context-tab"
              onClick={() => {
                setTab("rules");
              }}
            >
              Allow Rules ({rules.length})
            </button>
          </div>

          {tab === "pending" ? (
            <PendingList
              pending={selected.pending}
              emptyNotice={selected.notice}
              sessionsById={sessionsById}
              resolving={resolveMutation.isPending}
              activeApprovalId={pendingVars?.approvalId}
              activeDecision={pendingVars?.decision}
              onJumpToSession={(targetId) => {
                onClose();
                onNavigateSession(targetId);
              }}
              onResolve={(approvalId, decision) => {
                resolveMutation.mutate({ approvalId, decision });
              }}
            />
          ) : (
            <RulesList
              rules={rules}
              sessionsById={sessionsById}
              nowMs={rulesQuery.dataUpdatedAt}
              onRevoke={(ruleId) => {
                revokeMutation.mutate(ruleId);
              }}
            />
          )}
        </div>
      </div>
    </dialog>
  );
}
