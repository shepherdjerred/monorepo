import { useIncomeChoice } from "@shepherdjerred/finance/client/income.tsx";
import {
  categoryLabel,
  dollars,
  longMonth,
  percentOfBps,
} from "@shepherdjerred/finance/client/format.ts";
import type { DetailSearch } from "@shepherdjerred/finance/client/search.ts";
import { DetailLink } from "@shepherdjerred/finance/client/shell/detail.tsx";
import type { MonthDetail } from "@shepherdjerred/finance/server/ledger/months.ts";

const TOP_CATEGORIES = 6;

function AmountBar({
  name,
  amount,
  largest,
  opens,
  color,
}: {
  readonly name: string;
  readonly amount: number;
  readonly largest: number;
  readonly opens?: Partial<DetailSearch>;
  readonly color: string;
}) {
  const share = largest <= 0 ? 0 : Math.max(0, (100 * amount) / largest);
  const content = (
    <>
      <span className="amount-name">{name}</span>
      <span>{dollars(amount)}</span>
      <span className="amount-track" aria-hidden>
        <i style={{ width: `${String(share)}%`, background: color }} />
      </span>
    </>
  );
  return (
    <li>
      {opens === undefined ? (
        <div className="amount">{content}</div>
      ) : (
        <DetailLink detail={opens} className="amount">
          {content}
        </DetailLink>
      )}
    </li>
  );
}

function Rates({
  month,
  withSales,
}: {
  readonly month: MonthDetail;
  readonly withSales: boolean;
}) {
  const rate = withSales ? month.keptRateWithEquityBps : month.keptRateBps;
  return (
    <div className="rates">
      {rate === null ? (
        <p className="soft">No income recorded.</p>
      ) : (
        <p>
          <b>{percentOfBps(rate)}</b>
          <span>
            of {dollars(month.income + (withSales ? month.equitySale : 0))}{" "}
            income
          </span>
        </p>
      )}
      {month.equitySale > 0 ? (
        <p className="soft">
          {dollars(month.income)} pay · {dollars(month.equitySale)} net RSU
          sales{withSales ? "" : " (excluded)"}
        </p>
      ) : null}
    </div>
  );
}

function WhereKeptWent({ month }: { readonly month: MonthDetail }) {
  const { kept, debtPaid, invested, addedToCash } = month;
  const largest = Math.max(debtPaid, invested, addedToCash);
  return (
    <section>
      <h2>
        {kept >= 0
          ? `Where the ${dollars(kept)} you kept went`
          : `You spent ${dollars(-kept)} more than came in`}
      </h2>
      <ul>
        <AmountBar
          name="Debt paid down"
          amount={debtPaid}
          largest={largest}
          opens={{ figure: "debt" }}
          color="var(--accent)"
        />
        <AmountBar
          name="Invested"
          amount={invested}
          largest={largest}
          opens={{ figure: "invested" }}
          color="var(--accent)"
        />
        <AmountBar
          name={
            addedToCash < 0
              ? "Taken out of cash, or put on cards"
              : "Added to cash, after card balances"
          }
          amount={addedToCash}
          largest={largest}
          color="var(--accent)"
        />
      </ul>
    </section>
  );
}

function WhereSpendingWent({
  month,
  today,
}: {
  readonly month: MonthDetail;
  readonly today: string;
}) {
  const { categories, spending } = month;
  if (categories.length === 0) {
    return (
      <section>
        <h2>Where your spending went</h2>
        <p className="soft">
          Nothing was spent in {longMonth(month.month, today)}.
        </p>
      </section>
    );
  }
  const largest = categories[0]?.amount ?? 0;
  const bars = (rows: MonthDetail["categories"]) =>
    rows.map((category) => (
      <AmountBar
        key={category.name}
        name={categoryLabel(category.name)}
        amount={category.amount}
        largest={largest}
        opens={{ figure: "spending", group: category.name }}
        color="var(--spending)"
      />
    ));
  const rest = categories.slice(TOP_CATEGORIES);
  return (
    <section>
      <h2>Where the {dollars(spending)} you spent went</h2>
      <ul>{bars(categories.slice(0, TOP_CATEGORIES))}</ul>
      {rest.length === 0 ? null : (
        <details className="more">
          <summary>Show {rest.length} more</summary>
          <ul>{bars(rest)}</ul>
        </details>
      )}
    </section>
  );
}

export function MonthFigures(props: {
  readonly month: MonthDetail;
  readonly today: string;
}) {
  const { withSales, control } = useIncomeChoice();
  const { month } = props;
  const kept = withSales ? month.kept : month.kept - month.equitySale;
  return (
    <div className="three">
      <section>
        <h2>How much you kept</h2>
        <Rates month={month} withSales={withSales} />
        {control}
      </section>
      <WhereKeptWent
        month={{
          ...month,
          kept,
          addedToCash: kept - month.debtPaid - month.invested,
        }}
      />
      <WhereSpendingWent {...props} />
    </div>
  );
}
