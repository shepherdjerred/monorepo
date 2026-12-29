import { TransactionRow } from "@shepherdjerred/finance/client/components/transaction-row.tsx";
import type { InspectorTarget } from "@shepherdjerred/finance/client/state/workbench.tsx";
import type {
  Account,
  Transaction,
} from "@shepherdjerred/finance/server/types.ts";
import type { ReactNode } from "react";

export type LedgerFilter = "all" | "review" | "auto" | "splits";

const LEDGER_FILTER_OPTIONS: readonly (readonly [LedgerFilter, string])[] = [
  ["all", "All"],
  ["review", "Needs Review"],
  ["auto", "Auto-Applied"],
  ["splits", "Splits"],
];

export function LedgerToolbar({
  search,
  effectiveAcct,
  selectedCat,
  ledgerFilter,
  accounts,
  categories,
  onSearchChange,
  onAccountChange,
  onCategoryChange,
  onFilterChange,
}: {
  readonly search: string;
  readonly effectiveAcct: string;
  readonly selectedCat: string;
  readonly ledgerFilter: LedgerFilter;
  readonly accounts: readonly Account[];
  readonly categories: readonly string[];
  readonly onSearchChange: (val: string) => void;
  readonly onAccountChange: (val: string) => void;
  readonly onCategoryChange: (val: string) => void;
  readonly onFilterChange: (val: LedgerFilter) => void;
}): ReactNode {
  return (
    <div
      style={{
        padding: "8px 14px",
        borderBottom: "1px solid var(--border-soft)",
        background: "var(--bg-subtle)",
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 8,
        flexWrap: "wrap",
        flexShrink: 0,
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 7,
          flexWrap: "wrap",
        }}
      >
        <label htmlFor="ledger-search" className="sr-only">
          Search transactions
        </label>
        <input
          id="ledger-search"
          type="search"
          className="search-input"
          placeholder="Search merchant, SKU, memo…"
          value={search}
          onChange={(e) => {
            onSearchChange(e.target.value);
          }}
        />
        <label htmlFor="ledger-acct-select" className="sr-only">
          Filter by account
        </label>
        <select
          id="ledger-acct-select"
          className="select-input"
          value={effectiveAcct}
          onChange={(e) => {
            onAccountChange(e.target.value);
          }}
        >
          <option value="all">All 29 Accounts</option>
          {accounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </select>
        <label htmlFor="ledger-cat-select" className="sr-only">
          Filter by category
        </label>
        <select
          id="ledger-cat-select"
          className="select-input"
          value={selectedCat}
          onChange={(e) => {
            onCategoryChange(e.target.value);
          }}
        >
          <option value="all">All Categories</option>
          {categories.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
      </div>

      <div className="seg-group" role="group" aria-label="Ledger status filter">
        {LEDGER_FILTER_OPTIONS.map(([key, label]) => (
          <button
            key={key}
            type="button"
            className="seg-btn"
            aria-pressed={ledgerFilter === key}
            onClick={() => {
              onFilterChange(key);
            }}
          >
            {label}
          </button>
        ))}
      </div>
    </div>
  );
}

export function LedgerTable({
  transactions,
  accounts,
  inspector,
  onSelectTx,
}: {
  readonly transactions: readonly Transaction[];
  readonly accounts: readonly Account[];
  readonly inspector: InspectorTarget;
  readonly onSelectTx: (id: string) => void;
}): ReactNode {
  const acctById = new Map(accounts.map((a) => [a.id, a]));
  return (
    <div
      className="table-scroll scroller"
      tabIndex={0}
      role="region"
      aria-label="Full transactions table"
    >
      <table className="wb-table is-compact">
        <thead>
          <tr>
            <th scope="col" className="col-date">
              Date
            </th>
            <th scope="col">Merchant</th>
            <th scope="col">Account</th>
            <th scope="col">Category</th>
            <th scope="col">Source</th>
            <th scope="col" className="col-status">
              Status
            </th>
            <th scope="col" className="num col-amt">
              Amount
            </th>
          </tr>
        </thead>
        <tbody>
          {transactions.length === 0 ? (
            <tr>
              <td
                colSpan={7}
                style={{
                  textAlign: "center",
                  padding: 26,
                  color: "var(--ink-muted)",
                }}
              >
                No transactions match your search or filters.
              </td>
            </tr>
          ) : (
            transactions.map((tx) => (
              <TransactionRow
                key={tx.id}
                tx={tx}
                accountName={acctById.get(tx.accountId)?.name ?? ""}
                isSelected={inspector.type === "tx" && inspector.id === tx.id}
                showCategory
                onSelect={onSelectTx}
              />
            ))
          )}
        </tbody>
      </table>
    </div>
  );
}
