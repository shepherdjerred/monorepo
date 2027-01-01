import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import type { InvestmentReport } from "@shepherdjerred/finance/server/investments/report.ts";
import { useTRPC } from "@shepherdjerred/finance/client/trpc.ts";
import { StaleNotice } from "@shepherdjerred/finance/client/shell/load-failed.tsx";
import {
  cents,
  dollars,
  shortDay,
  signedCents,
} from "@shepherdjerred/finance/client/format.ts";
import { Performance } from "./performance.tsx";

type Account = InvestmentReport["accounts"][number];

function positionsOf(accounts: Account[]) {
  return accounts
    .flatMap((account) =>
      account.positions.map((position) => ({ ...position, account })),
    )
    .toSorted((a, b) => b.value - a.value);
}

function Holdings({
  accounts,
  total,
  today,
}: {
  accounts: Account[];
  total: number;
  today: string;
}) {
  const positions = positionsOf(accounts);
  const uncovered = accounts.filter(
    (account) => account.positions.length === 0,
  );
  const difference = total - positions.reduce((sum, p) => sum + p.value, 0);
  return (
    <section className="section">
      <h2>Holdings</h2>
      {positions.length === 0 ? null : (
        <p className="soft portfolio-hint">
          Scroll right for cost basis and gains.
        </p>
      )}
      {positions.length === 0 ? null : (
        <div
          className="portfolio-table"
          role="region"
          aria-label="Current positions"
          tabIndex={0}
        >
          <table>
            <caption className="visually-hidden">
              USD holdings by account and security
            </caption>
            <thead>
              <tr>
                {[
                  "Security",
                  "Value",
                  "Shares",
                  "Price",
                  "Weight",
                  "Cost basis",
                  "Unrealized",
                ].map((title) => (
                  <th scope="col" key={title}>
                    {title}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {positions.map((position) => {
                const { account, ticker, name, shares, price, basis, value } =
                  position;
                return (
                  <tr key={account.id + "/" + ticker}>
                    <th scope="row">
                      <strong>{ticker}</strong> {name === ticker ? "" : name}
                      <small>
                        {account.name} ·{" "}
                        {account.asOf === null
                          ? "Date unknown"
                          : shortDay(account.asOf, today)}
                        {account.stale ? " · Stale" : ""}
                      </small>
                    </th>
                    <td>
                      <strong>{cents(value)}</strong>
                    </td>
                    <td>
                      {shares.toLocaleString("en-US", {
                        maximumFractionDigits: 8,
                      })}
                    </td>
                    <td>{price === null ? "—" : cents(price)}</td>
                    <td>
                      {total <= 0
                        ? "—"
                        : ((100 * value) / total).toFixed(1) + "%"}
                    </td>
                    <td>{basis === null ? "—" : cents(basis)}</td>
                    <td>{basis === null ? "—" : signedCents(value - basis)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {Math.abs(difference) < 0.005 || positions.length === 0 ? null : (
        <p className="soft">
          The balance differs from listed positions by {signedCents(difference)}
          . Cash, unlisted positions or different update dates can explain the
          gap.
        </p>
      )}
      {uncovered.length === 0 ? null : (
        <p className="soft">
          No USD positions reported for{" "}
          {uncovered.map((a) => a.name).join(", ")}.
        </p>
      )}
    </section>
  );
}

function Portfolio({ report }: { report: InvestmentReport }) {
  const [id, setId] = useState("");
  const { accounts, today } = report;
  if (accounts.length === 0)
    return <p className="soft">No active USD investment accounts.</p>;
  const selected = accounts.find((a) => a.id === id);
  const visible = selected === undefined ? accounts : [selected];
  const total = visible.reduce((sum, a) => sum + a.balance, 0);
  const focus = selected ?? accounts.find((a) => a.retirement) ?? accounts[0];
  return (
    <>
      <div className="portfolio-head">
        <strong>{dollars(total)}</strong>
        <label className="field">
          <span>Account</span>
          <select
            value={selected?.id ?? ""}
            onChange={(event) => {
              setId(event.target.value);
            }}
          >
            <option value="">All accounts</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.institution} · {a.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <ul className="portfolio-balances">
        {visible.map((account) => (
          <li key={account.id}>
            <button
              type="button"
              onClick={() => {
                setId(account.id);
              }}
            >
              <span>
                {account.name}
                <small>
                  {account.institution === null
                    ? ""
                    : account.institution + " · "}
                  {account.balanceAsOf === null
                    ? "Date unknown"
                    : shortDay(account.balanceAsOf, today)}
                  {account.stale ? " · Stale" : ""}
                </small>
              </span>
              <strong>{cents(account.balance)}</strong>
            </button>
          </li>
        ))}
      </ul>
      {focus === undefined ? null : (
        <Performance key={focus.id} account={focus} today={today} />
      )}
      <Holdings accounts={visible} total={total} today={today} />
    </>
  );
}

export function InvestmentsPage({ children }: { children?: ReactNode }) {
  const trpc = useTRPC();
  const query = useQuery(trpc.investments.get.queryOptions());
  return (
    <div className="page">
      <h1>Investments</h1>
      <LoadingBlock values={{ report: Loaded.fromQuery(query) }}>
        {({ report }, meta) => (
          <>
            <StaleNotice errors={meta.errors} />
            <Portfolio report={report} />
          </>
        )}
      </LoadingBlock>
      {children}
    </div>
  );
}
