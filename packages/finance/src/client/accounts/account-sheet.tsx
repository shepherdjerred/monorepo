import { AccountBenefitsSection } from "@shepherdjerred/finance/client/benefits/account.tsx";
import { Digits } from "@shepherdjerred/finance/client/shell/digits.tsx";
import {
  cents,
  localToday,
  longMonth,
  shortDay,
  signedCents,
  categoryLabel,
} from "@shepherdjerred/finance/client/format.ts";
import { HistoryChart } from "@shepherdjerred/finance/client/shell/history-chart.tsx";
import { StaleNotice } from "@shepherdjerred/finance/client/shell/load-failed.tsx";
import { Row } from "@shepherdjerred/finance/client/shell/rows.tsx";
import { Sheet } from "@shepherdjerred/finance/client/shell/sheet.tsx";
import { useTRPC } from "@shepherdjerred/finance/client/trpc.ts";
import type { AccountDetail } from "@shepherdjerred/finance/server/ledger/accounts-view.ts";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { BalanceForm } from "./balance-form.tsx";
import { UseBar } from "./cards.tsx";
import { Counting } from "./counting.tsx";
import { Freshness } from "./freshness.tsx";
import { LimitForm } from "./limit-form.tsx";

const LATEST = 12;

function Latest({ accountId }: { readonly accountId: string }) {
  const trpc = useTRPC();
  const query = useQuery(
    trpc.transactions.list.queryOptions({ accountId, limit: LATEST }),
  );
  return (
    <section>
      <h3>Latest transactions</h3>
      <LoadingBlock values={{ list: Loaded.fromQuery(query) }}>
        {({ list }) =>
          list.transactions.length === 0 ? (
            <p className="soft">There are none for this account.</p>
          ) : (
            <>
              <div className="rows">
                {list.transactions.map((row) => (
                  <Row
                    key={row.id}
                    title={row.merchant}
                    note={`${shortDay(row.date, localToday())}, ${row.splits.length > 0 ? "Split into items" : categoryLabel(row.category)}`}
                    value={signedCents(row.amount)}
                    opens={{ tx: row.id }}
                  />
                ))}
              </div>
              {list.total > list.transactions.length ? (
                <p className="page-link">
                  <Link to="/transactions" search={{ in: accountId }}>
                    See all {list.total.toLocaleString("en-US")}
                  </Link>
                </p>
              ) : null}
            </>
          )
        }
      </LoadingBlock>
    </section>
  );
}

function History({ account }: { readonly account: AccountDetail }) {
  const today = localToday();
  if (account.history.length < 2) return null;
  return (
    <section>
      <HistoryChart
        months={account.history.map(({ month }) => month)}
        lines={[
          {
            name: "Balance",
            color: "--accent",
            values: account.history.map(({ balance }) => balance),
          },
        ]}
        label={`${account.name} balance over time`}
        today={today}
      />
      <details className="more">
        <summary>Show as a table</summary>
        <table>
          <thead>
            <tr>
              <th scope="col">Month</th>
              <th scope="col">Balance</th>
            </tr>
          </thead>
          <tbody>
            {account.history.toReversed().map(({ month, balance }) => (
              <tr key={month}>
                <th scope="row">{longMonth(month, today)}</th>
                <td>
                  <Digits>{cents(balance)}</Digits>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </section>
  );
}

function Body({ account }: { readonly account: AccountDetail }) {
  const place = [
    ...(account.institution === null ? [] : [account.institution]),
    ...(account.mask === null ? [] : [`ending in ${account.mask}`]),
  ].join(", ");
  const isDebt = account.group === "cards" || account.group === "loans";
  const isInFavor = isDebt && account.balance > 0;
  return (
    <>
      <p className="lead">
        {account.origin === "unknown" ? "Not known" : cents(account.balance)}
        {isInFavor ? " in your favor" : null}
      </p>
      {place === "" ? null : <p className="soft">{place}</p>}
      <p>
        <Freshness account={account} today={localToday()} />
      </p>
      {account.status === "active" ? null : (
        <p className="soft">
          {account.status === "closed" ? "Closed" : "Left out"}, so it does not
          count now.
        </p>
      )}
      {account.card === null ? null : (
        <>
          {account.card.use === null ? null : <UseBar use={account.card.use} />}
          <LimitForm account={account} card={account.card} />
        </>
      )}
      <AccountBenefitsSection id={account.id} />
      <History account={account} />
      {account.origin === "synced" && !account.isOld ? null : (
        <BalanceForm account={account} />
      )}
      <Latest accountId={account.id} />
      <Counting account={account} />
    </>
  );
}

export function AccountSheet({ id }: { readonly id: string }) {
  const trpc = useTRPC();
  const query = useQuery(
    trpc.accounts.get.queryOptions({ id }, { retry: false }),
  );
  return (
    <Sheet title={query.data?.name ?? "Account"}>
      <LoadingBlock values={{ account: Loaded.fromQuery(query) }}>
        {({ account }, meta) => (
          <>
            <StaleNotice errors={meta.errors} />
            <Body account={account} />
          </>
        )}
      </LoadingBlock>
    </Sheet>
  );
}
