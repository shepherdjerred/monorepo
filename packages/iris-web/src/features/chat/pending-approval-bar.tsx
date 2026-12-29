import { useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, ShieldAlert, X } from "lucide-react";
import { useState } from "react";
import {
  ApprovalGrantFooter,
  ApprovalRiskBadge,
} from "#src/features/approvals/approval-controls.tsx";
import { ApprovalDetailsView } from "#src/features/approvals/approval-details-view.tsx";
import { ApprovalKindIcon } from "#src/features/approvals/approval-field-utils.tsx";
import {
  getApprovalMeta,
  getGrantButtons,
  shouldShowApprovalSummary,
} from "#src/features/approvals/approval-meta.ts";
import { useResolveApprovalMutation } from "#src/features/approvals/use-resolve-approval.ts";
import { safeHttpsUrl } from "#src/features/approvals/vault-links.ts";
import { useOpenApprovals } from "#src/features/shell/shell-actions-context.tsx";
import { useTRPC } from "#src/sync/trpc.ts";

function ApprovalPager({
  activeIndex,
  total,
  otherCount,
  onPrev,
  onNext,
  onOpenAll,
}: {
  readonly activeIndex: number;
  readonly total: number;
  readonly otherCount: number;
  readonly onPrev: () => void;
  readonly onNext: () => void;
  readonly onOpenAll: () => void;
}) {
  if (total <= 1 && otherCount <= 0) return null;
  return (
    <div
      className="iris-approval-dock-pager"
      aria-label="Queued approvals navigation"
    >
      {total > 1 ? (
        <span className="iris-approval-tag">
          <button
            type="button"
            className="iris-icon-btn"
            aria-label="Previous pending approval"
            title="Previous approval"
            disabled={activeIndex <= 0}
            onClick={onPrev}
          >
            <ChevronLeft size={13} aria-hidden="true" />
          </button>
          <span className="iris-approval-dock-count">
            {String(activeIndex + 1)} / {String(total)}
          </span>
          <button
            type="button"
            className="iris-icon-btn"
            aria-label="Next pending approval"
            title="Next approval"
            disabled={activeIndex >= total - 1}
            onClick={onNext}
          >
            <ChevronRight size={13} aria-hidden="true" />
          </button>
        </span>
      ) : null}
      <button
        type="button"
        className="iris-btn iris-btn-quiet iris-btn-sm"
        onClick={onOpenAll}
      >
        {otherCount > 0 && total <= 1
          ? `+${String(otherCount)} elsewhere`
          : "All"}
      </button>
    </div>
  );
}

function OtherChatPendingBanner({
  count,
  onReview,
}: {
  readonly count: number;
  readonly onReview: () => void;
}) {
  return (
    <div className="iris-approval-other-banner" role="status">
      <span className="iris-approval-other-copy">
        <ShieldAlert size={14} aria-hidden="true" />
        <span>
          {String(count)}{" "}
          {count === 1 ? "pending approval" : "pending approvals"} in another
          chat
        </span>
      </span>
      <button
        type="button"
        className="iris-btn iris-btn-quiet iris-btn-sm"
        onClick={onReview}
      >
        Review
      </button>
    </div>
  );
}

export function PendingApprovalBar({
  sessionId,
  onOpenApprovals,
}: {
  readonly sessionId: string;
  readonly onOpenApprovals?: (() => void) | undefined;
}) {
  const trpc = useTRPC();
  const shellOpenApprovals = useOpenApprovals();
  const handleOpenApprovals = onOpenApprovals ?? shellOpenApprovals;
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const pendingQuery = useQuery({
    ...trpc.approvals.listPending.queryOptions(),
    staleTime: 4000,
  });
  const resolveMutation = useResolveApprovalMutation();

  const allPending = pendingQuery.data ?? [];
  const chatPending = allPending.filter((item) => item.sessionId === sessionId);
  const otherPending = allPending.filter(
    (item) => item.sessionId !== sessionId,
  );
  const foundIdx =
    selectedId === null
      ? 0
      : chatPending.findIndex((item) => item.id === selectedId);
  const activeIndex = Math.max(foundIdx, 0);
  const current = chatPending[activeIndex];

  if (current === undefined) {
    if (otherPending.length === 0) return null;
    return (
      <OtherChatPendingBanner
        count={otherPending.length}
        onReview={handleOpenApprovals}
      />
    );
  }

  const passkeyUrl = safeHttpsUrl(current.externalApprovalUrl);
  const isVault = passkeyUrl !== null;
  const meta = getApprovalMeta(current);
  const grantButtons = getGrantButtons(current);
  const showSummary = shouldShowApprovalSummary(current);
  const pendingVars = resolveMutation.isPending
    ? resolveMutation.variables
    : undefined;
  const activeDecision =
    pendingVars?.approvalId === current.id ? pendingVars.decision : undefined;
  const resolveError = resolveMutation.isError
    ? resolveMutation.error instanceof Error
      ? resolveMutation.error.message
      : "Could not resolve approval."
    : null;

  return (
    <div
      className="iris-approval-dock"
      role="region"
      aria-label="Pending approval"
      aria-busy={activeDecision !== undefined}
    >
      <div className="iris-approval-dock-inner is-rich" data-risk={meta.risk}>
        <div className="iris-approval-dock-head">
          <div className="iris-approval-dock-meta">
            <span className="iris-approval-kind-icon" aria-hidden="true">
              <ApprovalKindIcon
                kind={current.kind}
                isVault={isVault}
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
            <ApprovalRiskBadge risk={meta.risk} label={meta.riskLabel} />
            <ApprovalPager
              activeIndex={activeIndex}
              total={chatPending.length}
              otherCount={otherPending.length}
              onPrev={() => {
                const prev = chatPending[activeIndex - 1];
                if (prev !== undefined) setSelectedId(prev.id);
              }}
              onNext={() => {
                const next = chatPending[activeIndex + 1];
                if (next !== undefined) setSelectedId(next.id);
              }}
              onOpenAll={handleOpenApprovals}
            />
          </div>
        </div>
        {showSummary ? (
          <p className="iris-approval-dock-summary">{current.summary}</p>
        ) : null}
        <ApprovalDetailsView item={current} compact />
        <ApprovalGrantFooter
          passkeyUrl={passkeyUrl}
          grantButtons={grantButtons}
          disabled={resolveMutation.isPending}
          activeDecision={activeDecision}
          small
          onDecide={(decision) => {
            resolveMutation.mutate({ approvalId: current.id, decision });
          }}
        />
      </div>
      {resolveError === null ? null : (
        <div
          className="iris-error-banner iris-error-banner-dismissible iris-approval-dock-error"
          role="alert"
        >
          <span>{resolveError}</span>
          <button
            type="button"
            className="iris-icon-btn"
            aria-label="Dismiss approval error"
            title="Dismiss"
            onClick={() => {
              resolveMutation.reset();
            }}
          >
            <X size={13} aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );
}
