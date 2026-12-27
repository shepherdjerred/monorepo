import { useWorkbench } from "@shepherdjerred/finance/client/state/workbench.tsx";
import { useTRPC } from "@shepherdjerred/finance/client/trpc.ts";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState, type ReactNode } from "react";
import {
  LedgerTable,
  LedgerToolbar,
  type LedgerFilter,
} from "./ledger-panel.tsx";
import { RulesPanel } from "./rules-panel.tsx";

function TransactionsHeader({
  isLedger,
  rulesCount,
  highConfPending,
  isApproving,
  onSelectTab,
  onApproveHighConf,
}: {
  readonly isLedger: boolean;
  readonly rulesCount: number;
  readonly highConfPending: number;
  readonly isApproving: boolean;
  readonly onSelectTab: (tab: "ledger" | "rules") => void;
  readonly onApproveHighConf: () => void;
}): ReactNode {
  return (
    <div className="sheet-bar" style={{ flexWrap: "wrap" }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          flexWrap: "wrap",
        }}
      >
        <h1 className="sheet-title">Transactions &amp; Inbox</h1>
        <div
          className="seg-group"
          role="group"
          aria-label="Transactions or Rules mode"
        >
          <button
            type="button"
            className="seg-btn"
            aria-pressed={isLedger}
            onClick={() => {
              onSelectTab("ledger");
            }}
          >
            Ledger
          </button>
          <button
            type="button"
            className="seg-btn"
            aria-pressed={!isLedger}
            onClick={() => {
              onSelectTab("rules");
            }}
          >
            Rules &amp; hints.txt ({rulesCount})
          </button>
        </div>
      </div>

      {isLedger && (
        <button
          type="button"
          className="btn btn-forest btn-sm"
          disabled={highConfPending === 0 || isApproving}
          onClick={onApproveHighConf}
        >
          {highConfPending > 0
            ? `Approve High-Conf (${String(highConfPending)})`
            : "All High-Conf Approved ✓"}
        </button>
      )}
    </div>
  );
}

function useTransactionsMutations() {
  const { showToast } = useWorkbench();
  const trpc = useTRPC();
  const queryClient = useQueryClient();

  const bulkApproveMutation = useMutation(
    trpc.transactions.approveHighConfidence.mutationOptions({
      onSuccess: (res) => {
        void Promise.all([
          queryClient.invalidateQueries({
            queryKey: trpc.overview.get.queryKey(),
          }),
          queryClient.invalidateQueries({
            queryKey: trpc.transactions.list.queryKey(),
          }),
        ]);
        if (res.count > 0) {
          showToast(
            `Approved ${String(res.count)} high-confidence items`,
            true,
          );
        }
      },
    }),
  );

  const toggleRuleMutation = useMutation(
    trpc.rules.toggle.mutationOptions({
      onSuccess: (res) => {
        void queryClient.invalidateQueries({
          queryKey: trpc.rules.list.queryKey(),
        });
        showToast(
          `${res.rule.name}: ${res.rule.enabled ? "Enabled" : "Paused"}`,
          false,
        );
      },
    }),
  );

  const saveHintsMutation = useMutation(
    trpc.rules.saveHints.mutationOptions({
      onSuccess: () => {
        void queryClient.invalidateQueries({
          queryKey: trpc.rules.list.queryKey(),
        });
        showToast("Applied hints.txt enrichment policy in session", false);
      },
    }),
  );

  return { bulkApproveMutation, toggleRuleMutation, saveHintsMutation };
}

export function TransactionsView({
  initialTab,
  initialFilter,
}: {
  readonly initialTab: "ledger" | "rules";
  readonly initialFilter?: LedgerFilter | undefined;
}): ReactNode {
  const { inspector, inspect, accountFilter } = useWorkbench();
  const trpc = useTRPC();
  const navigate = useNavigate();

  const ledgerFilter: LedgerFilter = initialFilter ?? "all";
  const [search, setSearch] = useState("");
  const [selectedAcct, setSelectedAcct] = useState("all");
  const [selectedCat, setSelectedCat] = useState("all");
  const [hintsDraft, setHintsDraft] = useState<string | null>(null);

  const effectiveAcct = accountFilter ?? selectedAcct;
  const accountsQuery = useQuery(trpc.accounts.list.queryOptions({}));
  const txQuery = useQuery(
    trpc.transactions.list.queryOptions({
      accountId: effectiveAcct === "all" ? undefined : effectiveAcct,
      category: selectedCat === "all" ? undefined : selectedCat,
      status: ledgerFilter,
      search: search.length > 0 ? search : undefined,
    }),
  );
  const rulesQuery = useQuery(trpc.rules.list.queryOptions());

  const { bulkApproveMutation, toggleRuleMutation, saveHintsMutation } =
    useTransactionsMutations();

  const isLedger = initialTab === "ledger";

  return (
    <section className="view-panel" aria-label="Transactions and Inbox">
      <div className="sheet table-sheet">
        <TransactionsHeader
          isLedger={isLedger}
          rulesCount={rulesQuery.data?.rules.length ?? 6}
          highConfPending={txQuery.data?.highConfidencePendingCount ?? 0}
          isApproving={bulkApproveMutation.isPending}
          onSelectTab={(tab) => {
            void navigate({
              to: "/transactions",
              search: { tab, filter: undefined },
            });
          }}
          onApproveHighConf={() => {
            bulkApproveMutation.mutate({ minConfidence: 0.95 });
          }}
        />

        {isLedger ? (
          <div
            style={{
              flex: 1,
              minHeight: 0,
              display: "flex",
              flexDirection: "column",
            }}
          >
            <LedgerToolbar
              search={search}
              effectiveAcct={effectiveAcct}
              selectedCat={selectedCat}
              ledgerFilter={ledgerFilter}
              accounts={accountsQuery.data?.accounts ?? []}
              categories={txQuery.data?.categories ?? []}
              onSearchChange={setSearch}
              onAccountChange={setSelectedAcct}
              onCategoryChange={setSelectedCat}
              onFilterChange={(filter) => {
                void navigate({
                  to: "/transactions",
                  search: { tab: initialTab, filter },
                });
              }}
            />
            <LoadingBlock
              values={{
                txData: Loaded.fromQuery(txQuery),
                accounts: Loaded.fromQuery(accountsQuery),
              }}
            >
              {({ txData, accounts }) => (
                <LedgerTable
                  transactions={txData.transactions}
                  accounts={accounts.accounts}
                  inspector={inspector}
                  onSelectTx={(id) => {
                    inspect({ type: "tx", id });
                  }}
                />
              )}
            </LoadingBlock>
          </div>
        ) : (
          <LoadingBlock values={{ rulesData: Loaded.fromQuery(rulesQuery) }}>
            {({ rulesData }) => {
              const effectiveHints = hintsDraft ?? rulesData.hintsText;
              return (
                <RulesPanel
                  rules={rulesData.rules}
                  hintsDraft={effectiveHints}
                  onHintsChange={setHintsDraft}
                  onToggleRule={(id) => {
                    toggleRuleMutation.mutate({ id });
                  }}
                  onSaveHints={() => {
                    saveHintsMutation.mutate({ hintsText: effectiveHints });
                  }}
                  isSavingHints={saveHintsMutation.isPending}
                />
              );
            }}
          </LoadingBlock>
        )}
      </div>
    </section>
  );
}
