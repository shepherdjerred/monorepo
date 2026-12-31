import { useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, ShieldAlert } from "lucide-react";
import { useState } from "react";
import { TaskCard } from "#src/features/approvals/task-card.tsx";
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

  const allPending = pendingQuery.data ?? [];
  const chatPending = allPending.filter((item) => item.chatId === sessionId);
  const otherPending = allPending.filter((item) => item.chatId !== sessionId);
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

  return (
    <div
      className="iris-approval-dock"
      role="region"
      aria-label="Pending approval"
    >
      <TaskCard
        key={current.id}
        task={current}
        className="iris-approval-dock-inner is-rich"
        compact
        headerEnd={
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
        }
      />
    </div>
  );
}
