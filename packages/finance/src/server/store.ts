import type { ConnectorSyncResult } from "@shepherdjerred/finance/connectors/ports/types.ts";
import type { EnrichmentProposal } from "@shepherdjerred/finance/enrichment/types.ts";
import { ACCOUNT_GROUP_META, INITIAL_ACCOUNTS } from "./demo-accounts.ts";
import { CASHFLOW_PERIODS, createInitialBudgets } from "./demo-financials.ts";
import { HISTORICAL_MONTHS } from "./demo-history.ts";
import { RECURRING_SUBS, RECURRING_UPCOMING } from "./demo-recurring.ts";
import {
  demoApproveHighConfidence,
  demoApproveTransaction,
  demoFlagTransactionForReview,
  demoIngestWalletFeed,
  demoSaveTransactionSplits,
  demoUndoLastAction,
  type DemoTxState,
} from "./demo-store-ops.ts";
import {
  demoApplyEnrichmentProposals,
  demoIngestConnectorSyncResult,
  type ConnectorIngestSummary,
} from "./demo-store-sync-ops.ts";
import { createInitialConnectors, IMAP_PROVIDERS } from "./demo-sync.ts";
import type { AccountAdmin } from "./ledger/accounts-admin.ts";
import {
  createInitialRules,
  INITIAL_HINTS_TXT,
} from "./demo-transactions-standard.ts";
import { createInitialTransactions } from "./demo-transactions.ts";
import {
  matchesTransactionSearch,
  matchesTransactionStatus,
} from "./prisma-store-mappers.ts";
import type { MonarchImportSummary } from "./prisma-store-types.ts";
import type {
  Account,
  AccountGroupSummary,
  BudgetCategory,
  CashFlowPeriodData,
  CashFlowPeriodId,
  ConnectorTier,
  ImapProvider,
  OverviewSnapshot,
  RecurringSubscription,
  RecurringUpcoming,
  RuleItem,
  Transaction,
  TransactionListFilter,
  TransactionSplit,
  WalletFeedEvent,
} from "./types.ts";

export type MaybePromise<T> = T | Promise<T>;

export type FinanceStore = {
  readonly getOverview: () => MaybePromise<OverviewSnapshot>;
  readonly listAccounts: (filter?: {
    readonly rescuedOnly?: boolean | undefined;
  }) => MaybePromise<{
    readonly groups: readonly AccountGroupSummary[];
    readonly accounts: readonly Account[];
    readonly totalNetWorth: number;
    readonly totalAssets: number;
    readonly totalDebt: number;
    readonly totalAccounts: number;
    readonly rescuedCount: number;
  }>;
  readonly listTransactions: (filter?: TransactionListFilter) => MaybePromise<{
    readonly transactions: readonly Transaction[];
    readonly pendingReviewCount: number;
    readonly highConfidencePendingCount: number;
    readonly categories: readonly string[];
    readonly canUndo: boolean;
  }>;
  readonly approveTransaction: (id: string) => MaybePromise<{
    readonly transaction: Transaction;
    readonly nextPendingId: string | null;
  }>;
  readonly undoLastAction: () => MaybePromise<{
    readonly revertedIds: readonly string[];
    readonly focusId: string | null;
  }>;
  readonly flagTransactionForReview: (
    id: string,
  ) => MaybePromise<{ readonly transaction: Transaction }>;
  readonly saveTransactionSplits: (
    id: string,
    splits: readonly TransactionSplit[],
  ) => MaybePromise<{ readonly transaction: Transaction }>;
  readonly approveHighConfidence: (minConfidence?: number) => MaybePromise<{
    readonly approvedIds: readonly string[];
    readonly count: number;
  }>;
  readonly getCashFlow: (
    period: CashFlowPeriodId,
  ) => MaybePromise<CashFlowPeriodData>;
  readonly getBudgets: () => MaybePromise<{
    readonly categories: readonly BudgetCategory[];
    readonly totalSpent: number;
    readonly totalBudget: number;
    readonly dayOfMonth: number;
    readonly daysInMonth: number;
  }>;
  readonly updateBudgetTarget: (
    id: string,
    budget: number,
  ) => MaybePromise<{
    readonly category: BudgetCategory;
    readonly totalSpent: number;
    readonly totalBudget: number;
  }>;
  readonly listRecurring: () => MaybePromise<{
    readonly upcoming: readonly RecurringUpcoming[];
    readonly subscriptions: readonly RecurringSubscription[];
    readonly monthlyFixedTotal: number;
    readonly activeSubsMonthly: number;
    readonly upcomingNext14d: number;
    readonly priceHikeAlerts: number;
  }>;
  readonly listRules: () => MaybePromise<{
    readonly rules: readonly RuleItem[];
    readonly hintsText: string;
  }>;
  readonly toggleRule: (
    id: string,
  ) => MaybePromise<{ readonly rule: RuleItem }>;
  readonly saveHints: (
    hintsText: string,
  ) => MaybePromise<{ readonly hintsText: string; readonly savedAt: string }>;
  readonly getSyncStatus: () => MaybePromise<{
    readonly tiers: readonly ConnectorTier[];
    readonly imapProviders: readonly ImapProvider[];
    readonly syncedCount: number;
    readonly totalAccounts: number;
    readonly rescuedCount: number;
  }>;
  readonly verifyAllAdapters: () => MaybePromise<{
    readonly verifiedAt: string;
    readonly syncedCount: number;
  }>;
  readonly ingestWalletFeed: (event: WalletFeedEvent) => MaybePromise<{
    readonly accepted: boolean;
    readonly transactionId: string;
  }>;
  readonly ingestConnectorSyncResult: (
    connector: string,
    result: ConnectorSyncResult,
  ) => MaybePromise<ConnectorIngestSummary>;
  readonly applyEnrichmentProposals: (
    proposals: readonly EnrichmentProposal[],
  ) => MaybePromise<{ readonly appliedCount: number }>;
  readonly getMailboxCursor: () => MaybePromise<number>;
  readonly setMailboxCursor: (cursor: number) => MaybePromise<number>;
  /** Present when a database backs the store. */
  readonly accountAdmin?: AccountAdmin;
  readonly importMonarchData?: (
    transactionsCsv: string,
    balancesCsv?: string,
  ) => Promise<MonarchImportSummary>;
};

function computeAccountTotals(accounts: readonly Account[]) {
  const totalAssets = accounts
    .filter((a) => a.balance > 0)
    .reduce((s, a) => s + a.balance, 0);
  const totalDebt = accounts
    .filter((a) => a.balance < 0)
    .reduce((s, a) => s + Math.abs(a.balance), 0);
  return {
    totalAssets,
    totalDebt,
    totalNetWorth: totalAssets - totalDebt,
    rescuedCount: accounts.filter((a) => a.rescued).length,
  };
}

export function createDemoFinanceStore(): FinanceStore {
  const accounts: Account[] = INITIAL_ACCOUNTS.map((a) => ({ ...a }));
  const txState: DemoTxState = {
    transactions: createInitialTransactions(),
    undoStack: [],
    seenDedupHashes: new Set<string>(),
  };
  let rules: RuleItem[] = createInitialRules();
  let hintsText = INITIAL_HINTS_TXT;
  let budgets: BudgetCategory[] = createInitialBudgets();
  let connectors: ConnectorTier[] = createInitialConnectors();
  let mailboxCursor = 0;

  const getAccountName = (id: string): string =>
    accounts.find((a) => a.id === id)?.name ?? "";
  const pendingCount = (): number =>
    txState.transactions.filter((t) => t.status === "review").length;
  const budgetTotals = () => ({
    totalSpent: budgets.reduce((s, b) => s + b.spent, 0),
    totalBudget: budgets.reduce((s, b) => s + (b.budget ?? 0), 0),
  });

  return {
    getOverview() {
      const { totalSpent, totalBudget } = budgetTotals();
      const { totalNetWorth, rescuedCount } = computeAccountTotals(accounts);
      return {
        asOfDate: "Dec 26, 2026",
        netWorth: totalNetWorth,
        netWorthDelta30d: 14_840,
        netWorthDeltaPct: "+3.1%",
        decCashFlowNet: 6420,
        decSavingsRate: "54.2%",
        totalBudgetSpent: totalSpent,
        totalBudgetTarget: totalBudget,
        dayOfMonth: 26,
        daysInMonth: 31,
        pendingReviewCount: pendingCount(),
        totalAccounts: accounts.length,
        syncedAccounts: accounts.length,
        rescuedAccounts: rescuedCount,
        months: HISTORICAL_MONTHS,
        canUndo: txState.undoStack.length > 0,
      };
    },

    listAccounts(filter) {
      const filtered =
        filter?.rescuedOnly === true
          ? accounts.filter((a) => a.rescued)
          : accounts;
      const groups: AccountGroupSummary[] = [];
      for (const meta of ACCOUNT_GROUP_META) {
        const groupAccts = filtered.filter((a) => a.group === meta.id);
        if (groupAccts.length === 0) continue;
        groups.push({
          id: meta.id,
          label: meta.label,
          total: groupAccts.reduce((s, a) => s + a.balance, 0),
          accounts: groupAccts,
        });
      }
      return {
        groups,
        accounts: filtered,
        ...computeAccountTotals(accounts),
        totalAccounts: accounts.length,
      };
    },

    listTransactions(filter) {
      const status = filter?.status ?? "all";
      const search = filter?.search?.trim().toLowerCase() ?? "";
      const acctFilter = filter?.accountId;
      const catFilter = filter?.category;
      const filtered = txState.transactions.filter((tx) => {
        const acctOk =
          acctFilter === undefined ||
          acctFilter === "all" ||
          tx.accountId === acctFilter;
        const catOk =
          catFilter === undefined ||
          catFilter === "all" ||
          tx.category === catFilter;
        return (
          acctOk &&
          catOk &&
          matchesTransactionStatus(tx, status) &&
          matchesTransactionSearch(tx, getAccountName(tx.accountId), search)
        );
      });
      const limited =
        filter?.limit === undefined
          ? filtered
          : filtered.slice(0, filter.limit);
      return {
        transactions: limited,
        pendingReviewCount: pendingCount(),
        highConfidencePendingCount: txState.transactions.filter(
          (t) => t.status === "review" && t.confidence >= 0.95,
        ).length,
        categories: [
          ...new Set(txState.transactions.map((t) => t.category)),
        ].toSorted(),
        canUndo: txState.undoStack.length > 0,
      };
    },

    approveTransaction: (id) => demoApproveTransaction(txState, id),
    undoLastAction: () => demoUndoLastAction(txState),
    flagTransactionForReview: (id) => demoFlagTransactionForReview(txState, id),
    saveTransactionSplits: (id, splits) =>
      demoSaveTransactionSplits(txState, id, splits),
    approveHighConfidence: (minConfidence) =>
      demoApproveHighConfidence(txState, minConfidence),
    ingestWalletFeed: (event) => demoIngestWalletFeed(txState, event),
    getCashFlow: (period) => CASHFLOW_PERIODS[period],

    getBudgets() {
      return {
        categories: budgets,
        ...budgetTotals(),
        dayOfMonth: 26,
        daysInMonth: 31,
      };
    },

    updateBudgetTarget(id, budget) {
      const existing = budgets.find((b) => b.id === id);
      if (existing === undefined) {
        throw new Error(`Budget category not found: ${id}`);
      }
      const updated: BudgetCategory = {
        ...existing,
        budget: Math.max(0, Math.round(budget)),
      };
      budgets = budgets.map((b) => (b.id === id ? updated : b));
      return { category: updated, ...budgetTotals() };
    },

    listRecurring: () => ({
      upcoming: RECURRING_UPCOMING,
      subscriptions: RECURRING_SUBS,
      monthlyFixedTotal: 3890,
      activeSubsMonthly: RECURRING_SUBS.reduce((s, sub) => s + sub.monthly, 0),
      upcomingNext14d: RECURRING_UPCOMING.filter(
        (r) => r.next14 && r.amount < 0,
      ).reduce((s, r) => s + Math.abs(r.amount), 0),
      priceHikeAlerts: RECURRING_SUBS.filter((s) => s.hike !== null).length,
    }),

    listRules: () => ({ rules, hintsText }),

    toggleRule(id) {
      const existing = rules.find((r) => r.id === id);
      if (existing === undefined) throw new Error(`Rule not found: ${id}`);
      const updated: RuleItem = { ...existing, enabled: !existing.enabled };
      rules = rules.map((r) => (r.id === id ? updated : r));
      return { rule: updated };
    },

    saveHints(nextHints) {
      hintsText = nextHints;
      return { hintsText, savedAt: new Date().toISOString() };
    },

    getSyncStatus: () => ({
      tiers: connectors,
      imapProviders: IMAP_PROVIDERS,
      syncedCount: accounts.length,
      totalAccounts: accounts.length,
      rescuedCount: accounts.filter((a) => a.rescued).length,
    }),

    verifyAllAdapters() {
      connectors = connectors.map((tier) => ({
        ...tier,
        rows: tier.rows.map((row) => ({ ...row, lastSync: "just now" })),
      }));
      return {
        verifiedAt: new Date().toISOString(),
        syncedCount: accounts.length,
      };
    },

    ingestConnectorSyncResult(connector, result) {
      const outcome = demoIngestConnectorSyncResult({
        accounts,
        connectors,
        txState,
        connector,
        result,
      });
      connectors = outcome.connectors;
      return outcome.summary;
    },

    applyEnrichmentProposals: (proposals) =>
      demoApplyEnrichmentProposals(txState, proposals),

    getMailboxCursor: () => mailboxCursor,

    setMailboxCursor(cursor) {
      mailboxCursor = Math.max(mailboxCursor, Math.max(0, Math.trunc(cursor)));
      return mailboxCursor;
    },
  };
}
