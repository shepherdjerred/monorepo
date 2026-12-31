import { useLedgerMutations } from "@shepherdjerred/finance/client/hooks/use-ledger-mutations.ts";
import {
  useWorkbench,
  type InspectorTarget,
} from "@shepherdjerred/finance/client/state/workbench.tsx";
import { useTRPC } from "@shepherdjerred/finance/client/trpc.ts";
import type {
  Account,
  BudgetCategory,
  HistoricalMonth,
  RecurringSubscription,
  RecurringUpcoming,
  Transaction,
  TransactionSplit,
} from "@shepherdjerred/finance/server/types.ts";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useMutation, useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { BudgetInspectorContent } from "./inspector/budget-inspector.tsx";
import {
  AccountInspectorContent,
  MonthInspectorContent,
} from "./inspector/entity-inspectors.tsx";
import { RecurringInspectorContent } from "./inspector/ops-inspectors.tsx";
import { TransactionInspectorContent } from "./inspector/transaction-inspector.tsx";

type InspectorViewData = {
  readonly target: InspectorTarget;
  readonly months: readonly HistoricalMonth[];
  readonly accounts: readonly Account[];
  readonly transactions: readonly Transaction[];
  readonly canUndo: boolean;
  readonly budgets: readonly BudgetCategory[];
  readonly upcoming: readonly RecurringUpcoming[];
  readonly subscriptions: readonly RecurringSubscription[];
  readonly isSavingSplits: boolean;
  readonly onApprove: (id: string) => void;
  readonly onUndo: () => void;
  readonly onFlagReview: (id: string) => void;
  readonly onSaveSplits: (
    id: string,
    splits: readonly TransactionSplit[],
  ) => void;
};

function findByIdOrFirst<T extends { readonly id: string }>(
  items: readonly T[],
  id: string,
): T | undefined {
  return items.find((item) => item.id === id) ?? items[0];
}

function renderTxTarget(d: InspectorViewData, id: string): ReactNode {
  const tx = findByIdOrFirst(d.transactions, id);
  if (tx === undefined) return null;
  return (
    <TransactionInspectorContent
      key={tx.id}
      tx={tx}
      account={d.accounts.find((a) => a.id === tx.accountId)}
      canUndo={d.canUndo}
      onApprove={d.onApprove}
      onUndo={d.onUndo}
      onFlagReview={d.onFlagReview}
      onSaveSplits={d.onSaveSplits}
      isSaving={d.isSavingSplits}
    />
  );
}

function renderInspectorTarget(d: InspectorViewData): ReactNode {
  const { target } = d;
  if (target.type === "tx") return renderTxTarget(d, target.id);
  if (target.type === "month") {
    const month = d.months.find((m) => m.id === target.id) ?? d.months.at(-1);
    return month === undefined ? null : <MonthInspectorContent month={month} />;
  }
  if (target.type === "account") {
    const acct = findByIdOrFirst(d.accounts, target.id);
    return acct === undefined ? null : (
      <AccountInspectorContent account={acct} transactions={d.transactions} />
    );
  }
  if (target.type === "budget") {
    const cat = findByIdOrFirst(d.budgets, target.id);
    return cat === undefined ? null : <BudgetInspectorContent category={cat} />;
  }
  return (
    <RecurringInspectorContent
      upcoming={d.upcoming.find((r) => r.id === target.id)}
      subscription={d.subscriptions.find((s) => s.id === target.id)}
    />
  );
}

export function InspectorPane(): ReactNode {
  const { inspector, inspectorOpen, showToast } = useWorkbench();
  const trpc = useTRPC();

  const overviewQuery = useQuery(trpc.overview.get.queryOptions());
  const accountsQuery = useQuery(trpc.accounts.list.queryOptions({}));
  const txQuery = useQuery(trpc.transactions.list.queryOptions({}));
  const budgetsQuery = useQuery(trpc.budgets.get.queryOptions());
  const recurringQuery = useQuery(trpc.recurring.list.queryOptions());

  const { invalidateLedger, approveMutation, undoMutation } =
    useLedgerMutations({ toastEmptyUndo: true });

  const flagMutation = useMutation(
    trpc.transactions.flagReview.mutationOptions({
      onSuccess: (res) => {
        void invalidateLedger();
        showToast(`Moved ${res.transaction.merchant} to Needs Review`, false);
      },
    }),
  );

  const saveSplitsMutation = useMutation(
    trpc.transactions.saveSplits.mutationOptions({
      onSuccess: (res) => {
        void invalidateLedger();
        showToast(`Saved splits for ${res.transaction.merchant}`, false);
      },
    }),
  );

  if (!inspectorOpen) return null;

  return (
    <aside className="inspector" aria-label="Contextual Inspector">
      <LoadingBlock
        values={{
          overview: Loaded.fromQuery(overviewQuery),
          accounts: Loaded.fromQuery(accountsQuery),
          txData: Loaded.fromQuery(txQuery),
          budgets: Loaded.fromQuery(budgetsQuery),
          recurring: Loaded.fromQuery(recurringQuery),
        }}
      >
        {({ overview, accounts, txData, budgets, recurring }) =>
          renderInspectorTarget({
            target: inspector,
            months: overview.months,
            accounts: accounts.accounts,
            transactions: txData.transactions,
            canUndo: txData.canUndo,
            budgets: budgets.categories,
            upcoming: recurring.upcoming,
            subscriptions: recurring.subscriptions,
            isSavingSplits: saveSplitsMutation.isPending,
            onApprove: (id) => {
              approveMutation.mutate({ id });
            },
            onUndo: () => {
              undoMutation.mutate();
            },
            onFlagReview: (id) => {
              flagMutation.mutate({ id });
            },
            onSaveSplits: (id, splits) => {
              saveSplitsMutation.mutate({ id, splits: [...splits] });
            },
          })
        }
      </LoadingBlock>
    </aside>
  );
}
