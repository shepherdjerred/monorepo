import { Digits } from "@shepherdjerred/finance/client/shell/digits.tsx";
import {
  dollars,
  longMonth,
  percentOfBps,
  plural,
} from "@shepherdjerred/finance/client/format.ts";
import { HistoryChart } from "@shepherdjerred/finance/client/shell/history-chart.tsx";
import type {
  TrendMonth,
  Trends,
} from "@shepherdjerred/finance/server/ledger/trends.ts";
import { incompleteCount, incompleteNote, moneyOf } from "./figures.ts";

const FLOW_NAMES = ["Income", "Spending"] as const;

function Usual({
  trends,
  withSales,
}: {
  readonly trends: Trends;
  readonly withSales: boolean;
}) {
  const { usual } = trends;
  if (usual === null) return null;
  const { income, spending, rateBps } = moneyOf(usual.figures, withSales);
  return (
    <p>
      In a usual month <b>{dollars(income)}</b> comes in and you spend{" "}
      <b>{dollars(spending)}</b>
      {rateBps === null ? null : (
        <>
          , so you keep <b>{percentOfBps(rateBps)}</b>
        </>
      )}
      . That is the average of {plural(usual.months, "complete month")}.
    </p>
  );
}

function noteOf({ coverage }: TrendMonth): string | null {
  switch (coverage) {
    case "current":
      return "so far";
    case "partial":
      return "incomplete";
    case "missing":
    case "complete":
      return null;
  }
}

function MonthTable({
  trends,
  withSales,
}: {
  readonly trends: Trends;
  readonly withSales: boolean;
}) {
  return (
    <details className="more">
      <summary>Show as a table</summary>
      <table>
        <thead>
          <tr>
            <th scope="col">Month</th>
            <th scope="col">Income</th>
            <th scope="col">Spending</th>
            <th scope="col">Kept</th>
          </tr>
        </thead>
        <tbody>
          {trends.months.toReversed().map((month) => {
            const note = noteOf(month);
            const money =
              month.figures === null ? null : moneyOf(month.figures, withSales);
            return (
              <tr key={month.month}>
                <th scope="row">
                  {longMonth(month.month, trends.today)}
                  {note === null ? null : (
                    <span className="soft">, {note}</span>
                  )}
                </th>
                {money === null ? (
                  <td colSpan={3}>Nothing recorded</td>
                ) : (
                  <>
                    <td>
                      <Digits>{dollars(money.income)}</Digits>
                      {withSales &&
                      month.figures !== null &&
                      month.figures.equitySale > 0 ? (
                        <small className="soft" style={{ display: "block" }}>
                          {dollars(month.figures.income)} pay +{" "}
                          {dollars(month.figures.equitySale)} RSUs
                        </small>
                      ) : null}
                    </td>
                    <td>
                      <Digits>{dollars(money.spending)}</Digits>
                    </td>
                    <td>
                      <Digits>
                        {month.coverage === "complete" && money.rateBps !== null
                          ? percentOfBps(money.rateBps)
                          : "Not known"}
                      </Digits>
                    </td>
                  </>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </details>
  );
}

/** Income and spending by month, and the share of income left over. */
export function MoneyFlow({
  trends,
  withSales,
}: {
  readonly trends: Trends;
  readonly withSales: boolean;
}) {
  // The current month is not over, so its totals would look like a fall.
  const months = trends.months.filter((month) => month.coverage !== "current");
  if (months.every((month) => month.figures === null)) return null;
  const valuesOf = (
    pick: (
      money: ReturnType<typeof moneyOf>,
      month: TrendMonth,
    ) => number | null,
  ) =>
    months.map((month) =>
      month.figures === null
        ? null
        : pick(moneyOf(month.figures, withSales), month),
    );
  const chart = {
    months: months.map(({ month }) => month),
    today: trends.today,
    shaded: incompleteCount(trends),
  };
  const note = incompleteNote(trends);
  return (
    <section className="section">
      <h2>Income and spending</h2>
      <Usual trends={trends} withSales={withSales} />
      <HistoryChart
        {...chart}
        lines={[
          {
            name: FLOW_NAMES[0],
            color: "--pay",
            values: valuesOf((money) => money.income),
          },
          {
            name: FLOW_NAMES[1],
            color: "--spending",
            values: valuesOf((money) => money.spending),
          },
        ]}
        label="Income and spending in each month"
      />
      <h3>Share of income you kept</h3>
      <HistoryChart
        {...chart}
        lines={[
          {
            name: "Kept",
            color: "--accent",
            values: valuesOf((money, month) =>
              month.coverage === "complete" ? money.rateBps : null,
            ),
          },
        ]}
        unit="bps"
        roomFor={FLOW_NAMES}
        label="Share of income you kept in each month"
      />
      {note === null ? null : <p className="soft">{note}</p>}
      <MonthTable trends={trends} withSales={withSales} />
    </section>
  );
}
