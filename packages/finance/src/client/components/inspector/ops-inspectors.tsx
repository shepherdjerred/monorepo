import { fmtUSD } from "@shepherdjerred/finance/client/format.ts";
import { useWorkbench } from "@shepherdjerred/finance/client/state/workbench.tsx";
import type {
  ConnectorRow,
  ImapProvider,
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

export function ConnectorInspectorContent({
  connector,
  onVerify,
}: {
  readonly connector: ConnectorRow;
  readonly onVerify: () => void;
}): ReactNode {
  return (
    <>
      <div className="insp-header">
        <div className="insp-top-row">
          <span className="eyebrow">Adapter Diagnostics</span>
          <span className={`class-pill ${connector.cls}`}>
            {connector.clsLabel}
          </span>
        </div>
        <h2 className="insp-title">{connector.name}</h2>
        <div className="insp-sub-row">
          <span className="muted" style={{ fontSize: 11.5 }}>
            Status: {connector.status} · {connector.lastSync}
          </span>
          <span className="mono pos" style={{ fontSize: 13, fontWeight: 600 }}>
            {connector.count > 0
              ? `${String(connector.count)} accts`
              : "Enrichment"}
          </span>
        </div>
      </div>

      <div className="insp-body scroller">
        <div className="prov-banner">
          <div className="prov-head">
            <span>Coverage &amp; Precedence</span>
            <span>Swappable</span>
          </div>
          <div className="prov-desc">{connector.covers}</div>
        </div>
        <div>
          <div className="insp-sec-head">
            <span className="eyebrow">Recent Pipeline Telemetry</span>
          </div>
          <ol className="audit-list">
            {connector.logs.map((l, idx) => (
              <li
                key={l}
                className={`audit-item ${idx === connector.logs.length - 1 ? "latest" : ""}`}
              >
                <span>{l}</span>
              </li>
            ))}
          </ol>
        </div>
      </div>

      <div className="insp-footer">
        <span className="mono muted" style={{ fontSize: 11 }}>
          1Password Vault Isolated
        </span>
        <button type="button" className="btn btn-sm" onClick={onVerify}>
          Run Sync Probe
        </button>
      </div>
    </>
  );
}

export function ImapInspectorContent({
  imap,
}: {
  readonly imap: ImapProvider;
}): ReactNode {
  return (
    <>
      <div className="insp-header">
        <div className="insp-top-row">
          <span className="eyebrow">packages/mailbox · IMAP IDLE</span>
          <span className="class-pill c0">Class 0 · Isolated</span>
        </div>
        <h2 className="insp-title">{imap.name}</h2>
        <div className="insp-sub-row">
          <span className="mono muted" style={{ fontSize: 11 }}>
            {imap.host}
          </span>
          <span
            className="mono pos"
            style={{ fontSize: 12.5, fontWeight: 600 }}
          >
            {imap.parsed30d} msgs / 30d
          </span>
        </div>
      </div>

      <div className="insp-body scroller">
        <div className="prov-banner">
          <div className="prov-head">
            <span>{imap.folder}</span>
            <span>IDLE Live</span>
          </div>
          <div className="prov-desc">{imap.sources}</div>
        </div>
        <div className="kv-list">
          <div className="kv-row">
            <span>1Password Vault</span>
            <span className="mono pos">{imap.vault}</span>
          </div>
          <div className="kv-row">
            <span>Parser Policy</span>
            <span
              className="muted"
              style={{ textAlign: "right", maxWidth: 205 }}
            >
              {imap.rule}
            </span>
          </div>
          <div className="kv-row">
            <span>PII Redaction</span>
            <span className="mono pos">Pre-parse active</span>
          </div>
        </div>
      </div>

      <div className="insp-footer">
        <span className="mono pos" style={{ fontSize: 11 }}>
          ● Always-on packages/mailbox healthy
        </span>
      </div>
    </>
  );
}
