import type { InvestmentReport } from "@shepherdjerred/finance/server/investments/report.ts";
import { useState } from "react";
import { HistoryChart } from "@shepherdjerred/finance/client/shell/history-chart.tsx";
import {
  cents,
  longMonth,
  signedCents,
} from "@shepherdjerred/finance/client/format.ts";

type Account = InvestmentReport["accounts"][number];
type Points = Account["points"];
const amount = (n: number | null | undefined) => (n == null ? "—" : cents(n));
const rate = (value: number | null) =>
  value === null ? "—" : (value * 100).toFixed(2) + "%";

/** Compare the balance to the opening value plus subsequent cash flows.
 * Across a gap leave the line broken and restart with a fresh baseline. */
function summarize(points: Points) {
  let growth = 0;
  let contributions = 0;
  let factor: number | null = 1;
  let estimated = false;
  let from = 0;
  const baseline: (number | null)[] = [];
  for (const [i, point] of points.entries()) {
    if (i === 0 || point.growth === null) {
      growth = 0;
      contributions = 0;
      factor = 1;
      estimated = false;
      from = i;
      baseline.push(points[i + 1]?.growth == null ? null : point.value);
      continue;
    }
    growth += point.growth;
    contributions += point.cash?.contributions ?? 0;
    factor =
      factor === null || point.rate === null ? null : factor * (1 + point.rate);
    estimated = estimated || point.estimated;
    baseline.push((point.value ?? 0) - growth);
  }
  const combined =
    from >= points.length - 1
      ? null
      : {
          from: points[from]?.month,
          growth,
          contributions,
          estimated,
          rate: factor === null ? null : factor - 1,
        };
  return { baseline, combined };
}

function History({ points, today }: { points: Points; today: string }) {
  return (
    <details className="more">
      <summary>Monthly contributions and returns</summary>
      <div
        className="portfolio-table"
        role="region"
        aria-label="Monthly investment history"
        tabIndex={0}
      >
        <table>
          <caption className="visually-hidden">
            Contributions include identified employee and employer deposits plus
            those with no source breakdown.
          </caption>
          <thead>
            <tr>
              {[
                "Month",
                "Value",
                "Contributions",
                "Employee",
                "Employer",
                "Other flows",
                "Growth",
                "Return",
              ].map((title) => (
                <th scope="col" key={title}>
                  {title}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {points.toReversed().map((p) => (
              <tr key={p.month}>
                <th scope="row">{longMonth(p.month, today)}</th>
                <td>{amount(p.value)}</td>
                <td>{amount(p.cash?.contributions)}</td>
                <td>
                  {amount(p.cash?.employee === 0 ? null : p.cash?.employee)}
                </td>
                <td>
                  {amount(p.cash?.employer === 0 ? null : p.cash?.employer)}
                </td>
                <td>{amount(p.cash?.other)}</td>
                <td>{amount(p.growth)}</td>
                <td>
                  {p.estimated && p.rate !== null ? "≈ " : ""}
                  {rate(p.rate)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="soft">
        Contributions include deposits without a source breakdown. Other flows
        include transfers, withdrawals and rollovers. A dash means unavailable.
        Approximate returns use Modified Dietz.
      </p>
    </details>
  );
}

export function Performance({
  account,
  today,
}: {
  account: Account;
  today: string;
}) {
  const [all, setAll] = useState(false);
  const points = all ? account.points : account.points.slice(-13);
  const { baseline, combined } = summarize(points);
  return (
    <section className="section">
      <div className="portfolio-head">
        <h2>{account.name} performance</h2>
        {account.points.length <= 13 ? null : (
          <button
            type="button"
            className="button"
            onClick={() => {
              setAll(!all);
            }}
          >
            {all ? "Last year" : "All history"}
          </button>
        )}
      </div>
      {combined?.from === undefined ? (
        <p className="soft">Waiting for comparable balances and cash flows.</p>
      ) : (
        <p className="sub">
          {cents(combined.contributions)} contributed and{" "}
          {signedCents(combined.growth)} growth since the end of{" "}
          {longMonth(combined.from, today)}.
          {combined.rate === null
            ? ""
            : " " +
              rate(combined.rate) +
              (combined.estimated ? " estimated" : " time-weighted") +
              " return."}
        </p>
      )}
      {points.length < 2 || !points.some((p) => p.value !== null) ? null : (
        <>
          <HistoryChart
            months={points.map((p) => p.month)}
            lines={[
              {
                name: "Account value",
                shortName: "Value",
                color: "--investments",
                values: points.map((p) => p.value),
              },
              {
                name: "Opening balance + net cash flows",
                shortName: "Funding",
                color: "--ink",
                isDashed: true,
                values: baseline,
              },
            ]}
            label="Investment value compared with starting balance plus net funding, by month"
            today={today}
          />
          <p className="soft">
            The gap shows growth after accounting for money moved in and out.
            Missing data starts a new comparison.
          </p>
        </>
      )}
      {points.length === 0 ? null : <History points={points} today={today} />}
    </section>
  );
}
