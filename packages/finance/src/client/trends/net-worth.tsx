import { Digits } from "@shepherdjerred/finance/client/shell/digits.tsx";
import { dollars, longMonth } from "@shepherdjerred/finance/client/format.ts";
import { HistoryChart } from "@shepherdjerred/finance/client/shell/history-chart.tsx";
import type { Trends } from "@shepherdjerred/finance/server/ledger/trends.ts";

function amount(value: number | null): string {
  return value === null ? "Not known" : dollars(value);
}

/** What is owned, what is owed, and the difference. */
export function NetWorthTrend({ trends }: { readonly trends: Trends }) {
  const { months, today } = trends;
  const first = months.find((month) => month.netWorth !== null);
  if (first === undefined) return null;
  const known = months.slice(months.indexOf(first));
  return (
    <section className="section">
      <h2>Net worth, owned and owed</h2>
      <HistoryChart
        months={months.map(({ month }) => month)}
        lines={[
          {
            name: "Owned",
            color: "--pay",
            values: months.map((month) => month.owned),
          },
          {
            name: "Net worth",
            color: "--ink",
            values: months.map((month) => month.netWorth),
          },
          {
            name: "Owed",
            color: "--spending",
            values: months.map((month) => month.owed),
          },
        ]}
        label="Net worth, what you own and what you owe at each month's end"
        today={today}
      />
      {known.length === months.length ? null : (
        <p className="soft">
          Balances start in {longMonth(first.month, today)}. Before that your
          net worth is not known.
        </p>
      )}
      <details className="more">
        <summary>Show as a table</summary>
        <table>
          <thead>
            <tr>
              <th scope="col">Month</th>
              <th scope="col">Owned</th>
              <th scope="col">Owed</th>
              <th scope="col">Net worth</th>
            </tr>
          </thead>
          <tbody>
            {known.toReversed().map((month) => (
              <tr key={month.month}>
                <th scope="row">{longMonth(month.month, today)}</th>
                <td>
                  <Digits>{amount(month.owned)}</Digits>
                </td>
                <td>
                  <Digits>{amount(month.owed)}</Digits>
                </td>
                <td>
                  <Digits>{amount(month.netWorth)}</Digits>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </section>
  );
}
