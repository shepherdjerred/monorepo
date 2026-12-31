import {
  cents,
  localToday,
  plural,
  shortDay,
} from "@shepherdjerred/finance/client/format.ts";
import {
  DetailLink,
  useCloseDetail,
} from "@shepherdjerred/finance/client/shell/detail.tsx";
import { StaleNotice } from "@shepherdjerred/finance/client/shell/load-failed.tsx";
import { Sheet } from "@shepherdjerred/finance/client/shell/sheet.tsx";
import { useEdits } from "@shepherdjerred/finance/client/shell/use-edits.ts";
import { CategoryPicker } from "@shepherdjerred/finance/client/transactions/category-picker.tsx";
import { useTRPC } from "@shepherdjerred/finance/client/trpc.ts";
import type { ReviewItem } from "@shepherdjerred/finance/server/transactions/reads.ts";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery } from "@tanstack/react-query";
import { Link, useSearch } from "@tanstack/react-router";
import { useState } from "react";

type Edits = ReturnType<typeof useEdits>;

/** Money out is the usual case, so only money in carries a sign. */
function amountOf({ transaction }: ReviewItem): string {
  return transaction.amount > 0
    ? `+${cents(transaction.amount)}`
    : cents(-transaction.amount);
}

function isSplit({ transaction }: ReviewItem): boolean {
  return transaction.splits.length > 0;
}

/** The one tap that settles an item, or null when a person has to choose. */
function quickChoice(
  item: ReviewItem,
  edits: Edits,
): { readonly label: string; readonly run: () => void } | null {
  if (isSplit(item)) {
    return {
      label: "Keep its items",
      run: () => {
        edits.approve(item.transaction);
      },
    };
  }
  const { suggestion } = item;
  return suggestion === null
    ? null
    : {
        label: suggestion.category,
        run: () => {
          edits.setCategory(item.transaction, suggestion.category);
        },
      };
}

function ReviewRow({
  item,
  isNext,
  edits,
}: {
  readonly item: ReviewItem;
  readonly isNext: boolean;
  readonly edits: Edits;
}) {
  const { transaction, suggestion, reason } = item;
  const quick = quickChoice(item, edits);
  return (
    <li className={isNext ? "review-row review-next" : "review-row"}>
      <span className="review-day">
        {shortDay(transaction.date, localToday())}
      </span>
      <DetailLink detail={{ tx: transaction.id }} className="review-who">
        <b>{transaction.merchant}</b>
        <span>{reason ?? "Finance has not seen this before."}</span>
        <span className="review-guess">
          {isSplit(item)
            ? "Split into items"
            : suggestion === null
              ? "No suggestion"
              : `Suggested: ${suggestion.category}`}
        </span>
      </DetailLink>
      <span className="review-amount">{amountOf(item)}</span>
      <span className="review-actions">
        {quick === null ? null : (
          <button
            type="button"
            className="button primary"
            aria-label={
              isSplit(item)
                ? `Keep the items of ${transaction.merchant}`
                : `Put ${transaction.merchant} in ${quick.label}`
            }
            onClick={quick.run}
          >
            {quick.label}
          </button>
        )}
        {isSplit(item) ? null : (
          <DetailLink detail={{ pick: transaction.id }} className="button">
            {quick === null ? "Choose category" : "Other"}
            <span className="visually-hidden"> for {transaction.merchant}</span>
          </DetailLink>
        )}
      </span>
    </li>
  );
}

/** Within reach of a thumb: settles the highlighted item, then the next. */
function Dock({
  item,
  edits,
  onSkip,
}: {
  readonly item: ReviewItem;
  readonly edits: Edits;
  readonly onSkip: () => void;
}) {
  const quick = quickChoice(item, edits);
  const { id, merchant } = item.transaction;
  return (
    <section className="dock" aria-label="Sort the next transaction">
      <p aria-live="polite">
        <b>{merchant}</b>, {amountOf(item)}
      </p>
      <div className="dock-buttons">
        {quick === null ? (
          <DetailLink detail={{ pick: id }} className="button primary">
            Choose a category
          </DetailLink>
        ) : (
          <button type="button" className="button primary" onClick={quick.run}>
            {isSplit(item) ? quick.label : `Put in ${quick.label}`}
          </button>
        )}
        <button type="button" className="button" onClick={onSkip}>
          Skip for now
        </button>
        <DetailLink
          detail={isSplit(item) ? { tx: id } : { pick: id }}
          className="button"
        >
          Other
        </DetailLink>
      </div>
    </section>
  );
}

function Matches({
  items,
  edits,
}: {
  readonly items: readonly ReviewItem[];
  readonly edits: Edits;
}) {
  const ids = items.flatMap((item) =>
    item.suggestion?.isMatch === true ? [item.transaction.id] : [],
  );
  if (ids.length < 2) return null;
  return (
    <section className="matches" aria-label="Matches">
      <p>
        <b>{ids.length} match what you did before.</b>{" "}
        <span className="soft">You can accept them together.</span>
      </p>
      <button
        type="button"
        className="button primary"
        onClick={() => {
          edits.acceptMatches(ids);
        }}
      >
        Accept {ids.length} matches
      </button>
    </section>
  );
}

function AllSorted() {
  return (
    <div className="page">
      <div className="empty">
        <h1>Everything is sorted</h1>
        <p className="soft">
          New transactions show up here when Finance needs you to choose a
          category.
        </p>
        <Link to="/" className="button primary">
          See this month
        </Link>
      </div>
    </div>
  );
}

function PickSheet({
  item,
  edits,
}: {
  readonly item: ReviewItem;
  readonly edits: Edits;
}) {
  const close = useCloseDetail();
  return (
    <Sheet title="Choose a category">
      <p>
        <b>{item.transaction.merchant}</b>, {amountOf(item)}
      </p>
      {item.reason === null ? null : <p className="soft">{item.reason}</p>}
      <CategoryPicker
        suggested={item.suggestion?.category}
        onPick={(category) => {
          edits.setCategory(item.transaction, category);
          close();
        }}
      />
    </Sheet>
  );
}

function Queue({ items }: { readonly items: readonly ReviewItem[] }) {
  const edits = useEdits();
  const { pick } = useSearch({ from: "__root__" });
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(new Set());
  const ordered = [
    ...items.filter((item) => !skipped.has(item.transaction.id)),
    ...items.filter((item) => skipped.has(item.transaction.id)),
  ];
  const [next] = ordered;
  if (next === undefined) return <AllSorted />;
  const picked = items.find((item) => item.transaction.id === pick);
  return (
    <div className="page review">
      <h1>{plural(items.length, "transaction")} to sort</h1>
      <p className="sub">
        They already count in your totals. Sorting them only decides which
        category they go in.
      </p>
      <Matches items={items} edits={edits} />
      <ul>
        {ordered.map((item) => (
          <ReviewRow
            key={item.transaction.id}
            item={item}
            isNext={item === next}
            edits={edits}
          />
        ))}
      </ul>
      <p className="page-link">
        <Link to="/rules">Rules for sorting transactions</Link>
      </p>
      <Dock
        item={next}
        edits={edits}
        onSkip={() => {
          const { id } = next.transaction;
          // Skipping everything starts over with the first one.
          setSkipped(
            skipped.size + 1 >= items.length
              ? new Set()
              : new Set([...skipped, id]),
          );
          globalThis.scrollTo({ top: 0 });
        }}
      />
      {picked === undefined ? null : <PickSheet item={picked} edits={edits} />}
    </div>
  );
}

/** Transactions Finance could not file by itself. */
export function ReviewPage() {
  const trpc = useTRPC();
  const list = useQuery(trpc.review.list.queryOptions());
  return (
    <LoadingBlock values={{ items: Loaded.fromQuery(list) }}>
      {({ items }, meta) => (
        <>
          <StaleNotice errors={meta.errors} />
          <Queue items={items} />
        </>
      )}
    </LoadingBlock>
  );
}
