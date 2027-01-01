import { AccountPrices } from "@shepherdjerred/finance/client/benefits/overview.tsx";
import { CreditSection } from "@shepherdjerred/finance/client/credit/credit-section.tsx";
import {
  dayOf,
  dollars,
  plural,
  shortDay,
} from "@shepherdjerred/finance/client/format.ts";
import { StaleNotice } from "@shepherdjerred/finance/client/shell/load-failed.tsx";
import { Row } from "@shepherdjerred/finance/client/shell/rows.tsx";
import {
  needsAttention,
  STATUS_LABELS,
} from "@shepherdjerred/finance/client/shell/sources.ts";
import { useTRPC } from "@shepherdjerred/finance/client/trpc.ts";
import type {
  AccountGroupId,
  AccountsOverview,
} from "@shepherdjerred/finance/server/ledger/accounts-view.ts";
import type { SourceHealth } from "@shepherdjerred/finance/server/types.ts";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery } from "@tanstack/react-query";
import { Cards } from "./cards.tsx";
import { Fixes } from "./fixes.tsx";
import { Freshness } from "./freshness.tsx";

const GROUP_LABELS: Readonly<Record<AccountGroupId, string>> = {
  cash: "Cash",
  investments: "Investments",
  property: "Property",
  cards: "Cards",
  loans: "Loans",
  other: "Other",
};

function Groups({ overview }: { readonly overview: AccountsOverview }) {
  return overview.groups.map((group) =>
    group.id === "cards" && overview.cards !== null ? (
      <Cards
        key={group.id}
        accounts={group.accounts}
        totals={overview.cards}
        today={overview.today}
      />
    ) : (
      <section key={group.id}>
        <h2 className="group-head">
          <span>{GROUP_LABELS[group.id]}</span>
          <span>{dollars(group.total)}</span>
        </h2>
        <div className="rows">
          {group.accounts.map((account) => (
            <Row
              key={account.id}
              title={account.name}
              note={<Freshness account={account} today={overview.today} />}
              value={
                account.origin === "unknown"
                  ? "Not known"
                  : dollars(account.balance)
              }
              opens={{ account: account.id }}
            />
          ))}
        </div>
      </section>
    ),
  );
}

function Connections({
  sources,
  today,
}: {
  readonly sources: readonly SourceHealth[];
  readonly today: string;
}) {
  return (
    <section>
      <h2 className="group-head">Connections</h2>
      <div className="rows">
        {sources.map((source) => (
          <Row
            key={source.id}
            title={source.name}
            note={
              source.accounts.length > 0
                ? source.accounts.join(", ")
                : (source.detail ?? "No accounts")
            }
            value={
              <span
                className={needsAttention(source) ? "status bad" : "status"}
              >
                {STATUS_LABELS[source.status]}
                {source.lastSuccessAt === null ? null : (
                  <small>{shortDay(dayOf(source.lastSuccessAt), today)}</small>
                )}
              </span>
            }
          />
        ))}
      </div>
    </section>
  );
}

function NotCounted({ overview }: { readonly overview: AccountsOverview }) {
  const rows = overview.uncounted.filter((account) => !account.isNew);
  if (rows.length === 0) return null;
  return (
    <details className="more">
      <summary>{plural(rows.length, "account")} not counted</summary>
      <div className="rows">
        {rows.map((account) => (
          <Row
            key={account.id}
            title={account.name}
            note={[
              account.status === "closed" ? "Closed" : "Left out",
              ...(account.reason === null ? [] : [account.reason]),
            ].join(". ")}
            value={dollars(account.balance)}
            opens={{ account: account.id }}
          />
        ))}
      </div>
    </details>
  );
}

export function AccountsPage() {
  const trpc = useTRPC();
  const overviewQuery = useQuery(trpc.accounts.overview.queryOptions());
  const sourcesQuery = useQuery(trpc.sources.list.queryOptions());
  const scoresQuery = useQuery(trpc.credit.get.queryOptions());
  return (
    <LoadingBlock
      values={{
        overview: Loaded.fromQuery(overviewQuery),
        sources: Loaded.fromQuery(sourcesQuery),
        scores: Loaded.fromQuery(scoresQuery),
      }}
    >
      {({ overview, sources, scores }, meta) => (
        <div className="page">
          <StaleNotice errors={meta.errors} />
          <h1>
            {overview.count === 0
              ? "No accounts yet"
              : `${dollars(overview.netWorth)} across ${plural(overview.count, "account")}`}
          </h1>
          <p className="sub">
            {overview.count === 0
              ? "Accounts show up here once a connection reports them."
              : `You own ${dollars(overview.owned)} and owe ${dollars(overview.owed)}.`}
          </p>
          <div className="two">
            <div>
              <Groups overview={overview} />
              <NotCounted overview={overview} />
            </div>
            <div>
              <Fixes sources={sources} uncounted={overview.uncounted} />
              <CreditSection scores={scores} />
              <AccountPrices />
              <Connections sources={sources} today={overview.today} />
            </div>
          </div>
        </div>
      )}
    </LoadingBlock>
  );
}
