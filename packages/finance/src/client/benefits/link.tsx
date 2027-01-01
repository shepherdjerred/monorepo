import { cents, shortDay } from "@shepherdjerred/finance/client/format.ts";
import { StaleNotice } from "@shepherdjerred/finance/client/shell/load-failed.tsx";
import { useTRPC } from "@shepherdjerred/finance/client/trpc.ts";
import type { AccountBenefits } from "@shepherdjerred/finance/engine/benefits/types.ts";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import type { BenefitEdits } from "./edits.tsx";

type Props = {
  readonly item: AccountBenefits;
  readonly edits: BenefitEdits;
  readonly fee?: boolean;
  readonly purchase?: string | undefined;
};

export function LinkTransaction(props: Props) {
  const [open, setOpen] = useState(false);
  return (
    <div className="benefit-stack">
      <button
        type="button"
        className="button"
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
        }}
      >
        {props.fee === true
          ? "Find a fee"
          : props.purchase === undefined
            ? "Find a transaction"
            : "Link a credit"}
      </button>
      {open ? (
        <Picker
          {...props}
          done={() => {
            setOpen(false);
          }}
        />
      ) : null}
    </div>
  );
}

function Picker({
  item,
  edits,
  fee,
  purchase,
  done,
}: Props & { readonly done: () => void }) {
  const trpc = useTRPC();
  const [search, setSearch] = useState("");
  const [month, setMonth] = useState("");
  const query = useQuery(
    trpc.transactions.list.queryOptions({
      accountId: item.account.id,
      limit: 100,
      ...(search === "" ? {} : { search }),
      ...(month === "" ? {} : { month }),
    }),
  );
  return (
    <div className="benefit-stack">
      <label className="field">
        <span>Search {item.account.name}</span>
        <input
          type="search"
          maxLength={200}
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
          }}
        />
      </label>
      <label className="field">
        <span>Posting month</span>
        <input
          type="month"
          value={month}
          onChange={(e) => {
            setMonth(e.target.value);
          }}
        />
      </label>
      <LoadingBlock values={{ list: Loaded.fromQuery(query) }}>
        {({ list }, meta) => {
          const eligible = list.transactions.filter(
            (t) =>
              !t.hidden &&
              !t.pending &&
              (purchase === undefined
                ? fee !== true || t.amount < 0
                : t.amount > 0),
          );
          return (
            <>
              <StaleNotice errors={meta.errors} />
              {list.total > list.transactions.length ? (
                <p className="soft">
                  Showing recent results only. Narrow your search for older
                  entries.
                </p>
              ) : null}
              {eligible.length === 0 ? (
                <p>No matching posted transactions.</p>
              ) : null}
              <ul className="benefit-picker">
                {eligible.map((t) => (
                  <li key={t.id}>
                    <button
                      type="button"
                      className="button"
                      disabled={edits.pending}
                      onClick={() => {
                        edits.decide(
                          purchase === undefined
                            ? { action: "confirm", transactionId: t.id }
                            : {
                                action: "link",
                                transactionId: purchase,
                                creditId: t.id,
                              },
                          done,
                        );
                      }}
                    >
                      {purchase === undefined ? "Confirm" : "Link"} {t.merchant}{" "}
                      · {shortDay(t.date, "")} · {cents(t.amount)}
                    </button>
                  </li>
                ))}
              </ul>
            </>
          );
        }}
      </LoadingBlock>
    </div>
  );
}
