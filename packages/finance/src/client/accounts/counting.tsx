/** Whether an account counts, why, and changing that. */

import { CheckedInput } from "@shepherdjerred/finance/client/shell/checked-input.tsx";
import { DetailLink } from "@shepherdjerred/finance/client/shell/detail.tsx";
import { problemOf, useTRPC } from "@shepherdjerred/finance/client/trpc.ts";
import type { AccountDetail } from "@shepherdjerred/finance/server/ledger/accounts-view.ts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type SyntheticEvent, useRef, useState } from "react";

type Uncounted = "closed" | "excluded";

const CHOICES: readonly {
  readonly status: Uncounted;
  readonly label: string;
  readonly effect: string;
}[] = [
  {
    status: "closed",
    label: "It is closed",
    effect: "It stops counting from this month. Earlier months do not change.",
  },
  {
    status: "excluded",
    label: "It should never count",
    effect:
      "Its balance and transactions leave every total, in earlier months too.",
  },
];

const NOW: Readonly<
  Record<Uncounted, { readonly name: string; readonly effect: string }>
> = {
  closed: {
    name: "Closed",
    effect:
      "Its balance does not count now. The months when it was open still have it.",
  },
  excluded: {
    name: "Left out",
    effect: "Its balance and transactions are not in any total.",
  },
};

function useSetStatus(onChanged: () => void) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  return useMutation(
    trpc.accounts.setStatus.mutationOptions({
      onSuccess: async () => {
        await queryClient.invalidateQueries();
        onChanged();
      },
    }),
  );
}

function Problem({ error }: { readonly error: unknown }) {
  return error === null ? null : (
    <p role="alert" className="bad">
      That did not work. {problemOf(error)}
    </p>
  );
}

function StopCounting({
  account,
  onChanged,
}: {
  readonly account: AccountDetail;
  readonly onChanged: () => void;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const [status, setStatus] = useState<Uncounted>("closed");
  const [reason, setReason] = useState("");
  const save = useSetStatus(onChanged);
  if (!isOpen) {
    return (
      <section>
        <button
          type="button"
          className="button"
          onClick={() => {
            setIsOpen(true);
          }}
        >
          Stop counting this account
        </button>
      </section>
    );
  }
  const submit = (event: SyntheticEvent) => {
    event.preventDefault();
    save.mutate({ id: account.id, status, reason: reason.trim() });
  };
  return (
    <form className="balance-form" onSubmit={submit}>
      <h3>Stop counting this account</h3>
      <fieldset className="choices">
        <legend className="visually-hidden">What happened to it</legend>
        {CHOICES.map((choice) => (
          <label key={choice.status} className="choice">
            <input
              type="radio"
              name="status"
              value={choice.status}
              checked={status === choice.status}
              onChange={() => {
                setStatus(choice.status);
              }}
            />
            <span>
              {choice.label}
              <small>{choice.effect}</small>
            </span>
          </label>
        ))}
      </fieldset>
      <CheckedInput
        label="Reason"
        problem="Write a few words, so you know why later."
        autoComplete="off"
        required
        pattern={String.raw`.*\S.*`}
        maxLength={200}
        value={reason}
        onChange={(event) => {
          setReason(event.target.value);
        }}
      />
      <p className="soft">You can count it again at any time.</p>
      <div className="actions">
        <button
          type="submit"
          className="button primary"
          disabled={save.isPending}
        >
          {save.isPending ? "Saving…" : "Stop counting it"}
        </button>
        <button
          type="button"
          className="button plain"
          disabled={save.isPending}
          onClick={() => {
            setIsOpen(false);
          }}
        >
          Cancel
        </button>
      </div>
      <Problem error={save.error} />
    </form>
  );
}

function NotCounted({
  account,
  status,
  onChanged,
}: {
  readonly account: AccountDetail;
  readonly status: Uncounted;
  readonly onChanged: () => void;
}) {
  const save = useSetStatus(onChanged);
  const { name, effect } = NOW[status];
  return (
    <section className="hint-box">
      <h3>{name}</h3>
      {account.statusReason === null ? null : <p>{account.statusReason}</p>}
      <p className="soft">{effect}</p>
      {account.mergedInto === null ? (
        <button
          type="button"
          className="button primary"
          disabled={save.isPending}
          onClick={() => {
            save.mutate({
              id: account.id,
              status: "active",
              reason: "Counted by choice",
            });
          }}
        >
          Count it
        </button>
      ) : (
        <p>
          Its transactions are in{" "}
          <DetailLink detail={{ account: account.mergedInto.id }}>
            {account.mergedInto.name}
          </DetailLink>
          , so counting this one too would count them twice.
        </p>
      )}
      <Problem error={save.error} />
    </section>
  );
}

/** The answer takes the form's place, and the focus with it. */
export function Counting({ account }: { readonly account: AccountDetail }) {
  const place = useRef<HTMLDivElement>(null);
  const onChanged = () => {
    place.current?.focus();
  };
  return (
    <div ref={place} tabIndex={-1}>
      {account.status === "active" ? (
        <StopCounting account={account} onChanged={onChanged} />
      ) : (
        <NotCounted
          account={account}
          status={account.status}
          onChanged={onChanged}
        />
      )}
    </div>
  );
}
