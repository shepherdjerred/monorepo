import { fmtUSD } from "@shepherdjerred/finance/client/format.ts";
import { useWorkbench } from "@shepherdjerred/finance/client/state/workbench.tsx";
import type {
  RecurringSubscription,
  RecurringUpcoming,
} from "@shepherdjerred/finance/server/types.ts";
import type { ReactNode } from "react";

type RecurringSummary = {
  readonly title: string;
  readonly amount: number;
  readonly hike: string | null;
  readonly account: string;
  readonly cadence: string;
  readonly kind: string;
  readonly due: string;
  readonly note: string;
  readonly priorMonthly: number | null;
  readonly currentMonthly: number;
};

function summarizeRecurring(
  upcoming: RecurringUpcoming | undefined,
  subscription: RecurringSubscription | undefined,
): RecurringSummary {
  const priorMonthly =
    subscription !== undefined && subscription.prev !== subscription.monthly
      ? subscription.prev
      : null;
  const currentMonthly = subscription === undefined ? 0 : subscription.monthly;

  if (upcoming !== undefined) {
    return {
      title: upcoming.merchant,
      amount: upcoming.amount,
      hike: upcoming.hike ?? null,
      account: upcoming.account,
      cadence: upcoming.cadence,
      kind: upcoming.kind,
      due: upcoming.due,
      note: upcoming.note,
      priorMonthly,
      currentMonthly,
    };
  }

  if (subscription !== undefined) {
    return {
      title: subscription.name,
      amount: -subscription.monthly,
      hike: subscription.hike,
      account: subscription.account,
      cadence: subscription.cadence,
      kind: "Subscription",
      due: "Next Cycle",
      note: subscription.note,
      priorMonthly,
      currentMonthly,
    };
  }

  return {
    title: "Recurring Item",
    amount: 0,
    hike: null,
    account: "",
    cadence: "",
    kind: "Subscription",
    due: "Next Cycle",
    note: "",
    priorMonthly: null,
    currentMonthly: 0,
  };
}

export function RecurringInspectorContent({
  upcoming,
  subscription,
}: {
  readonly upcoming: RecurringUpcoming | undefined;
  readonly subscription: RecurringSubscription | undefined;
}): ReactNode {
  const { showToast } = useWorkbench();
  const s = summarizeRecurring(upcoming, subscription);
  const hasHike = s.hike !== null;

  return (
    <>
      <div className="insp-header">
        <div className="insp-top-row">
          <span className="eyebrow">Recurring Inspector</span>
          {hasHike ? (
            <span className="st-pill hike">{s.hike}</span>
          ) : (
            <span className="st-pill auto">Active</span>
          )}
        </div>
        <h2 className="insp-title">{s.title}</h2>
        <div className="insp-sub-row">
          <span className="muted" style={{ fontSize: 11.5 }}>
            {s.cadence} · {s.account}
          </span>
          <span className={`insp-amount ${s.amount > 0 ? "pos" : ""}`}>
            {fmtUSD(s.amount, s.amount > 0)}
          </span>
        </div>
      </div>

      <div className="insp-body scroller">
        <div className={`prov-banner ${hasHike ? "terracotta" : ""}`}>
          <div className="prov-head">
            <span>
              {hasHike
                ? "Price-Change Watch Alert"
                : "Detected Recurring Series"}
            </span>
            <span>{s.kind}</span>
          </div>
          <div className="prov-desc">{s.note}</div>
        </div>

        <div className="kv-list">
          <div className="kv-row">
            <span>Annualized Impact</span>
            <span className="mono">{fmtUSD(Math.abs(s.amount) * 12)}/yr</span>
          </div>
          <div className="kv-row">
            <span>Next Expected Date</span>
            <span className="mono">{s.due}</span>
          </div>
          <div className="kv-row">
            <span>Funding Account</span>
            <span className="muted">{s.account}</span>
          </div>
          {s.priorMonthly !== null && (
            <div className="kv-row">
              <span>Prior Monthly Rate</span>
              <span className="mono muted">
                {fmtUSD(s.priorMonthly)}/mo → {fmtUSD(s.currentMonthly)}/mo
              </span>
            </div>
          )}
        </div>
      </div>

      <div className="insp-footer">
        <span className="mono muted" style={{ fontSize: 11 }}>
          Tracked via adapter + IMAP
        </span>
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => {
            showToast(`Confirmed ${s.title} recurring schedule`, false);
          }}
        >
          Mark Expected ✓
        </button>
      </div>
    </>
  );
}
