import { localToday } from "@shepherdjerred/finance/client/format.ts";
import { problemOf, useTRPC } from "@shepherdjerred/finance/client/trpc.ts";
import type { AccountDetail } from "@shepherdjerred/finance/server/ledger/accounts-view.ts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type SyntheticEvent, useId, useState } from "react";

const AMOUNT = /^-?\d{1,12}(?:\.\d{1,2})?$/u;

function clean(text: string): string {
  return text.replaceAll(/[$,\s]/gu, "");
}

/** Sets a balance by hand, for accounts no connection keeps up to date. */
export function BalanceForm({ account }: { readonly account: AccountDetail }) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const problemId = useId();
  const isDebt = account.group === "cards" || account.group === "loans";
  const [text, setText] = useState("");
  const [date, setDate] = useState(() => localToday());
  const save = useMutation(
    trpc.accounts.setBalance.mutationOptions({
      onSuccess: async () => {
        setText("");
        await queryClient.invalidateQueries();
      },
    }),
  );
  const amount = clean(text);
  const isValid = AMOUNT.test(amount);
  const showProblem = text !== "" && !isValid;
  const submit = (event: SyntheticEvent) => {
    event.preventDefault();
    if (!isValid || date === "") return;
    // Money owed is stored below zero; people write it without a minus.
    const balance =
      isDebt && !amount.startsWith("-") && Number(amount) !== 0
        ? `-${amount}`
        : amount;
    save.mutate({ id: account.id, balance, date });
  };
  return (
    <form className="balance-form" onSubmit={submit}>
      <h3>Update it yourself</h3>
      <div className="fields">
        <label className="field">
          <span>{isDebt ? "Amount owed" : "Balance"}</span>
          <input
            inputMode="decimal"
            autoComplete="off"
            value={text}
            aria-invalid={showProblem}
            aria-describedby={showProblem ? problemId : undefined}
            onChange={(event) => {
              setText(event.target.value);
            }}
          />
        </label>
        <label className="field">
          <span>On</span>
          <input
            type="date"
            value={date}
            max={localToday()}
            onChange={(event) => {
              setDate(event.target.value);
            }}
          />
        </label>
        <button
          type="submit"
          className="button primary"
          disabled={!isValid || date === "" || save.isPending}
        >
          {save.isPending ? "Saving…" : "Save"}
        </button>
      </div>
      {showProblem ? (
        <p id={problemId} className="bad">
          Write an amount like 1234.56.
        </p>
      ) : null}
      {save.error === null ? null : (
        <p role="alert" className="bad">
          That did not work. {problemOf(save.error)}
        </p>
      )}
      {save.isSuccess ? (
        <p role="status" className="soft">
          Saved.
        </p>
      ) : null}
    </form>
  );
}
