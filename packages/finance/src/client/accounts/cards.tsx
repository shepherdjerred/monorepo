import {
  dollars,
  percentOfBps,
  plural,
} from "@shepherdjerred/finance/client/format.ts";
import { DetailLink } from "@shepherdjerred/finance/client/shell/detail.tsx";
import type { AccountView } from "@shepherdjerred/finance/server/ledger/accounts-view.ts";
import type {
  CardTotals,
  CardUse,
  CardView,
} from "@shepherdjerred/finance/server/ledger/card-limits.ts";
import { Freshness } from "./freshness.tsx";

function owedText(owed: number): string {
  return Math.round(owed) < 0
    ? `${dollars(-owed)} in your favor`
    : `${dollars(owed)} owed`;
}

/** How much of a limit is used, drawn and in words. */
export function UseBar({ use }: { readonly use: CardUse }) {
  const share = Math.min(100, use.usedBps / 100);
  return (
    <span className="use">
      <span className="use-track" aria-hidden>
        <i style={{ width: `${String(share)}%` }} />
      </span>
      <span className="use-text">
        <span>
          <b>{percentOfBps(use.usedBps)}</b> of {dollars(use.limit)} used
        </span>
        <span>
          {use.available < 0
            ? `${dollars(-use.available)} over the limit`
            : `${dollars(use.available)} available`}
        </span>
      </span>
    </span>
  );
}

function Card({
  account,
  card,
  today,
}: {
  readonly account: AccountView;
  readonly card: CardView;
  readonly today: string;
}) {
  return (
    <li className="card-row">
      <DetailLink detail={{ account: account.id }} className="card-link">
        <span className="card-head">
          <span className="row-title">{account.name}</span>
          <b>
            {account.origin === "unknown" ? "Not known" : owedText(card.owed)}
          </b>
        </span>
        {card.use === null ? null : <UseBar use={card.use} />}
        <Freshness account={account} today={today} />
      </DetailLink>
      {card.use === null ? (
        <p className="card-unknown">
          <span className="soft">Limit not known</span>
          <DetailLink detail={{ account: account.id }} className="button">
            Add limit<span className="visually-hidden"> of {account.name}</span>
          </DetailLink>
        </p>
      ) : null}
    </li>
  );
}

/** Which cards the percentage covers, when it is not all of them. */
function coverText({ cards, known }: CardTotals): string | null {
  if (known === null) {
    return "Add a limit to see how much of your credit is used.";
  }
  return known.cards === cards
    ? null
    : `This covers ${String(known.cards)} of ${plural(cards, "card")}, the ones with a known limit. They owe ${dollars(known.owed)}.`;
}

export function Cards({
  accounts,
  totals,
  today,
}: {
  readonly accounts: readonly AccountView[];
  readonly totals: CardTotals;
  readonly today: string;
}) {
  const cover = coverText(totals);
  return (
    <section>
      <h2 className="group-head">
        <span>Cards</span>
        <span>{owedText(totals.owed)}</span>
      </h2>
      <div className="card-total">
        {totals.known === null ? null : (
          <>
            <b>All cards together</b>
            <UseBar use={totals.known} />
          </>
        )}
        {cover === null ? null : <p className="soft">{cover}</p>}
      </div>
      <ul>
        {accounts.flatMap((account) =>
          account.card === null
            ? []
            : [
                <Card
                  key={account.id}
                  account={account}
                  card={account.card}
                  today={today}
                />,
              ],
        )}
      </ul>
    </section>
  );
}
