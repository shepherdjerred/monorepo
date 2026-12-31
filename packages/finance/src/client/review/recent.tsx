import {
  categoryLabel,
  dayOf,
  localToday,
  plural,
  shortDay,
} from "@shepherdjerred/finance/client/format.ts";
import { DetailLink } from "@shepherdjerred/finance/client/shell/detail.tsx";
import { problemOf, useTRPC } from "@shepherdjerred/finance/client/trpc.ts";
import type {
  Recent,
  RecentItem,
} from "@shepherdjerred/finance/server/transactions/recent.ts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { amountOf } from "./settle.ts";
import { Surprises } from "./surprise-text.tsx";

function filedText({ transaction }: RecentItem): string {
  if (transaction.flagged) return "You said this looks wrong";
  if (transaction.status === "review") return "Waiting for you to check";
  return transaction.splits.length > 0
    ? "Filed as separate items"
    : `Filed in ${categoryLabel(transaction.category)}`;
}

function RecentRow({
  item,
  today,
}: {
  readonly item: RecentItem;
  readonly today: string;
}) {
  const { transaction, surprises } = item;
  return (
    <li>
      <DetailLink detail={{ tx: transaction.id }} className="recent-row">
        <span className="review-day">{shortDay(transaction.date, today)}</span>
        <span className="review-who">
          <b>{transaction.merchant}</b>
          <Surprises surprises={surprises} today={today} />
          <span>{filedText(item)}</span>
        </span>
        <span className="review-amount">{amountOf(transaction)}</span>
      </DetailLink>
    </li>
  );
}

/** Everything that arrived since a person last looked, filed or not. */
export function RecentList({
  recent,
  children,
}: {
  readonly recent: Recent;
  readonly children: ReactNode;
}) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const today = localToday();
  const markSeen = useMutation(
    trpc.review.markSeen.mutationOptions({
      onSuccess: () =>
        queryClient.invalidateQueries({
          queryKey: trpc.review.recent.queryKey(),
        }),
    }),
  );
  const { items, since, until, latestIds } = recent;
  const odd = items.filter((item) => item.surprises.length > 0).length;
  const period =
    since === null
      ? "in the last 30 days"
      : `since ${shortDay(dayOf(since), today)}`;
  return (
    <>
      <h1>
        {items.length === 0
          ? "Nothing new"
          : plural(items.length, "new transaction")}
      </h1>
      <p className="sub">
        {items.length === 0
          ? `Nothing has arrived ${period}.`
          : `Everything that arrived ${period}, also what Finance filed by itself. ${odd === 0 ? "Nothing is unusual." : `${String(odd)} ${odd === 1 ? "stands" : "stand"} out, listed first.`}`}
      </p>
      {children}
      {items.length === 0 ? null : (
        <>
          <ul className="recent">
            {items.map((item) => (
              <RecentRow key={item.transaction.id} item={item} today={today} />
            ))}
          </ul>
          <div className="recent-done">
            <button
              type="button"
              className="button primary"
              disabled={markSeen.isPending}
              onClick={() => {
                markSeen.mutate({ until, latestIds: [...latestIds] });
              }}
            >
              I have seen these
            </button>
            <p className="soft">
              Next time this list starts from here. Anything waiting to be
              checked stays in To check.
            </p>
          </div>
        </>
      )}
      {markSeen.error === null ? null : (
        <p role="alert" className="bad">
          That did not work. {problemOf(markSeen.error)}
        </p>
      )}
    </>
  );
}
