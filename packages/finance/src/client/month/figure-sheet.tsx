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
} from "@shepherdjerred/finance/server/ledger/months.ts";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery } from "@tanstack/react-query";
import { figureName } from "./bridge-scale.ts";
import { StepParts } from "./step-parts.tsx";

const FLOWS: Partial<Record<Figure, CountedFlow>> = {
  pay: "income",
  sale: "equity_sale",
  spending: "spending",
  debt: "debt_payment",
  invested: "investment",
};

const NOTES: Partial<Record<Figure, string>> = {
  sale: "Selling shares you already owned turns them into cash. It does not change your net worth, so it adds nothing to the total. Counting it is still useful for how much you kept.",
  debt: "Paying off debt is not spending: what you owe goes down by the same amount.",
  invested:
    "Money moved into investments is still yours, so it is not spending.",
};

/** Outflows read better without a minus when the title already says so. */
const OUTFLOWS = new Set<Figure>(["spending", "debt", "invested"]);

function FlowRows({
  month,
  figure,
  flow,
  group,
  today,
}: {
  readonly month: string;
  readonly figure: Figure;
  readonly flow: CountedFlow;
  readonly group: string | undefined;
  readonly today: string;
}) {
  const trpc = useTRPC();
  const rows = useQuery(
    trpc.months.rows.queryOptions({
      month,
      flow,
      ...(group === undefined ? {} : { category: group }),
    }),
  );
  const isOutflow = OUTFLOWS.has(figure);
  const note = NOTES[figure];
  return (
    <LoadingBlock values={{ rows: Loaded.fromQuery(rows) }}>
      {({ rows: { rows: items, total, usual } }) => (
        <>
          <p className="lead">{isOutflow ? cents(-total) : cents(total)}</p>
          <p className="soft">
            {plural(items.length, "transaction")} in {longMonth(month, today)}.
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
                value={isOutflow ? cents(-row.amount) : signedCents(row.amount)}
                opens={{ tx: row.transactionId }}
              />
            ))}
          </div>
        </>
      )}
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
          month={month.month}
          figure={figure}
          flow={flow}
          group={group}
          today={today}
        />
      )}
    </Sheet>
  );
}
