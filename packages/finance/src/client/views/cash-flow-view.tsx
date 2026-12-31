import { CashFlowSankey } from "@shepherdjerred/finance/client/components/cash-flow-sankey.tsx";
import { fmtUSD } from "@shepherdjerred/finance/client/format.ts";
import { useTRPC } from "@shepherdjerred/finance/client/trpc.ts";
import type { CashFlowPeriodId } from "@shepherdjerred/finance/server/types.ts";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";

export function CashFlowView({
  period,
}: {
  readonly period: CashFlowPeriodId;
}): ReactNode {
  const trpc = useTRPC();
  const navigate = useNavigate();

  const cfQuery = useQuery(trpc.cashflow.get.queryOptions({ period }));

  return (
    <section className="view-panel" aria-label="Cash Flow">
      <div className="sheet" style={{ flexShrink: 0 }}>
        <div className="sheet-bar">
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <h1 className="sheet-title">Cash Flow &amp; Sankey Diagram</h1>
            <span
              className="muted"
              style={{ fontSize: 11.5, whiteSpace: "nowrap" }}
            >
              Hover flows for exact share
            </span>
          </div>
          <div className="seg-group" role="group" aria-label="Cash flow period">
            {(
              [
                ["dec", "This month"],
                ["q4", "Last 3 months"],
                ["fy", "Year to date"],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                className="seg-btn"
                aria-pressed={period === key}
                onClick={() => {
                  void navigate({ to: "/cashflow", search: { period: key } });
                }}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>

      <LoadingBlock values={{ data: Loaded.fromQuery(cfQuery) }}>
        {({ data }) => (
          <>
            <div className="summary-4">
              <div className="mini-kpi">
                <div className="eyebrow">Total Income ({data.label})</div>
                <div className="mini-kpi-val pos">
                  {fmtUSD(data.incomeTotal)}
                </div>
                <div className="mono subtle" style={{ fontSize: 10.5 }}>
                  {data.rsuTotal > 0
                    ? `Plus ${fmtUSD(data.rsuTotal)} from RSU sales`
                    : "Excl. RSU sales"}
                </div>
              </div>
              <div className="mini-kpi">
                <div className="eyebrow">Total Expenses</div>
                <div className="mini-kpi-val neg">
                  -{fmtUSD(data.expenseTotal)}
                </div>
                <div className="mono subtle" style={{ fontSize: 10.5 }}>
                  Excl. transfers &amp; debt principal
                </div>
              </div>
              <div className="mini-kpi">
                <div className="eyebrow">Net Savings</div>
                <div
                  className={`mini-kpi-val ${data.netSaved < 0 ? "neg" : "pos"}`}
                >
                  {fmtUSD(data.netSaved, true)}
                </div>
                <div className="mono muted" style={{ fontSize: 10.5 }}>
                  Income minus expenses, before RSU sales
                </div>
              </div>
              <div className="mini-kpi">
                <div className="eyebrow">Savings Rate</div>
                <div className="mini-kpi-val">{data.rate}</div>
                <div className="mono subtle" style={{ fontSize: 10.5 }}>
                  {data.rateWithRsu} with RSU sales
                </div>
              </div>
            </div>

            <CashFlowSankey data={data} />

            <div className="cashflow-lower">
              <div className="sheet table-sheet">
                <div className="sheet-bar" style={{ minHeight: 34 }}>
                  <span className="eyebrow">
                    Category Spend vs. 6m Monthly Average
                  </span>
                  <span className="mono subtle" style={{ fontSize: 10 }}>
                    Excl. transfers &amp; debt principal
                  </span>
                </div>
                <div
                  className="table-scroll scroller"
                  tabIndex={0}
                  role="region"
                  aria-label="Category spend comparison"
                >
                  <table className="wb-table is-compact">
                    <thead>
                      <tr>
                        <th scope="col">Category</th>
                        <th scope="col" className="num">
                          Period
                        </th>
                        <th scope="col" className="num">
                          6m Avg
                        </th>
                        <th scope="col" className="num">
                          vs. Avg
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.cats.map((c) => {
                        const diff = c.actual - c.avg;
                        const diffPct =
                          c.avg > 0 ? Math.round((diff / c.avg) * 100) : 0;
                        const cls =
                          diff > 20 ? "neg" : diff < -20 ? "pos" : "muted";
                        return (
                          <tr key={c.name} style={{ cursor: "default" }}>
                            <td style={{ fontWeight: 500 }}>{c.name}</td>
                            <td className="num">{fmtUSD(c.actual)}</td>
                            <td className="num muted">{fmtUSD(c.avg)}</td>
                            <td className={`num ${cls}`}>
                              {diff === 0
                                ? "On avg"
                                : `${diff > 0 ? "+" : ""}${String(diffPct)}%`}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="sheet table-sheet">
                <div className="sheet-bar" style={{ minHeight: 34 }}>
                  <span className="eyebrow">Top Merchants</span>
                  <span className="mono subtle" style={{ fontSize: 10 }}>
                    {data.label}
                  </span>
                </div>
                <div
                  className="table-scroll scroller"
                  tabIndex={0}
                  role="region"
                  aria-label="Top merchants"
                >
                  <table className="wb-table is-compact">
                    <thead>
                      <tr>
                        <th scope="col">Merchant</th>
                        <th scope="col" className="num">
                          Txns
                        </th>
                        <th scope="col" className="num">
                          Spent
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.merchants.map((m) => (
                        <tr key={m.name} style={{ cursor: "default" }}>
                          <td style={{ fontWeight: 500 }}>{m.name}</td>
                          <td className="num muted">{m.txns}</td>
                          <td className="num">{fmtUSD(m.spent)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          </>
        )}
      </LoadingBlock>
    </section>
  );
}
