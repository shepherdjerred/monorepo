import { Digits } from "@shepherdjerred/finance/client/shell/digits.tsx";
import {
  dollars,
  longMonth,
  signedDollars,
} from "@shepherdjerred/finance/client/format.ts";
import type { MonthSummary } from "@shepherdjerred/finance/server/ledger/months.ts";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { HistoryChart } from "@shepherdjerred/finance/client/shell/history-chart.tsx";

const RANGES = [
  { label: "1 year", months: 13 },
  { label: "5 years", months: 61 },
  { label: "All", months: Infinity },
] as const;

/** Net worth at the end of each month. */
export function NetWorthHistory({
  months,
  today,
}: {
  readonly months: readonly MonthSummary[];
  readonly today: string;
}) {
  const [range, setRange] = useState<number>(RANGES[0].months);
  const known = months.flatMap((month) =>
    month.netWorth === null
      ? []
      : [{ month: month.month, value: month.netWorth, change: month.change }],
  );
  if (known.length < 2) return null;
  const shown = known.slice(-Math.min(range, known.length));
  const ranges = RANGES.filter(
    ({ months: length }) => length === Infinity || length < known.length,
  );
  return (
    <section className="section">
      <div className="section-head">
        <h2>Net worth over time</h2>
        {ranges.length < 2 ? null : (
          <div className="segments" role="group" aria-label="How far back">
            {ranges.map((option) => (
              <button
                key={option.label}
                type="button"
                aria-pressed={range === option.months}
                onClick={() => {
                  setRange(option.months);
                }}
              >
                {option.label}
              </button>
            ))}
          </div>
        )}
      </div>
      <HistoryChart
        months={shown.map(({ month }) => month)}
        lines={[
          {
            name: "Net worth",
            color: "--accent",
            values: shown.map(({ value }) => value),
          },
        ]}
        label="Net worth over time"
        today={today}
      />
      <details className="more">
        <summary>Show as a table</summary>
        <table>
          <thead>
            <tr>
              <th scope="col">Month</th>
              <th scope="col">Net worth</th>
              <th scope="col">Change</th>
            </tr>
          </thead>
          <tbody>
            {shown.toReversed().map((row) => (
              <tr key={row.month}>
                <th scope="row">{longMonth(row.month, today)}</th>
                <td>
                  <Digits>{dollars(row.value)}</Digits>
                </td>
                <td>
                  {row.change === null
                    ? "Not known"
                    : signedDollars(row.change)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
      <p className="page-link">
        <Link to="/trends">See trends in everything else</Link>
      </p>
    </section>
  );
}
