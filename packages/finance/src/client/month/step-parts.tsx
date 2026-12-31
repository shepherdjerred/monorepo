/** The parts of a step that comes from balances rather than transactions. */

import {
  longMonth,
  signedCents,
} from "@shepherdjerred/finance/client/format.ts";
import type { Figure } from "@shepherdjerred/finance/client/search.ts";
import { Row } from "@shepherdjerred/finance/client/shell/rows.tsx";
import type { MonthDetail } from "@shepherdjerred/finance/server/ledger/months.ts";

type Part = NonNullable<
  MonthDetail["bridge"]
>["steps"][number]["parts"][number];

const EXPLANATIONS: Partial<Record<Figure, string>> = {
  investments:
    "How much your investment accounts changed, leaving out money you moved in and adding back shares you sold. It includes the market, and any new shares you were given.",
  property: "What you own was given a new value this month.",
  accounts:
    "Finance started or stopped counting these accounts this month. Your net worth moved because of that, not because you gained or lost money.",
  other:
    "Balances moved by more, or less, than the transactions Finance has seen. A missing or late transaction, loan interest, or a balance typed in by hand can all do this.",
};

const PART_LABELS: Readonly<
  Record<
    Exclude<Part["kind"], "account">,
    { readonly title: string; readonly note?: string }
  >
> = {
  money_moved_in: {
    title: "Money you moved in",
    note: "Taken out here: it was already yours",
  },
  sale_proceeds: {
    title: "Shares you sold",
    note: "Added back: the money is now in cash",
  },
  loans: {
    title: "Loans",
    note: "Interest, and payments the loan balance has not caught up with",
  },
  one_sided_moves: {
    title: "Transfers seen on one side only",
    note: "Money left one account and has not shown up in another",
  },
};

function PartRow({
  part,
  figure,
}: {
  readonly part: Part;
  readonly figure: Figure;
}) {
  const value = signedCents(part.amount);
  if (part.kind !== "account") {
    return <Row {...PART_LABELS[part.kind]} value={value} />;
  }
  if (part.accountId === null || part.name === null) {
    throw new Error("An account's part must name the account");
  }
  return (
    <Row
      title={part.name}
      note={
        figure === "other"
          ? "Not matched by its transactions"
          : "Change in balance"
      }
      value={value}
      opens={{ account: part.accountId }}
    />
  );
}

export function StepParts({
  month,
  figure,
  today,
}: {
  readonly month: MonthDetail;
  readonly figure: Figure;
  readonly today: string;
}) {
  const step = month.bridge?.steps.find((item) => item.id === figure);
  const name = longMonth(month.month, today);
  if (step === undefined) {
    return <p className="soft">There was none of this in {name}.</p>;
  }
  return (
    <>
      <p className="lead">{signedCents(step.amount)}</p>
      <p className="soft">In {name}.</p>
      <p>{EXPLANATIONS[figure]}</p>
      <div className="rows">
        {step.parts.map((part) => (
          <PartRow
            key={part.accountId ?? part.kind}
            part={part}
            figure={figure}
          />
        ))}
      </div>
    </>
  );
}
