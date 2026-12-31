import {
  cents,
  dollars,
  localToday,
  shortDay,
} from "@shepherdjerred/finance/client/format.ts";
import { CheckedInput } from "@shepherdjerred/finance/client/shell/checked-input.tsx";
import { problemOf, useTRPC } from "@shepherdjerred/finance/client/trpc.ts";
import type { AccountDetail } from "@shepherdjerred/finance/server/ledger/accounts-view.ts";
import type { CardView } from "@shepherdjerred/finance/server/ledger/card-limits.ts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type SyntheticEvent, useState } from "react";

/** Dollars, however people write them, but more than nothing. */
const AMOUNT = String.raw`\s*\$?(?=[\d,.]*[1-9])[\d,]{1,15}(?:\.\d{1,2})?\s*`;

function clean(text: string): string {
  return text.replaceAll(/[$,\s]/gu, "");
}

/** Whether "available" means credit left depends on the bank: ask. */
function Reported({
  card,
  onUse,
}: {
  readonly card: CardView;
  readonly onUse: (limit: number) => void;
}) {
  if (card.reportedAvailable === null) return null;
  const limit = card.owed - card.credit + card.reportedAvailable;
  if (limit <= 0) return null;
  return (
    <div className="hint-box">
      <p>
        Your bank says {cents(card.reportedAvailable)} is available. If that is
        the credit you have left, your limit is {cents(limit)}.
      </p>
      <button
        type="button"
        className="button"
        onClick={() => {
          onUse(limit);
        }}
      >
        Fill in {dollars(limit)}
      </button>
    </div>
  );
}

function sourceText(card: CardView, today: string): string | null {
  if (card.limitSource === null || card.limitAsOf === null) return null;
  const day = shortDay(card.limitAsOf, today);
  return card.limitSource === "manual"
    ? `You entered this limit for ${day}.`
    : `Your bank sent this limit on ${day}.`;
}

/** Sets a card's limit by hand, for banks that do not send one. */
export function LimitForm({
  account,
  card,
}: {
  readonly account: AccountDetail;
  readonly card: CardView;
}) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const today = localToday();
  const [isOpen, setIsOpen] = useState(card.use === null);
  const [text, setText] = useState(
    card.use === null ? "" : card.use.limit.toFixed(2),
  );
  const [date, setDate] = useState(today);
  const save = useMutation(
    trpc.accounts.setLimit.mutationOptions({
      onSuccess: async (_result, { limit }) => {
        await queryClient.invalidateQueries();
        setIsOpen(limit === null);
        if (limit === null) setText("");
      },
    }),
  );
  const source = sourceText(card, today);
  if (!isOpen) {
    return (
      <section>
        {source === null ? null : <p className="soft">{source}</p>}
        <button
          type="button"
          className="button"
          onClick={() => {
            setIsOpen(true);
          }}
        >
          Change limit
        </button>
      </section>
    );
  }
  const submit = (event: SyntheticEvent) => {
    event.preventDefault();
    save.mutate({ id: account.id, limit: clean(text), date });
  };
  return (
    <form className="balance-form" onSubmit={submit}>
      <h3>{card.use === null ? "Add its limit" : "Change its limit"}</h3>
      {card.use === null ? (
        <p className="soft">
          Your bank does not send one. It is on your statement or in your bank's
          app.
        </p>
      ) : null}
      <Reported
        card={card}
        onUse={(limit) => {
          setText(limit.toFixed(2));
        }}
      />
      <div className="fields">
        <CheckedInput
          label="Credit limit"
          problem="Write an amount above zero, like 5,000."
          inputMode="decimal"
          autoComplete="off"
          required
          pattern={AMOUNT}
          value={text}
          onChange={(event) => {
            setText(event.target.value);
          }}
        />
        <CheckedInput
          label="As of"
          problem="Pick a day that is not in the future."
          type="date"
          required
          max={today}
          value={date}
          onChange={(event) => {
            setDate(event.target.value);
          }}
        />
        <button
          type="submit"
          className="button primary"
          disabled={save.isPending}
        >
          {save.isPending ? "Saving…" : "Save limit"}
        </button>
      </div>
      {card.use === null ? null : (
        <button
          type="button"
          className="button plain"
          disabled={save.isPending}
          onClick={() => {
            save.mutate({ id: account.id, limit: null, date: today });
          }}
        >
          Forget this limit
        </button>
      )}
      {save.error === null ? null : (
        <p role="alert" className="bad">
          That did not work. {problemOf(save.error)}
        </p>
      )}
    </form>
  );
}
