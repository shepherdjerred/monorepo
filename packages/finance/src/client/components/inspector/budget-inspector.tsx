import { fmtUSD } from "@shepherdjerred/finance/client/format.ts";
import type { BudgetCategory } from "@shepherdjerred/finance/server/types.ts";
import { useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";

export function BudgetInspectorContent({
  category,
}: {
  readonly category: BudgetCategory;
}): ReactNode {
  const navigate = useNavigate();
  const avail = category.budget + category.rollover;
  const left = avail - category.spent;
  const pct = Math.min(
    100,
    Math.round((category.spent / Math.max(1, category.budget)) * 100),
  );

  return (
    <>
      <div className="insp-header">
        <div className="insp-top-row">
          <span className="eyebrow">Budget Category · {category.bucket}</span>
          <span className={`st-pill ${left >= 0 ? "auto" : "hike"}`}>
            {left >= 0
              ? `${fmtUSD(left)} left`
              : `${fmtUSD(Math.abs(left))} over`}
          </span>
        </div>
        <h2 className="insp-title">{category.name}</h2>
        <div className="insp-sub-row">
          <span className="muted" style={{ fontSize: 11.5 }}>
            December 2026 · Day 26 of 31
          </span>
          <span className="insp-amount">
            {fmtUSD(category.spent)} / {fmtUSD(category.budget)}
          </span>
        </div>
      </div>

      <div className="insp-body scroller">
        <div className="prov-banner slate">
          <div className="prov-head">
            <span>{category.bucket} Bucket Policy</span>
            <span>{pct}% used</span>
          </div>
          <div className="prov-desc">{category.note}</div>
        </div>

        <div className="pace-track" style={{ height: 10 }}>
          <div
            className={`pace-fill ${category.spent > category.budget ? "over" : ""}`}
            style={{ width: `${String(pct)}%` }}
          />
          <div className="pace-marker" style={{ left: "84%" }} />
        </div>

        <div className="kv-list">
          <div className="kv-row">
            <span>Monthly Target</span>
            <span className="mono">{fmtUSD(category.budget)}</span>
          </div>
          <div className="kv-row">
            <span>Rollover Balance</span>
            <span className="mono pos">
              {category.rollover > 0 ? `+${fmtUSD(category.rollover)}` : "$0"}
            </span>
          </div>
          <div className="kv-row">
            <span>Spent Month-to-Date</span>
            <span className="mono neg">-{fmtUSD(category.spent)}</span>
          </div>
          <div className="kv-row is-total">
            <span>Remaining Available</span>
            <span className={`mono ${left >= 0 ? "pos" : "neg"}`}>
              {fmtUSD(left, true)}
            </span>
          </div>
        </div>
      </div>

      <div className="insp-footer">
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => {
            void navigate({ to: "/budgets", search: { mode: "category" } });
          }}
        >
          Edit Target in Table
        </button>
        <button
          type="button"
          className="btn btn-forest btn-sm"
          onClick={() => {
            void navigate({
              to: "/transactions",
              search: { tab: "ledger", filter: undefined },
            });
          }}
        >
          View Transactions
        </button>
      </div>
    </>
  );
}
