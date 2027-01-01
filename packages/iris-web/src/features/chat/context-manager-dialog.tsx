import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { ContextMeterBar } from "#src/features/chat/context-meter-bar.tsx";
import { SheetModalDialog } from "#src/features/mobile/mobile-sheet.tsx";
import { SettingsBillingSection } from "#src/features/shell/settings-billing.tsx";
import { useTRPC } from "#src/sync/trpc.ts";

function formatUsd(amount: number): string {
  if (amount >= 0.01) return `$${amount.toFixed(2)}`;
  if (amount > 0) return `$${amount.toFixed(4)}`;
  return "$0.00";
}

function formatTokenShort(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1000) return `${(tokens / 1000).toFixed(1)}k`;
  return String(tokens);
}

function ChatUsageStatsGrid({
  chatCostUsd,
  turnCount,
  totalInputTokens,
  totalCachedInputTokens,
  totalOutputTokens,
  totalReasoningTokens,
}: {
  readonly chatCostUsd: number;
  readonly turnCount: number;
  readonly totalInputTokens: number;
  readonly totalCachedInputTokens: number;
  readonly totalOutputTokens: number;
  readonly totalReasoningTokens: number;
}) {
  const cachePct =
    totalInputTokens > 0
      ? Math.round((totalCachedInputTokens / totalInputTokens) * 100)
      : 0;
  return (
    <dl className="iris-billing-grid" aria-label="This chat usage totals">
      <div className="iris-billing-tile">
        <dt>This chat</dt>
        <dd>
          <span>{formatUsd(chatCostUsd)}</span>
          <span className="iris-message-meta">
            {String(turnCount)} {turnCount === 1 ? "turn" : "turns"}
          </span>
        </dd>
      </div>
      <div className="iris-billing-tile">
        <dt>Input tokens</dt>
        <dd>
          <span>{formatTokenShort(totalInputTokens)}</span>
          <span className="iris-message-meta">
            {totalInputTokens > 0 ? `${String(cachePct)}% cached` : "—"}
          </span>
        </dd>
      </div>
      <div className="iris-billing-tile">
        <dt>Output tokens</dt>
        <dd>
          <span>{formatTokenShort(totalOutputTokens)}</span>
          <span className="iris-message-meta">
            {totalReasoningTokens > 0
              ? `${formatTokenShort(totalReasoningTokens)} thinking`
              : "—"}
          </span>
        </dd>
      </div>
    </dl>
  );
}

export function UsageDialog({
  open,
  sessionId,
  defaultExpandGlobal = false,
  onClose,
}: {
  readonly open: boolean;
  readonly sessionId: string;
  readonly defaultExpandGlobal?: boolean | undefined;
  readonly onClose: () => void;
}) {
  const [userGlobalToggle, setUserGlobalToggle] = useState<boolean | null>(
    null,
  );
  const globalBudgetOpen = open
    ? (userGlobalToggle ?? defaultExpandGlobal)
    : false;
  const handleClose = () => {
    setUserGlobalToggle(null);
    onClose();
  };
  const isChatSession =
    sessionId !== "new" && sessionId !== "library" && sessionId !== "brain";
  const trpc = useTRPC();
  const inspectQuery = useQuery({
    ...trpc.context.inspect.queryOptions({ sessionId }),
    enabled: open && isChatSession,
  });
  const data = inspectQuery.data;

  return (
    <SheetModalDialog
      open={open}
      title={isChatSession ? "Chat Usage" : "Usage & Budget"}
      titleId="iris-usage-title"
      closeLabel="Close usage"
      className="iris-usage-dialog iris-sheet-modal"
      onClose={handleClose}
    >
      {isChatSession ? (
        <>
          <section className="iris-usage-section" aria-label="This chat usage">
            <div className="iris-billing-head">
              <h2 className="iris-settings-legend" style={{ margin: 0 }}>
                This chat
              </h2>
              {data?.modelId === undefined ? null : (
                <span className="iris-pill">{data.modelId}</span>
              )}
            </div>
            <ContextMeterBar inspectData={data} />
            {data === undefined ? null : (
              <ChatUsageStatsGrid
                chatCostUsd={data.chatCostUsd}
                turnCount={data.turnCount}
                totalInputTokens={data.totalInputTokens}
                totalCachedInputTokens={data.totalCachedInputTokens}
                totalOutputTokens={data.totalOutputTokens}
                totalReasoningTokens={data.totalReasoningTokens}
              />
            )}
          </section>
          <details
            className="iris-settings-details"
            open={globalBudgetOpen}
            onToggle={(event) => {
              setUserGlobalToggle(event.currentTarget.open);
            }}
          >
            <summary className="iris-settings-details-summary">
              Global API budget &amp; spend
            </summary>
            <div className="iris-settings-details-body">
              <SettingsBillingSection open={open && globalBudgetOpen} />
            </div>
          </details>
        </>
      ) : (
        <SettingsBillingSection open={open} />
      )}
    </SheetModalDialog>
  );
}
