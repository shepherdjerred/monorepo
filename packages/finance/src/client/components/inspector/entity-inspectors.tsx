import { fmtExact, fmtUSD } from "@shepherdjerred/finance/client/format.ts";
import { useWorkbench } from "@shepherdjerred/finance/client/state/workbench.tsx";
import type {
  Account,
  HistoricalMonth,
  Transaction,
} from "@shepherdjerred/finance/server/types.ts";
import { useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";

export function MonthInspectorContent({
  month,
}: {
  readonly month: HistoricalMonth;
}): ReactNode {
  const navigate = useNavigate();
  const { inspect } = useWorkbench();
  const totalIn = month.inc + month.rsu;
  const netSave = totalIn - month.exp;
  const saveRate = ((netSave / Math.max(1, totalIn)) * 100).toFixed(1);
  const maxM =
    Math.max(1, ...month.movers.map((x) => Math.max(x.actual, x.avg))) * 1.12;

  return (
    <>
      <div className="insp-header">
        <div className="insp-top-row">
          <span className="eyebrow">Monthly Close Inspector</span>
          <span className="st-pill auto">Closed Actual</span>
        </div>
        <h2 className="insp-title">{month.full}</h2>
        <div className="insp-sub-row">
          <span className="muted" style={{ fontSize: 11.5 }}>
            Ending Net Worth · 29/29 reconciled
          </span>
          <span className="insp-amount pos">{fmtUSD(month.nw)}</span>
        </div>
      </div>

      <div className="insp-body scroller">
        <div className="insp-kpi-2x2">
          <div className="insp-kpi-box">
            <div className="eyebrow">Real Income</div>
            <div className="insp-kpi-val pos">{fmtUSD(totalIn)}</div>
          </div>
          <div className="insp-kpi-box">
            <div className="eyebrow">Real Spend</div>
            <div className="insp-kpi-val neg">-{fmtUSD(month.exp)}</div>
          </div>
          <div className="insp-kpi-box">
            <div className="eyebrow">Net Saved</div>
            <div className={`insp-kpi-val ${netSave >= 0 ? "pos" : "neg"}`}>
              {fmtUSD(netSave, true)}
            </div>
          </div>
          <div className="insp-kpi-box">
            <div className="eyebrow">Savings Rate</div>
            <div className="insp-kpi-val">{saveRate}%</div>
          </div>
        </div>

        <div className="kv-list">
          <div className="kv-row">
            <span>Workday Payroll Net (0% WA tax)</span>
            <span className="mono pos">+{fmtUSD(month.inc)}</span>
          </div>
          {month.rsu > 0 && (
            <div className="kv-row">
              <span>Quarterly RSU Vest Sales (Net)</span>
              <span className="mono pos">+{fmtUSD(month.rsu)}</span>
            </div>
          )}
          <div className="kv-row">
            <span>Total Assets ({month.short})</span>
            <span className="mono">{fmtUSD(month.assets)}</span>
          </div>
          <div className="kv-row">
            <span>Total Liabilities ({month.short})</span>
            <span className="mono neg">-{fmtUSD(month.debt)}</span>
          </div>
        </div>

        <div>
          <div className="insp-sec-head">
            <span className="eyebrow">Top Category Movers vs. Avg</span>
            <span className="mono subtle" style={{ fontSize: 10 }}>
              Tick = 6m avg
            </span>
          </div>
          <div className="cat-bar-list">
            {month.movers.map((mv) => {
              const pct = Math.min(100, (mv.actual / maxM) * 100);
              const avgPct = Math.min(98, (mv.avg / maxM) * 100);
              const over = mv.avg > 0 && mv.actual > mv.avg * 1.04;
              return (
                <div key={mv.name} className="cat-bar-row">
                  <span
                    className="muted"
                    style={{
                      whiteSpace: "nowrap",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                    }}
                  >
                    {mv.name}
                  </span>
                  <div className="cat-track">
                    <div
                      className={`cat-fill ${over ? "over" : ""}`}
                      style={{ width: `${pct.toFixed(1)}%` }}
                    />
                    {mv.avg > 0 && (
                      <div
                        className="cat-avg-mark"
                        style={{ left: `${avgPct.toFixed(1)}%` }}
                      />
                    )}
                  </div>
                  <span className="mono" style={{ textAlign: "right" }}>
                    {fmtUSD(mv.actual)}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      <div className="insp-footer">
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => {
            void navigate({ to: "/cashflow", search: { period: "dec" } });
          }}
        >
          Open Cash Flow Sankey
        </button>
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => {
            inspect({ type: "tx", id: "TX-8841" });
          }}
        >
          Review Queue
        </button>
      </div>
    </>
  );
}

export function AccountInspectorContent({
  account,
  transactions,
}: {
  readonly account: Account;
  readonly transactions: readonly Transaction[];
}): ReactNode {
  const { accountFilter, setAccountFilter, inspect } = useWorkbench();
  const isFiltered = accountFilter === account.id;
  const relTx = transactions.filter((t) => t.accountId === account.id);
  const b = Math.abs(account.balance);
  const pts = [0.88, 0.91, 0.94, 0.96, 0.985, 1].map((f, i) => ({
    x: 10 + i * 56,
    val: b * f,
  }));
  const minV = (pts[0]?.val ?? 0) * 0.96;
  const maxV = (pts[5]?.val ?? 1) * 1.03;
  const yP = (v: number) => 54 - ((v - minV) / Math.max(1, maxV - minV)) * 42;
  const sparkD = pts
    .map(
      (p, i) => `${i === 0 ? "M" : "L"} ${String(p.x)} ${yP(p.val).toFixed(1)}`,
    )
    .join(" ");
  const strokeColor = account.balance < 0 ? "#9E4735" : "#235D43";

  return (
    <>
      <div className="insp-header">
        <div className="insp-top-row">
          <span className="eyebrow">Account Inspector · {account.tier}</span>
          <span className="st-pill auto">
            <span className="dot" aria-hidden="true" />
            {account.lastSync}
          </span>
        </div>
        <h2 className="insp-title">{account.name}</h2>
        <div className="insp-sub-row">
          <span className="muted" style={{ fontSize: 11.5 }}>
            {account.connector} · {account.cred}
          </span>
          <span className={`insp-amount ${account.balance < 0 ? "neg" : ""}`}>
            {fmtUSD(account.balance)}
          </span>
        </div>
      </div>

      <div className="insp-body scroller">
        <div className={`prov-banner ${account.rescued ? "" : "slate"}`}>
          <div className="prov-head">
            <span>
              {account.rescued
                ? "Monarch Coverage Gap Rescued"
                : "100% Synced Account"}
            </span>
            <span>{fmtUSD(account.delta30d, true)} 30d</span>
          </div>
          <div className="prov-desc">{account.meta}</div>
        </div>

        <div
          style={{
            padding: "9px 10px",
            background: "var(--bg-canvas)",
            border: "1px solid var(--border)",
            borderRadius: 4,
          }}
        >
          <div className="insp-sec-head" style={{ marginBottom: 4 }}>
            <span className="eyebrow">6-Month Balance Trend</span>
            <span className="mono subtle" style={{ fontSize: 10 }}>
              Jul ’26 → Dec ’26
            </span>
          </div>
          <svg
            viewBox="0 0 300 62"
            style={{ width: "100%", height: 56, display: "block" }}
            role="img"
            aria-label="6-month balance sparkline"
          >
            <line
              x1={8}
              y1={54}
              x2={292}
              y2={54}
              stroke="#E6E3DA"
              strokeWidth={1}
            />
            <path
              d={sparkD}
              fill="none"
              stroke={strokeColor}
              strokeWidth={2}
              strokeLinecap="round"
            />
            <circle
              cx={290}
              cy={yP(pts[5]?.val ?? 0)}
              r={3.5}
              fill={strokeColor}
            />
          </svg>
        </div>

        <div>
          <div className="insp-sec-head">
            <span className="eyebrow">Recent Activity ({relTx.length})</span>
          </div>
          {relTx.length > 0 ? (
            <div className="kv-list">
              {relTx.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  className="kv-row"
                  style={{
                    background: "transparent",
                    borderLeft: 0,
                    borderRight: 0,
                    borderTop: 0,
                    cursor: "pointer",
                    width: "100%",
                    textAlign: "left",
                  }}
                  onClick={() => {
                    inspect({ type: "tx", id: t.id });
                  }}
                >
                  <span>
                    {t.merchant}
                    <span className="kv-sub">
                      {t.date} · {t.source}
                    </span>
                  </span>
                  <span className={`mono ${t.amount > 0 ? "pos" : ""}`}>
                    {fmtExact(t.amount, t.amount > 0)}
                  </span>
                </button>
              ))}
            </div>
          ) : (
            <div className="muted" style={{ fontSize: 12 }}>
              Balance &amp; holdings reconciled daily; no card spend posted this
              week.
            </div>
          )}
        </div>
      </div>

      <div className="insp-footer">
        <button
          type="button"
          className="btn btn-forest"
          style={{ width: "100%" }}
          onClick={() => {
            setAccountFilter(isFiltered ? null : account.id);
          }}
        >
          {isFiltered
            ? "Clear Activity Filter"
            : "Filter Activity to This Account"}
        </button>
      </div>
    </>
  );
}
