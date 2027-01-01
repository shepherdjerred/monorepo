import { Digits } from "@shepherdjerred/finance/client/shell/digits.tsx";
import {
  categoryLabel,
  dollars,
  longMonth,
} from "@shepherdjerred/finance/client/format.ts";
import { HistoryChart } from "@shepherdjerred/finance/client/shell/history-chart.tsx";
import type {
  TrendCategory,
  Trends,
} from "@shepherdjerred/finance/server/ledger/trends.ts";
import { Link } from "@tanstack/react-router";
import { incompleteCount, incompleteNote } from "./figures.ts";

const TOP_CATEGORIES = 8;
const WIDTH = 100;
const HEIGHT = 24;

/** The shape only: the chart above has the amounts. */
function Sparkline({
  values,
  isSelected,
}: {
  readonly values: readonly (number | null)[];
  readonly isSelected: boolean;
}) {
  const largest = Math.max(1, ...values.map((value) => value ?? 0));
  const width = WIDTH / Math.max(values.length, 1);
  return (
    <svg
      className="spark"
      viewBox={`0 0 ${String(WIDTH)} ${String(HEIGHT)}`}
      preserveAspectRatio="none"
      aria-hidden
    >
      {values.map((value, index) => {
        const height = (HEIGHT * Math.max(0, value ?? 0)) / largest;
        return height === 0 ? null : (
          <rect
            // Months keep their place, so the place names them.
            key={`month-${String(index)}`}
            x={index * width}
            y={HEIGHT - height}
            width={width * 0.7}
            height={height}
            fill={isSelected ? "var(--spending)" : "var(--edge)"}
          />
        );
      })}
    </svg>
  );
}

function CategoryLink({
  category,
  isSelected,
  drawn,
}: {
  readonly category: TrendCategory;
  readonly isSelected: boolean;
  readonly drawn: number;
}) {
  return (
    <li>
      <Link
        to="/trends"
        search={(previous) => ({ ...previous, category: category.name })}
        replace
        resetScroll={false}
        aria-current={isSelected ? "true" : undefined}
        activeProps={{}}
        className="trend-category"
      >
        <span>{categoryLabel(category.name)}</span>
        <Sparkline
          values={category.byMonth.slice(0, drawn)}
          isSelected={isSelected}
        />
        <span>
          {category.average === null ? (
            "Not known"
          ) : (
            <>
              {dollars(category.average)}
              <span className="visually-hidden"> in a usual month</span>
            </>
          )}
        </span>
      </Link>
    </li>
  );
}

function CategoryTable({
  category,
  trends,
}: {
  readonly category: TrendCategory;
  readonly trends: Trends;
}) {
  return (
    <details className="more">
      <summary>Show as a table</summary>
      <table>
        <thead>
          <tr>
            <th scope="col">Month</th>
            <th scope="col">{categoryLabel(category.name)}</th>
          </tr>
        </thead>
        <tbody>
          {trends.months
            .map(({ month }, index) => ({
              month,
              spent: category.byMonth[index] ?? null,
            }))
            .toReversed()
            .map(({ month, spent }) => (
              <tr key={month}>
                <th scope="row">{longMonth(month, trends.today)}</th>
                <td>
                  <Digits>
                    {spent === null ? "Nothing recorded" : dollars(spent)}
                  </Digits>
                </td>
              </tr>
            ))}
        </tbody>
      </table>
    </details>
  );
}

/** Spending by category: all of them in a list, one drawn in full. */
export function CategoryTrends({
  trends,
  selected,
}: {
  readonly trends: Trends;
  readonly selected: string | undefined;
}) {
  const { categories } = trends;
  const shown =
    categories.find(({ name }) => name === selected) ?? categories[0];
  if (shown === undefined) return null;
  const months = trends.months.filter((month) => month.coverage !== "current");
  const links = (rows: readonly TrendCategory[]) =>
    rows.map((category) => (
      <CategoryLink
        key={category.name}
        category={category}
        isSelected={category === shown}
        drawn={months.length}
      />
    ));
  const rest = categories.slice(TOP_CATEGORIES);
  const note = incompleteNote(trends);
  return (
    <section className="section">
      <h2>Spending by category</h2>
      <div className="two trend-categories">
        <div>
          <h3 aria-live="polite">
            {categoryLabel(shown.name)}
            {shown.average === null
              ? null
              : `, ${dollars(shown.average)} in a usual month`}
          </h3>
          <HistoryChart
            months={months.map(({ month }) => month)}
            lines={[
              {
                name: categoryLabel(shown.name),
                color: "--spending",
                values: shown.byMonth.slice(0, months.length),
              },
            ]}
            label={`Spending on ${categoryLabel(shown.name)} in each month`}
            today={trends.today}
            shaded={incompleteCount(trends)}
          />
          {note === null ? null : (
            <p className="soft">Shaded months are incomplete.</p>
          )}
          {shown.name === "Rent" ? (
            <p className="soft">
              By month owed. Transactions show the original payment date.
            </p>
          ) : null}
          {shown.breakdown === undefined ? null : (
            <section>
              <h3>AI spending in this range</h3>
              <dl>
                {shown.breakdown.map(({ label, amount }) => (
                  <div className="breakdown" key={label}>
                    <dt>{label}</dt>
                    <dd>{dollars(amount)}</dd>
                  </div>
                ))}
              </dl>
            </section>
          )}
          <CategoryTable category={shown} trends={trends} />
        </div>
        <div>
          <ul aria-label="Categories, with what each takes in a usual month">
            {links(categories.slice(0, TOP_CATEGORIES))}
          </ul>
          {rest.length === 0 ? null : (
            <details className="more" open={rest.includes(shown)}>
              <summary>Show {rest.length} more</summary>
              <ul>{links(rest)}</ul>
            </details>
          )}
        </div>
      </div>
    </section>
  );
}
