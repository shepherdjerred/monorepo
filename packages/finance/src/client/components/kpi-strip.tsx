import { fmtUSD } from "@shepherdjerred/finance/client/format.ts";
import { useWorkbench } from "@shepherdjerred/finance/client/state/workbench.tsx";
import type { OverviewSnapshot } from "@shepherdjerred/finance/server/types.ts";
import { useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";

export function KpiStrip({
  overview,
  staleErrorCount,
}: {
  readonly overview: OverviewSnapshot;
  readonly staleErrorCount: number;
}): ReactNode {
  const { inspectorOpen, toggleInspector } = useWorkbench();
  const navigate = useNavigate();

  const rem = overview.totalBudgetTarget - overview.totalBudgetSpent;
  const hasBudget = overview.totalBudgetTarget > 0;
  const pct = Math.round(
    (overview.totalBudgetSpent / Math.max(1, overview.totalBudgetTarget)) * 100,
  );

  return (
    <>
      {staleErrorCount > 0 && (
        <div className="stale-banner" role="status">
          Showing cached snapshot — refresh failed ({staleErrorCount})
        </div>
      )}
      <header className="kpi-strip">
        <div className="kpi-item">
          <span className="kpi-label">Net Worth · {overview.asOfDate}</span>
          <div className="kpi-nw-row">
            <span className="kpi-nw-val">{fmtUSD(overview.netWorth)}</span>
            <span className="kpi-nw-delta">
              {fmtUSD(overview.netWorthDelta30d, true)} ·{" "}
              {overview.netWorthDeltaPct} since last month
            </span>
          </div>
        </div>

        <button
          type="button"
          className="kpi-btn"
          title="Open Cash Flow Sankey"
          onClick={() => {
            void navigate({ to: "/cashflow", search: { period: "dec" } });
          }}
        >
          <span className="kpi-label">Cash flow this month</span>
          <span
            className={`kpi-val ${overview.decCashFlowNet < 0 ? "neg" : "pos"}`}
          >
            {fmtUSD(overview.decCashFlowNet, true)} net
          </span>
          <span className="kpi-sub">
            {overview.decSavingsRate} savings rate
          </span>
        </button>

        <button
          type="button"
          className="kpi-btn"
          title="Open Flex & Category Budgets"
          onClick={() => {
            void navigate({ to: "/budgets", search: { mode: "flex" } });
          }}
        >
          <span className="kpi-label">Spending this month</span>
          <span className="kpi-val">
            {fmtUSD(overview.totalBudgetSpent)}
            {hasBudget ? ` / ${fmtUSD(overview.totalBudgetTarget)}` : ""}
          </span>
          <span className="kpi-sub">
            {hasBudget
              ? rem >= 0
                ? `${fmtUSD(rem)} left · ${String(pct)}% (Day ${String(overview.dayOfMonth)})`
                : `${fmtUSD(Math.abs(rem))} over · ${String(pct)}%`
              : "No budget set"}
          </span>
        </button>

        <button
          type="button"
          className="kpi-btn"
          title="Filter items needing review"
          onClick={() => {
            void navigate({
              to: "/transactions",
              search: { tab: "ledger", filter: "review" },
            });
          }}
        >
          <span className="kpi-label">Needs Review</span>
          <span
            className={`kpi-val ${overview.pendingReviewCount > 0 ? "ochre" : "pos"}`}
          >
            {overview.pendingReviewCount}
          </span>
          <span className="kpi-sub">
            {overview.pendingReviewCount > 0
              ? "Click to filter"
              : "All reviewed ✓"}
          </span>
        </button>

        <div className="kpi-spacer" />

        <button
          type="button"
          className="inspector-toggle"
          aria-expanded={inspectorOpen}
          title="Toggle Inspector Panel (i)"
          onClick={toggleInspector}
        >
          <span>{inspectorOpen ? "Hide Inspector" : "Show Inspector"}</span>
          <kbd>i</kbd>
        </button>
      </header>
    </>
  );
}
