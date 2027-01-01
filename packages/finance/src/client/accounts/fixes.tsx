/** Things only a person can put right, with the way to do it. */

import {
  cents,
  dayOf,
  localToday,
  shortDay,
} from "@shepherdjerred/finance/client/format.ts";
import {
  attentionOf,
  STATUS_LABELS,
} from "@shepherdjerred/finance/client/shell/sources.ts";
import { problemOf, useTRPC } from "@shepherdjerred/finance/client/trpc.ts";
import type { UncountedAccount } from "@shepherdjerred/finance/server/ledger/accounts-view.ts";
import type { SourceHealth } from "@shepherdjerred/finance/server/types.ts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ExternalLink } from "lucide-react";

type Fix = {
  readonly text: string;
  readonly link?: { readonly href: string };
};

const FIXES: Readonly<Record<string, Fix>> = {
  simplefin: {
    text: "Open SimpleFIN and sign in to the bank again. Finance picks up the change the next time it checks.",
    link: { href: "https://bridge.simplefin.org/" },
  },
  snaptrade: {
    text: "Open SnapTrade and reconnect the brokerage. Finance picks up the change the next time it checks.",
    link: { href: "https://dashboard.snaptrade.com/" },
  },
  walletfeed: {
    text: "Open WalletFeed on your iPhone and check that it is still sending to Finance.",
  },
};

function SourceFix({ source }: { readonly source: SourceHealth }) {
  const fix = FIXES[source.provider];
  if (fix === undefined) {
    throw new Error(`No fix is written for ${source.provider}`);
  }
  const last =
    source.lastSuccessAt === null
      ? "Never synced."
      : `Last synced ${shortDay(dayOf(source.lastSuccessAt), localToday())}.`;
  return (
    <li className="notice">
      <div>
        <h3>
          {source.name}: {STATUS_LABELS[source.status].toLowerCase()}
        </h3>
        <p>
          {last} {fix.link === undefined ? fix.text : null}
        </p>
        {source.detail === null ? null : (
          <details>
            <summary>Details</summary>
            <p>{source.detail}</p>
            {fix.link === undefined ? null : <p>{fix.text}</p>}
          </details>
        )}
      </div>
      {fix.link === undefined ? null : (
        <a
          className="button primary"
          href={fix.link.href}
          target="_blank"
          rel="noreferrer"
        >
          Reconnect
          <span className="visually-hidden">
            {" "}
            {source.name} via {source.provider}
          </span>
          <ExternalLink size={16} aria-hidden />
          <span className="visually-hidden">, opens in a new tab</span>
        </a>
      )}
    </li>
  );
}

function NewAccount({ account }: { readonly account: UncountedAccount }) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const place = useMutation(
    trpc.accounts.setStatus.mutationOptions({
      onSuccess: () => queryClient.invalidateQueries(),
    }),
  );
  return (
    <li className="notice">
      <div>
        <h3>New account: {account.name}</h3>
        <p>
          It has {cents(account.balance)}. It is not in any total until you say
          it counts.
        </p>
        {place.error === null ? null : (
          <p role="alert" className="bad">
            That did not work. {problemOf(place.error)}
          </p>
        )}
      </div>
      <div className="actions">
        <button
          type="button"
          className="button primary"
          disabled={place.isPending}
          onClick={() => {
            place.mutate({
              id: account.id,
              status: "active",
              reason: "Counted by choice",
            });
          }}
        >
          Count it
        </button>
        <button
          type="button"
          className="button"
          disabled={place.isPending}
          onClick={() => {
            place.mutate({
              id: account.id,
              status: "excluded",
              reason: "Left out by choice",
            });
          }}
        >
          Leave it out
        </button>
      </div>
    </li>
  );
}

export function Fixes({
  sources,
  uncounted,
}: {
  readonly sources: readonly SourceHealth[];
  readonly uncounted: readonly UncountedAccount[];
}) {
  const { broken, added, count } = attentionOf(sources, uncounted);
  if (count === 0) return null;
  return (
    <section id="fixes">
      <h2 className="group-head">Needs your attention</h2>
      <ul className="fixes">
        {broken.map((source) => (
          <SourceFix key={source.id} source={source} />
        ))}
        {added.map((account) => (
          <NewAccount key={account.id} account={account} />
        ))}
      </ul>
    </section>
  );
}
