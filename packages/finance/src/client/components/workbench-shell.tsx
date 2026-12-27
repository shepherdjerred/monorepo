import { fmtUSD } from "@shepherdjerred/finance/client/format.ts";
import { useLedgerMutations } from "@shepherdjerred/finance/client/hooks/use-ledger-mutations.ts";
import {
  useWorkbench,
  type InspectorTarget,
} from "@shepherdjerred/finance/client/state/workbench.tsx";
import { useTRPC } from "@shepherdjerred/finance/client/trpc.ts";
import type {
  Account,
  Transaction,
} from "@shepherdjerred/finance/server/types.ts";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useCallback, type ReactNode } from "react";
import { CommandPalette } from "./command-palette.tsx";
import { InspectorPane } from "./inspector-pane.tsx";
import { KpiStrip } from "./kpi-strip.tsx";
import { Sidebar } from "./sidebar.tsx";

function isEditableElement(el: Element | null): boolean {
  if (el === null) return false;
  if (
    el.tagName === "INPUT" ||
    el.tagName === "TEXTAREA" ||
    el.tagName === "SELECT"
  ) {
    return true;
  }
  return el instanceof HTMLElement && el.isContentEditable;
}

function stepTransaction(
  transactions: readonly Transaction[],
  inspector: InspectorTarget,
  delta: number,
): Transaction | undefined {
  if (transactions.length === 0) return undefined;
  const currIdx =
    inspector.type === "tx"
      ? transactions.findIndex((t) => t.id === inspector.id)
      : -1;
  const nextIdx =
    currIdx < 0
      ? 0
      : (currIdx + delta + transactions.length) % transactions.length;
  return transactions[nextIdx];
}

function useWorkbenchShortcutsRef({
  transactions,
  onApprove,
  onUndo,
}: {
  readonly transactions: readonly Transaction[];
  readonly onApprove: (id: string) => void;
  readonly onUndo: () => void;
}): (node: HTMLDivElement | null) => (() => void) | undefined {
  const { inspector, inspect, setCmdkOpen, toggleInspector } = useWorkbench();

  return useCallback(
    (node: HTMLDivElement | null) => {
      if (node === null) return;
      const doc = node.ownerDocument;
      const onKeyDown = (e: KeyboardEvent) => {
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
          e.preventDefault();
          setCmdkOpen(true);
          return;
        }
        if (isEditableElement(doc.activeElement)) return;

        const key = e.key.toLowerCase();
        if (key === "i") {
          e.preventDefault();
          toggleInspector();
        } else if (key === "u") {
          e.preventDefault();
          onUndo();
        } else if (key === "a" && inspector.type === "tx") {
          const tx = transactions.find((t) => t.id === inspector.id);
          if (tx?.status === "review") {
            e.preventDefault();
            onApprove(tx.id);
          }
        } else if (key === "j" || key === "k") {
          const nextTx = stepTransaction(
            transactions,
            inspector,
            key === "j" ? 1 : -1,
          );
          if (nextTx !== undefined) {
            e.preventDefault();
            inspect({ type: "tx", id: nextTx.id });
          }
        }
      };

      doc.addEventListener("keydown", onKeyDown);
      return () => {
        doc.removeEventListener("keydown", onKeyDown);
      };
    },
    [
      inspect,
      inspector,
      onApprove,
      onUndo,
      setCmdkOpen,
      toggleInspector,
      transactions,
    ],
  );
}

function ToastBar({
  toast,
  onUndo,
}: {
  readonly toast: {
    readonly message: string;
    readonly canUndo: boolean;
  } | null;
  readonly onUndo: () => void;
}): ReactNode {
  if (toast === null) return null;
  return (
    <div className="toast" role="status" aria-live="polite">
      <span>{toast.message}</span>
      {toast.canUndo && (
        <button type="button" className="toast-undo" onClick={onUndo}>
          Undo (u)
        </button>
      )}
    </div>
  );
}

function AccountFilterBanner({
  account,
  onClear,
}: {
  readonly account: Account | undefined;
  readonly onClear: () => void;
}): ReactNode {
  if (account === undefined) return null;
  return (
    <div className="filter-banner">
      <span>
        Filtered to {account.name} ({fmtUSD(account.balance)} ·{" "}
        {account.connector})
      </span>
      <button type="button" className="filter-clear-btn" onClick={onClear}>
        Clear filter
      </button>
    </div>
  );
}

type SidebarCounts = {
  readonly syncedAccounts: number;
  readonly totalAccounts: number;
  readonly pendingReviewCount: number;
  readonly rescuedCount: number;
  readonly totalNetWorth: number;
};

function resolveSidebarCounts(
  overview:
    | {
        readonly syncedAccounts: number;
        readonly totalAccounts: number;
        readonly pendingReviewCount: number;
      }
    | undefined,
  accountsData:
    | { readonly rescuedCount: number; readonly totalNetWorth: number }
    | undefined,
): SidebarCounts {
  return {
    syncedAccounts: overview?.syncedAccounts ?? 29,
    totalAccounts: overview?.totalAccounts ?? 29,
    pendingReviewCount: overview?.pendingReviewCount ?? 4,
    rescuedCount: accountsData?.rescuedCount ?? 9,
    totalNetWorth: accountsData?.totalNetWorth ?? 486_420,
  };
}

export function WorkbenchShell({
  children,
}: {
  readonly children: ReactNode;
}): ReactNode {
  const { inspectorOpen, accountFilter, setAccountFilter, toast, showToast } =
    useWorkbench();
  const trpc = useTRPC();

  const overviewQuery = useQuery(trpc.overview.get.queryOptions());
  const allAccountsQuery = useQuery(trpc.accounts.list.queryOptions({}));
  const txQuery = useQuery(trpc.transactions.list.queryOptions({}));

  const { invalidateLedger, approveMutation, undoMutation } =
    useLedgerMutations({ toastEmptyUndo: false });

  const bulkApproveMutation = useMutation(
    trpc.transactions.approveHighConfidence.mutationOptions({
      onSuccess: (res) => {
        void invalidateLedger();
        if (res.count > 0) {
          showToast(
            `Approved ${String(res.count)} high-confidence items`,
            true,
          );
        }
      },
    }),
  );

  const allAccounts = allAccountsQuery.data?.accounts ?? [];
  const allTx = txQuery.data?.transactions ?? [];
  const filteredAccount = allAccounts.find((a) => a.id === accountFilter);
  const sidebarCounts = resolveSidebarCounts(
    overviewQuery.data,
    allAccountsQuery.data,
  );

  const shellRef = useWorkbenchShortcutsRef({
    transactions: allTx,
    onApprove: (id) => {
      approveMutation.mutate({ id });
    },
    onUndo: () => {
      undoMutation.mutate();
    },
  });

  return (
    <>
      <div className="sr-only" aria-live="polite">
        {toast?.message ?? ""}
      </div>

      <div
        ref={shellRef}
        className={`app-shell ${inspectorOpen ? "" : "inspector-collapsed"}`}
      >
        <Sidebar {...sidebarCounts} />

        <main className="workspace">
          <LoadingBlock values={{ overview: Loaded.fromQuery(overviewQuery) }}>
            {({ overview }, meta) => (
              <KpiStrip
                overview={overview}
                staleErrorCount={meta.errors.length}
              />
            )}
          </LoadingBlock>

          <AccountFilterBanner
            account={filteredAccount}
            onClear={() => {
              setAccountFilter(null);
            }}
          />

          <div className="view-host">{children}</div>
        </main>

        <InspectorPane />
      </div>

      <ToastBar
        toast={toast}
        onUndo={() => {
          undoMutation.mutate();
        }}
      />

      <CommandPalette
        accounts={allAccounts}
        transactions={allTx}
        onApproveHighConf={() => {
          bulkApproveMutation.mutate({ minConfidence: 0.95 });
        }}
      />
    </>
  );
}
