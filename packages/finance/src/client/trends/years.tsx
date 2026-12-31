import { Digits } from "@shepherdjerred/finance/client/shell/digits.tsx";
import {
  categoryLabel,
  dollars,
  percentOfBps,
  plural,
  signedDollars,
} from "@shepherdjerred/finance/client/format.ts";
import type {
  Trends,
  TrendYear,
  YearComparison,
} from "@shepherdjerred/finance/server/ledger/trends.ts";
import { useState } from "react";
import { moneyOf, monthRuns } from "./figures.ts";

const TOP_DIFFERENCES = 6;

type YearsProps = { readonly trends: Trends; readonly withSales: boolean };

function rate(bps: number | null): string {
  return bps === null ? "Not known" : percentOfBps(bps);
}

function noteOf({ months, isPartial }: TrendYear): string | null {
  if (isPartial) return `incomplete, ${monthRuns(months)}`;
  return months.length === 12 ? null : monthRuns(months);
}

/** Totals for each year, saying which months they cover. */
export function Years({ trends, withSales }: YearsProps) {
  if (trends.years.length === 0) return null;
  return (
    <section className="section">
      <h2>By year</h2>
      <table className="years">
        <thead>
          <tr>
            <th scope="col">Year</th>
            <th scope="col">Income</th>
            <th scope="col">Spending</th>
            <th scope="col">Kept</th>
          </tr>
        </thead>
        <tbody>
          {trends.years.map((year) => {
            const { income, spending, rateBps } = moneyOf(
              year.figures,
              withSales,
            );
            const note = noteOf(year);
            return (
              <tr key={year.year} className={year.isPartial ? "soft" : ""}>
                <th scope="row">
                  {year.year}
                  {note === null ? null : <small>{note}</small>}
                </th>
                <td>
                  <Digits>{dollars(income)}</Digits>
                </td>
                <td>
                  <Digits>{dollars(spending)}</Digits>
                </td>
                <td>
                  <Digits>
                    {year.isPartial ? "Not known" : rate(rateBps)}
                  </Digits>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

function Pair({
  name,
  now,
  before,
}: {
  readonly name: string;
  readonly now: number;
  readonly before: number;
}) {
  return (
    <tr>
      <th scope="row">{name}</th>
      <td>
        <Digits>{dollars(before)}</Digits>
      </td>
      <td>
        <Digits>{dollars(now)}</Digits>
      </td>
      <td>
        <Digits>{signedDollars(now - before)}</Digits>
      </td>
    </tr>
  );
}

function YearsHead({ comparison }: { readonly comparison: YearComparison }) {
  return (
    <thead>
      <tr>
        <th scope="col">
          <span className="visually-hidden">What</span>
        </th>
        <th scope="col">{comparison.against}</th>
        <th scope="col">{comparison.year}</th>
        <th scope="col">Change</th>
      </tr>
    </thead>
  );
}

function ComparisonBody({
  comparison,
  withSales,
}: {
  readonly comparison: YearComparison;
  readonly withSales: boolean;
}) {
  const now = moneyOf(comparison.now, withSales);
  const before = moneyOf(comparison.before, withSales);
  const differences = comparison.categories
    .filter((row) => Math.round(row.now - row.before) !== 0)
    .slice(0, TOP_DIFFERENCES);
  return (
    <>
      <p className="soft">
        {comparison.months.length === 12
          ? "All twelve months of both years."
          : `Only ${monthRuns(comparison.months)} of both years, ${plural(comparison.months.length, "month")} that each has in full.`}
      </p>
      <table>
        <YearsHead comparison={comparison} />
        <tbody>
          <Pair name="Income" now={now.income} before={before.income} />
          <Pair name="Spending" now={now.spending} before={before.spending} />
          <tr>
            <th scope="row">Share kept</th>
            <td>
              <Digits>{rate(before.rateBps)}</Digits>
            </td>
            <td>
              <Digits>{rate(now.rateBps)}</Digits>
            </td>
            <td>
              <Digits>
                {now.rateBps === null || before.rateBps === null
                  ? "Not known"
                  : `${now.rateBps > before.rateBps ? "+" : ""}${percentOfBps(now.rateBps - before.rateBps)}`}
              </Digits>
            </td>
          </tr>
        </tbody>
      </table>
      {differences.length === 0 ? null : (
        <>
          <h3>Where spending changed the most</h3>
          <table>
            <YearsHead comparison={comparison} />
            <tbody>
              {differences.map((row) => (
                <Pair
                  key={row.name}
                  name={categoryLabel(row.name)}
                  now={row.now}
                  before={row.before}
                />
              ))}
            </tbody>
          </table>
        </>
      )}
    </>
  );
}

/** One year against the year before it, over months both have in full. */
export function YearAgainstYear({ trends, withSales }: YearsProps) {
  const { comparisons } = trends;
  const [year, setYear] = useState<string | null>(null);
  const comparison =
    comparisons.find((option) => option.year === year) ?? comparisons[0];
  if (comparison === undefined) {
    return (
      <section className="section">
        <h2>Year against year</h2>
        <p className="soft">
          No month is complete in two years yet, so there is nothing fair to
          compare.
        </p>
      </section>
    );
  }
  return (
    <section className="section">
      <div className="section-head">
        <h2>
          {comparison.year} against {comparison.against}
        </h2>
        {comparisons.length < 2 ? null : (
          <label className="month-select">
            <span>Year</span>
            <select
              value={comparison.year}
              onChange={(event) => {
                setYear(event.target.value);
              }}
            >
              {comparisons.map((option) => (
                <option key={option.year}>{option.year}</option>
              ))}
            </select>
          </label>
        )}
      </div>
      <ComparisonBody comparison={comparison} withSales={withSales} />
    </section>
  );
}
