/** What one figure on the Month page is made of. */

import {
  categoryLabel,
  longMonth,
  plural,
  shortDay,
  signedCents,
  cents,
} from "@shepherdjerred/finance/client/format.ts";
import type { Figure } from "@shepherdjerred/finance/client/search.ts";
import { Row } from "@shepherdjerred/finance/client/shell/rows.tsx";
import { Sheet } from "@shepherdjerred/finance/client/shell/sheet.tsx";
import { useTRPC } from "@shepherdjerred/finance/client/trpc.ts";
import type {
  CountedFlow,
  MonthDetail,
  MonthRows,
} from "@shepherdjerred/finance/server/ledger/months.ts";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery } from "@tanstack/react-query";
import { figureName } from "./bridge-scale.ts";
import { StepParts } from "./step-parts.tsx";

const FLOWS: Partial<Record<Figure, CountedFlow>> = {
  pay: "income",
  sale: "equity_sale",
  uncounted_sale: "equity_sale",
  spending: "spending",
  debt: "debt_payment",
  invested: "investment",
};

const NOTES: Partial<Record<Figure, string>> = {
  sale: "These shares were in an investment account Finance counts, and that account fell when they were sold. Selling them turned them into cash, so it did not change your net worth. Counting it is still useful for how much you kept.",
  uncounted_sale:
    "No investment account Finance counts fell by about this much when the shares were sold, so they were not in your net worth before. The cash was new to it. This happens when shares vest and sell at once, or when the account that held them is not in Finance or was out of date.",
  debt: "Paying off debt is not spending: what you owe goes down by the same amount.",
  invested:
    "Money moved into investments is still yours, so it is not spending.",
};

/** Outflows read better without a minus when the title already says so. */
const OUTFLOWS = new Set<Figure>(["spending", "debt", "invested"]);

/** A share sale is one of two figures, so each shows only its own. */
function onlyIn(
  { bridge }: MonthDetail,
  figure: Figure,
  all: MonthRows,
): Pick<MonthRows, "rows" | "total"> {
  if (bridge === null) return all;
  const uncounted = new Set(bridge.uncountedSaleIds);
  if (figure === "sale") {
    return {
      rows: all.rows.filter((row) => !uncounted.has(row.id)),
      total: bridge.countedSale,
    };
  }
  if (figure !== "uncounted_sale") return all;
  const step = bridge.steps.find((item) => item.id === figure);
  return {
    rows: all.rows.filter((row) => uncounted.has(row.id)),
    total: step?.amount ?? 0,
  };
}

function FlowRows({
  month,
  figure,
  flow,
  group,
  today,
}: {
  readonly month: MonthDetail;
  readonly figure: Figure;
  readonly flow: CountedFlow;
  readonly group: string | undefined;
  readonly today: string;
}) {
  const trpc = useTRPC();
  const rows = useQuery(
    trpc.months.rows.queryOptions({
      month: month.month,
      flow,
      ...(group === undefined ? {} : { category: group }),
    }),
  );
  const isOutflow = OUTFLOWS.has(figure);
  const note = NOTES[figure];
  return (
    <LoadingBlock values={{ rows: Loaded.fromQuery(rows) }}>
      {({ rows: all }) => {
        const { usual } = all;
        const { rows: items, total } = onlyIn(month, figure, all);
        return (
          <>
            <p className="lead">{isOutflow ? cents(-total) : cents(total)}</p>
            <p className="soft">
              {plural(items.length, "transaction")} in{" "}
              {longMonth(month.month, today)}.
              {usual === null || !isOutflow
                ? null
                : ` The six months before averaged ${cents(-usual)}.`}
            </p>
            {note === undefined ? null : <p>{note}</p>}
            <div className="rows">
              {items.map((row) => (
                <Row
                  key={row.id}
                  title={row.merchant}
                  note={`${shortDay(row.date, today)}, ${group === undefined && figure === "spending" ? categoryLabel(row.category) : row.account}`}
                  value={
                    isOutflow ? cents(-row.amount) : signedCents(row.amount)
                  }
                  opens={{ tx: row.transactionId }}
                />
              ))}
            </div>
          </>
        );
      }}
    </LoadingBlock>
  );
}

export function FigureSheet({
  month,
  figure,
  group,
  today,
}: {
  readonly month: MonthDetail;
  readonly figure: Figure;
  readonly group: string | undefined;
  readonly today: string;
}) {
  const flow = FLOWS[figure];
  const name = group === undefined ? figureName(figure) : categoryLabel(group);
  return (
    <Sheet title={name}>
      {flow === undefined ? (
        <StepParts month={month} figure={figure} today={today} />
      ) : (
        <FlowRows
          month={month}
          figure={figure}
          flow={flow}
          group={group}
          today={today}
        />
      )}
    </Sheet>
  );
}
