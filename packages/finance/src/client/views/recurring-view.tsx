import { fmtUSD } from "@shepherdjerred/finance/client/format.ts";
import { useWorkbench } from "@shepherdjerred/finance/client/state/workbench.tsx";
import { useTRPC } from "@shepherdjerred/finance/client/trpc.ts";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";

export function RecurringView(): ReactNode {
  const { inspector, inspect } = useWorkbench();
  const trpc = useTRPC();
  const recurringQuery = useQuery(trpc.recurring.list.queryOptions());

  return (
    <section
      className="view-panel"
      aria-label="Recurring Bills and Subscriptions"
    >
      <LoadingBlock values={{ data: Loaded.fromQuery(recurringQuery) }}>
        {({ data }) => (
          <>
            <div className="summary-4">
              <div className="mini-kpi">
                <div className="eyebrow">Monthly Fixed Recurring</div>
                <div className="mini-kpi-val">
                  {fmtUSD(data.monthlyFixedTotal)}
                  <span className="muted" style={{ fontSize: 13 }}>
                    /mo
                  </span>
                </div>
                <div className="mono subtle" style={{ fontSize: 10.5 }}>
                  Rent + Audi + USAA + Subs
                </div>
              </div>
              <div className="mini-kpi">
                <div className="eyebrow">Active Subscriptions</div>
                <div className="mini-kpi-val">
                  {fmtUSD(data.activeSubsMonthly)}
                  <span className="muted" style={{ fontSize: 13 }}>
                    /mo
                  </span>
                </div>
                <div className="mono muted" style={{ fontSize: 10.5 }}>
                  {fmtUSD(data.activeSubsMonthly * 12)} / year ·{" "}
                  {data.subscriptions.length} active
                </div>
              </div>
              <div className="mini-kpi">
                <div className="eyebrow">Upcoming Next 14d</div>
                <div className="mini-kpi-val">
                  {fmtUSD(data.upcomingNext14d)}
                </div>
                <div className="mono muted" style={{ fontSize: 10.5 }}>
                  5 bills (excl. Jan 1 rent)
                </div>
              </div>
              <div className="mini-kpi">
                <div className="eyebrow">Price-Change Watch</div>
                <div className="mini-kpi-val neg">
                  {data.priceHikeAlerts} Alert
                </div>
                <div className="mono neg" style={{ fontSize: 10.5 }}>
                  Apple One +$3/mo caught
                </div>
              </div>
            </div>

            <div className="recurring-split">
              <div className="sheet table-sheet">
                <div className="sheet-bar" style={{ minHeight: 36 }}>
                  <h1 className="sheet-title">
                    Upcoming Timeline (Dec 27 → Jan 15)
                  </h1>
                  <span className="mono subtle" style={{ fontSize: 10.5 }}>
                    Click row to inspect
                  </span>
                </div>
                <div
                  className="table-scroll scroller"
                  tabIndex={0}
                  role="region"
                  aria-label="Upcoming recurring timeline"
                >
                  <table className="wb-table is-compact">
                    <thead>
                      <tr>
                        <th scope="col" className="col-date">
                          Due
                        </th>
                        <th scope="col">Merchant / Bill</th>
                        <th scope="col">Account</th>
                        <th scope="col" className="num">
                          Amount
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.upcoming.map((r) => {
                        const isSel =
                          inspector.type === "recurring" &&
                          inspector.id === r.id;
                        return (
                          <tr
                            key={r.id}
                            className={isSel ? "is-selected" : undefined}
                            onClick={() => {
                              inspect({ type: "recurring", id: r.id });
                            }}
                          >
                            <td className="mono subtle col-date">{r.due}</td>
                            <td>
                              <span style={{ fontWeight: 500 }}>
                                {r.merchant}
                              </span>
                              {r.hike !== undefined && (
                                <span
                                  className="src-badge terracotta"
                                  style={{ marginLeft: 5 }}
                                >
                                  {r.hike}
                                </span>
                              )}
                            </td>
                            <td className="muted">{r.account}</td>
                            <td
                              className={`num ${r.amount > 0 ? "pos" : ""}`}
                              style={{ fontWeight: 600 }}
                            >
                              {fmtUSD(r.amount, r.amount > 0)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="sheet table-sheet">
                <div className="sheet-bar" style={{ minHeight: 36 }}>
                  <h2 className="sheet-title">
                    Subscriptions &amp; Price Watch
                  </h2>
                  <span className="st-pill hike">
                    {data.priceHikeAlerts} price hike
                  </span>
                </div>
                <div
                  className="table-scroll scroller"
                  tabIndex={0}
                  role="region"
                  aria-label="Active subscriptions"
                >
                  <table className="wb-table is-compact">
                    <thead>
                      <tr>
                        <th scope="col">Service</th>
                        <th scope="col">Watch</th>
                        <th scope="col" className="num">
                          Monthly
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.subscriptions.map((s) => {
                        const isSel =
                          inspector.type === "recurring" &&
                          inspector.id === s.id;
                        return (
                          <tr
                            key={s.id}
                            className={isSel ? "is-selected" : undefined}
                            onClick={() => {
                              inspect({ type: "recurring", id: s.id });
                            }}
                          >
                            <td>
                              <div style={{ fontWeight: 500 }}>{s.name}</div>
                              <div
                                className="subtle"
                                style={{ fontSize: 10.5 }}
                              >
                                {s.account}
                              </div>
                            </td>
                            <td>
                              {s.hike === null ? (
                                <span className="st-pill auto">Steady</span>
                              ) : (
                                <span className="st-pill hike">
                                  {s.hike} hike
                                </span>
                              )}
                            </td>
                            <td className="num" style={{ fontWeight: 600 }}>
                              {fmtUSD(s.monthly)}/mo
                            </td>
                          </tr>
                        );
                      })}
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
