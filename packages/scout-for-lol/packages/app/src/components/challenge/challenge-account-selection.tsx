import type { SelectableAccountIdSchema } from "@scout-for-lol/data";
import type { z } from "zod";

/** A Riot account as the form holds it, before it is checked. */
export type ChallengeAccountId = z.input<typeof SelectableAccountIdSchema>;

export type ChallengeAccountOption = {
  readonly id: ChallengeAccountId;
  readonly playerAlias: string;
  readonly accountAlias: string;
};

function toggleAccount(
  values: readonly ChallengeAccountId[],
  accountId: ChallengeAccountId,
  checked: boolean,
): ChallengeAccountId[] {
  return checked
    ? [...values, accountId]
    : values.filter((value) => value !== accountId);
}

export function ChallengeAccountSelection(props: {
  readonly accounts: readonly ChallengeAccountOption[];
  readonly name: string;
  readonly value: readonly ChallengeAccountId[];
  readonly onChange: (accountIds: ChallengeAccountId[]) => void;
}) {
  return props.accounts.map((account) => (
    <label className="flex items-center gap-2 text-sm" key={account.id}>
      <input
        type="checkbox"
        name={props.name}
        value={account.id}
        checked={props.value.includes(account.id)}
        onChange={(event) => {
          props.onChange(
            toggleAccount(props.value, account.id, event.currentTarget.checked),
          );
        }}
      />
      {account.playerAlias} · {account.accountAlias}
    </label>
  ));
}
