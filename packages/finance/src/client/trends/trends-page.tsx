import { Switch } from "@base-ui/react/switch";
import { dollars, longMonth } from "@shepherdjerred/finance/client/format.ts";
import { type Range, RANGES } from "@shepherdjerred/finance/client/search.ts";
import { StaleNotice } from "@shepherdjerred/finance/client/shell/load-failed.tsx";
import { useTRPC } from "@shepherdjerred/finance/client/trpc.ts";
import type { Trends } from "@shepherdjerred/finance/server/ledger/trends.ts";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link, useSearch } from "@tanstack/react-router";
import { useId, useState } from "react";
import { CategoryTrends } from "./categories.tsx";
import { MoneyFlow } from "./money-flow.tsx";
import { NetWorthTrend } from "./net-worth.tsx";
import { ScoreTrend } from "./scores.tsx";
import { YearAgainstYear, Years } from "./years.tsx";

/** Months before the current one; null is all of them. */
const MONTHS: Readonly<Record<Range, number | null>> = {
  "6M": 6,
  "1Y": 12,
  "3Y": 36,
  All: null,
};
const RANGE_NAMES: Readonly<Record<Range, string>> = {
  "6M": "6 months",
  "1Y": "1 year",
  "3Y": "3 years",
  All: "everything there is",
};

function titleOf({ months, today }: Trends): string {
  const known = months.flatMap(({ month, netWorth }) =>
    netWorth === null ? [] : [{ month, netWorth }],
  );
  const first = known[0];
  const last = known.at(-1);
  if (first === undefined || last === undefined || first === last) {
    return "Trends";
  }
  const change = last.netWorth - first.netWorth;
  const since = `since ${longMonth(first.month, today)}`;
  if (Math.round(change) === 0) return `No change ${since}`;
  return `${change > 0 ? "Up" : "Down"} ${dollars(Math.abs(change))} ${since}`;
}

function RangeLinks({ selected }: { readonly selected: Range }) {
  return (
    <nav className="segments" aria-label="How far back">
      {RANGES.map((range) => (
        <Link
          key={range}
          to="/trends"
          search={(previous) => ({ ...previous, range })}
          replace
          resetScroll={false}
          activeProps={{}}
          aria-current={range === selected ? "true" : undefined}
        >
          {range}
          <span className="visually-hidden">, {RANGE_NAMES[range]}</span>
        </Link>
      ))}
    </nav>
  );
}

function SalesSwitch({
  checked,
  onChange,
}: {
  readonly checked: boolean;
  readonly onChange: (checked: boolean) => void;
}) {
  const id = useId();
  return (
    <span className="switch-line">
      <Switch.Root
        className="switch"
        aria-labelledby={id}
        checked={checked}
        onCheckedChange={onChange}
      >
        <Switch.Thumb className="switch-thumb" />
      </Switch.Root>
      <span id={id}>Count RSU sales as income</span>
    </span>
  );
}

/** Months and years side by side, over the range a person picks. */
export function TrendsPage() {
  const trpc = useTRPC();
  const { range = "1Y", category } = useSearch({ from: "/trends" });
  const [withSales, setWithSales] = useState(false);
  const trendsQuery = useQuery(
    trpc.trends.get.queryOptions(
      { range: MONTHS[range] },
      { placeholderData: keepPreviousData },
    ),
  );
  const scoresQuery = useQuery(trpc.credit.get.queryOptions());
  return (
    <LoadingBlock
      values={{
        trends: Loaded.fromQuery(trendsQuery),
        scores: Loaded.fromQuery(scoresQuery),
      }}
    >
      {({ trends, scores }, meta) => (
        <div className="page trends">
          <StaleNotice errors={meta.errors} />
          <h1>{titleOf(trends)}</h1>
          <div className="trend-controls">
            <RangeLinks selected={range} />
            <SalesSwitch checked={withSales} onChange={setWithSales} />
          </div>
          <div
            className={trendsQuery.isPlaceholderData ? "changing" : ""}
            aria-busy={trendsQuery.isPlaceholderData}
          >
            <NetWorthTrend trends={trends} />
            <MoneyFlow trends={trends} withSales={withSales} />
            <CategoryTrends trends={trends} selected={category} />
            <div className="two">
              <YearAgainstYear trends={trends} withSales={withSales} />
              <Years trends={trends} withSales={withSales} />
            </div>
            <ScoreTrend
              scores={scores}
              months={trends.months.map(({ month }) => month)}
            />
          </div>
        </div>
      )}
    </LoadingBlock>
  );
}
