import {
  localToday,
  plural,
  shortDay,
} from "@shepherdjerred/finance/client/format.ts";
import {
  DetailLink,
  useCloseDetail,
} from "@shepherdjerred/finance/client/shell/detail.tsx";
import { Sheet } from "@shepherdjerred/finance/client/shell/sheet.tsx";
import { useEdits } from "@shepherdjerred/finance/client/shell/use-edits.ts";
import { CategoryPicker } from "@shepherdjerred/finance/client/transactions/category-picker.tsx";
import type { ReviewItem } from "@shepherdjerred/finance/server/transactions/reads.ts";
import { useSearch } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { amountOf, type Edits, isSplit, settleOf } from "./settle.ts";
import { RepeatLink, Surprises } from "./surprise-text.tsx";

function CategoryLine({ item }: { readonly item: ReviewItem }) {
  const { suggestion, reason } = item;
  if (isSplit(item)) return "Split into items.";
  if (suggestion === null) return "No category suggested.";
  if (reason?.includes(suggestion.category) === true) return reason;
  return `${suggestion.category}. ${reason ?? ""}`;
}

function ReviewRow({
  item,
  isNext = false,
  edits,
}: {
  readonly item: ReviewItem;
  readonly isNext?: boolean;
  readonly edits: Edits;
}) {
  const { transaction, surprises } = item;
  const { id, merchant, flagged } = transaction;
  const settle = settleOf(item, edits);
  const today = localToday();
  return (
    <li className={isNext ? "review-row review-next" : "review-row"}>
      <span className="review-day">{shortDay(transaction.date, today)}</span>
      <DetailLink detail={{ tx: id }} className="review-who">
        <b>{merchant}</b>
        {flagged && surprises.length === 0 ? null : (
          <Surprises surprises={surprises} today={today} />
        )}
        <span className="review-guess">
          <CategoryLine item={item} />
        </span>
      </DetailLink>
      <span className="review-amount">{amountOf(transaction)}</span>
      <span className="review-actions">
        {settle === null ? (
          <DetailLink detail={{ pick: id }} className="button primary">
            Choose category
            <span className="visually-hidden"> for {merchant}</span>
          </DetailLink>
        ) : (
          <button
            type="button"
            className="button primary"
            aria-label={`${flagged ? "It is fine" : "Looks right"}: ${merchant} in ${settle.into}`}
            onClick={settle.run}
          >
            {flagged ? "It is fine" : "Looks right"}
          </button>
        )}
        {settle === null || isSplit(item) ? null : (
          <DetailLink detail={{ pick: id }} className="button">
            Other category
            <span className="visually-hidden"> for {merchant}</span>
          </DetailLink>
        )}
        {flagged ? null : (
          <button
            type="button"
            className="button plain"
            aria-label={`This looks wrong: ${merchant}`}
            onClick={() => {
              edits.setFlagged(transaction, true);
            }}
          >
            This looks wrong
          </button>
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
  const settle = settleOf(item, edits);
  const { transaction } = item;
  const { id, merchant } = transaction;
  return (
    <section className="dock" aria-label="Check the next transaction">
      <p aria-live="polite">
        <span className="dock-name">
          <b>{merchant}</b>, {amountOf(transaction)}
        </span>
        <Surprises surprises={item.surprises} today={localToday()} />
      </p>
      <div className="dock-buttons">
        {settle === null ? (
          <DetailLink detail={{ pick: id }} className="button primary">
            Choose a category
          </DetailLink>
        ) : (
          <button type="button" className="button primary" onClick={settle.run}>
            Looks right, {settle.into}
          </button>
        )}
        <button
          type="button"
          className="button"
          onClick={() => {
            edits.setFlagged(transaction, true);
          }}
        >
          Looks wrong
        </button>
        <button type="button" className="button" onClick={onSkip}>
          Skip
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

/** Settles everything ordinary at once, so only the odd ones need reading. */
function AcceptUsual({
  items,
  edits,
}: {
  readonly items: readonly ReviewItem[];
  readonly edits: Edits;
}) {
  const ids = items.flatMap((item) =>
    item.isUsual ? [item.transaction.id] : [],
  );
  if (ids.length < 2) return null;
  return (
    <section className="matches" aria-label="Nothing unusual">
      <p>
        <b>Nothing is unusual about {ids.length} of them.</b>{" "}
        <span className="soft">
          Accept them together, each in its suggested category.
        </span>
      </p>
      <button
        type="button"
        className="button primary"
        onClick={() => {
          edits.acceptUsual(ids);
        }}
      >
        Accept {ids.length}
      </button>
    </section>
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
        <b>{item.transaction.merchant}</b>, {amountOf(item.transaction)}
      </p>
      <p>
        <Surprises surprises={item.surprises} today={localToday()} />
      </p>
      {item.reason === null ? null : <p className="soft">{item.reason}</p>}
      <RepeatLink surprises={item.surprises} />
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

function Flagged({
  items,
  edits,
}: {
  readonly items: readonly ReviewItem[];
  readonly edits: Edits;
}) {
  if (items.length === 0) return null;
  return (
    <section className="flagged">
      <h2>You said {items.length === 1 ? "this looks" : "these look"} wrong</h2>
      <p className="soft">
        {items.length === 1
          ? "It stays here until you settle it, and still counts in your totals."
          : "They stay here until you settle them, and still count in your totals."}
      </p>
      <ul>
        {items.map((item) => (
          <ReviewRow key={item.transaction.id} item={item} edits={edits} />
        ))}
      </ul>
    </section>
  );
}

function subOf(items: readonly ReviewItem[]): string {
  const odd = items.filter((item) => item.surprises.length > 0).length;
  return odd === 0
    ? "Nothing here is unusual for you. They already count in your totals."
    : `${plural(odd, "transaction")} ${odd === 1 ? "stands" : "stand"} out from what you usually do. All of them already count in your totals.`;
}

/** Transactions waiting for a person, the most surprising first. */
export function Queue({
  items,
  children,
}: {
  readonly items: readonly ReviewItem[];
  readonly children: ReactNode;
}) {
  const edits = useEdits();
  const { pick } = useSearch({ from: "__root__" });
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(new Set());
  const flagged = items.filter((item) => item.transaction.flagged);
  const waiting = items.filter((item) => !item.transaction.flagged);
  const ordered = [
    ...waiting.filter((item) => !skipped.has(item.transaction.id)),
    ...waiting.filter((item) => skipped.has(item.transaction.id)),
  ];
  const next = ordered[0];
  const picked = items.find((item) => item.transaction.id === pick);
  return (
    <>
      <h1>
        {items.length === 0
          ? "Nothing needs attention"
          : `${plural(items.length, "transaction")} to check`}
      </h1>
      <p className="sub">
        {items.length === 0
          ? "Transactions that Finance could not file by itself show up here."
          : subOf(items)}
      </p>
      {children}
      <Flagged items={flagged} edits={edits} />
      <AcceptUsual items={waiting} edits={edits} />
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
      {next === undefined ? null : (
        <Dock
          item={next}
          edits={edits}
          onSkip={() => {
            const { id } = next.transaction;
            // Skipping everything starts over with the first one.
            setSkipped(
              skipped.size + 1 >= waiting.length
                ? new Set()
                : new Set([...skipped, id]),
            );
            globalThis.scrollTo({ top: 0 });
          }}
        />
      )}
      {picked === undefined ? null : <PickSheet item={picked} edits={edits} />}
    </>
  );
}
