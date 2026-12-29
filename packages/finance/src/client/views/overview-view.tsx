import { HistoricalRibbon } from "@shepherdjerred/finance/client/components/historical-ribbon.tsx";
import { TransactionRow } from "@shepherdjerred/finance/client/components/transaction-row.tsx";
import { useWorkbench } from "@shepherdjerred/finance/client/state/workbench.tsx";
import { useTRPC } from "@shepherdjerred/finance/client/trpc.ts";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";

type OvFilter = "all" | "review" | "enriched";

export function OverviewView(): ReactNode {
  const {
    inspector,
    inspect,
    selectedMonthId,
    setSelectedMonthId,
    accountFilter,
  } = useWorkbench();
  const trpc = useTRPC();
  const [ovFilter, setOvFilter] = useState<OvFilter>("all");

  const overviewQuery = useQuery(trpc.overview.get.queryOptions());
  const accountsQuery = useQuery(trpc.accounts.list.queryOptions({}));
  const txQuery = useQuery(
    trpc.transactions.list.queryOptions({
      accountId: accountFilter ?? undefined,
      status: ovFilter,
    }),
  );

  return (
    <section className="view-panel" aria-label="Overview">
      <LoadingBlock values={{ overview: Loaded.fromQuery(overviewQuery) }}>
        {({ overview }) => (
          <HistoricalRibbon
            allMonths={overview.months}
            selectedMonthId={selectedMonthId}
            onSelectMonth={(mId) => {
              setSelectedMonthId(mId);
              inspect({ type: "month", id: mId });
            }}
          />
        )}
      </LoadingBlock>

      <div className="sheet table-sheet">
        <LoadingBlock
          values={{
            txData: Loaded.fromQuery(txQuery),
            accounts: Loaded.fromQuery(accountsQuery),
          }}
        >
          {({ txData, accounts }) => {
            const acctById = new Map(accounts.accounts.map((a) => [a.id, a]));
            return (
              <>
                <div className="sheet-bar">
                  <div
                    style={{ display: "flex", alignItems: "center", gap: 10 }}
                  >
                    <h2 className="sheet-title">
                      Recent Activity &amp; Needs Review
                    </h2>
                    <div
                      className="seg-group"
                      role="group"
                      aria-label="Overview activity filter"
                    >
                      <button
                        type="button"
                        className="seg-btn"
                        aria-pressed={ovFilter === "all"}
                        onClick={() => {
                          setOvFilter("all");
                        }}
                      >
                        All
                      </button>
                      <button
                        type="button"
                        className="seg-btn"
                        aria-pressed={ovFilter === "review"}
                        onClick={() => {
                          setOvFilter("review");
                        }}
                      >
                        Needs Review ({txData.pendingReviewCount})
                      </button>
                      <button
                        type="button"
                        className="seg-btn"
                        aria-pressed={ovFilter === "enriched"}
                        onClick={() => {
                          setOvFilter("enriched");
                        }}
                      >
                        Enriched
                      </button>
                    </div>
                  </div>
                  <div className="kbd-hints" aria-hidden="true">
                    <span>
                      <kbd>j</kbd>
                      <kbd>k</kbd> row
                    </span>
                    <span>
                      <kbd>a</kbd> approve
                    </span>
                    <span>
                      <kbd>u</kbd> undo
                    </span>
                  </div>
                </div>

                <div
                  className="table-scroll scroller"
                  tabIndex={0}
                  role="region"
                  aria-label="Recent activity table"
                >
                  <table className="wb-table">
                    <thead>
                      <tr>
                        <th scope="col" className="col-date">
                          Date
                        </th>
                        <th scope="col">Merchant</th>
                        <th scope="col">Account</th>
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
                      {txData.transactions.length === 0 ? (
                        <tr>
                          <td
                            colSpan={6}
                            style={{
                              textAlign: "center",
                              padding: 24,
                              color: "var(--ink-muted)",
                            }}
                          >
                            No transactions match the current filter.
                          </td>
                        </tr>
                      ) : (
                        txData.transactions.map((tx) => (
                          <TransactionRow
                            key={tx.id}
                            tx={tx}
                            accountName={acctById.get(tx.accountId)?.name ?? ""}
                            isSelected={
                              inspector.type === "tx" && inspector.id === tx.id
                            }
                            onSelect={(id) => {
                              inspect({ type: "tx", id });
                            }}
                          />
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </>
            );
          }}
        </LoadingBlock>
      </div>
    </section>
  );
}
