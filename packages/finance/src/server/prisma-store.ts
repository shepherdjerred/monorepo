import { PrismaClient } from "#generated/prisma/client.ts";
import type { ConnectorSyncResult } from "@shepherdjerred/finance/connectors/ports/types.ts";
import { createDatabaseAdapter } from "@shepherdjerred/finance/db.ts";
import type { ConnectorIngestSummary } from "./demo-store-sync-ops.ts";
import {
  createDocumentArchive,
  type DocumentArchive,
} from "./documents/archive.ts";
import {
  type AccountAdmin,
  createAccountAdmin,
} from "./ledger/accounts-admin.ts";
import { createGroomingStore } from "./grooming/store.ts";
import type { GroomingStore } from "./grooming/types.ts";
import { recordFailure, type SourceFailure } from "./ledger/connections.ts";
import { ledgerDay } from "./ledger/date.ts";
import { SOURCE_IDS, type SourceId } from "./ledger/source-health.ts";
import { importMonarchDataTx } from "./prisma-monarch-import.ts";
import {
  asJsonRecord,
  dollarsToCents,
  formatMonthKey,
  mapRule,
  readStringField,
} from "./prisma-store-mappers.ts";
import {
  approveHighConfidenceOp,
  approveTransactionOp,
  flagTransactionForReviewOp,
  saveTransactionSplitsOp,
  undoLastActionOp,
} from "./prisma-store-mutations.ts";
import {
  queryAccountsList,
  queryCashFlow,
  queryOverviewSnapshot,
} from "./ledger/cashflow.ts";
import {
  queryBudgets,
  querySources,
  queryTransactionsList,
} from "./prisma-store-queries.ts";
import { ingestWalletFeedTx, updateWalletFeedTx } from "./ledger/walletfeed.ts";
import { queryRecurring } from "./ledger/recurring.ts";
import {
  getMailboxCursorOp,
  ingestConnectorSyncResultOp,
  setMailboxCursorOp,
} from "./prisma-store-sync-ops.ts";
import {
  BATCH_TRANSACTION,
  type FinancePrismaClient,
  type MonarchImportSummary,
  type UndoEntry,
} from "./prisma-store-types.ts";
import type { FinanceStore } from "./store.ts";
import type {
  Account,
  AccountGroupSummary,
  BudgetCategory,
  CashFlowPeriodData,
  CashFlowPeriodId,
  OverviewSnapshot,
  RecurringSubscription,
  RecurringUpcoming,
  RuleItem,
  SourceHealth,
  Transaction,
  TransactionListFilter,
  TransactionSplit,
  WalletFeedEvent,
} from "./types.ts";

/** Creates a PrismaClient backed by `@prisma/adapter-pg` for the finance database. */
export function createFinancePrismaClient(
  connectionString: string,
): PrismaClient {
  return new PrismaClient({
    adapter: createDatabaseAdapter(connectionString),
  });
}

/**
 * PostgreSQL-backed `FinanceStore` implemented with Prisma 7.
 *
 * Monetary amounts are persisted as signed `BigInt` cents and converted cleanly
 * at the API boundary using `engine/money.ts` helpers.
 */
export class PrismaFinanceStore implements FinanceStore {
  private readonly prisma: FinancePrismaClient;
  private readonly undoStack: UndoEntry[] = [];
  private readonly clock: () => Date;
  private readonly sources: readonly SourceId[];
  readonly accountAdmin: AccountAdmin;
  readonly grooming: GroomingStore;
  readonly documents: DocumentArchive;

  constructor(
    prisma: FinancePrismaClient,
    options?: {
      readonly clock?: () => Date;
      /** Sources with credentials. The rest report as not configured. */
      readonly sources?: readonly SourceId[];
    },
  ) {
    this.prisma = prisma;
    this.clock = options?.clock ?? (() => new Date());
    this.sources = options?.sources ?? SOURCE_IDS;
    this.accountAdmin = createAccountAdmin(prisma, this.clock);
    this.documents = createDocumentArchive(prisma);
    this.grooming = createGroomingStore(prisma, this.clock, {
      readHints: async () => {
        const { hintsText } = await this.listRules();
        return hintsText;
      },
      readDocuments: () => this.documents.load(),
    });
  }

  /** Months, budgets and due dates follow the ledger's calendar day. */
  private today(): Date {
    return ledgerDay(this.clock());
  }

  async disconnect(): Promise<void> {
    await this.prisma.$disconnect();
  }

  async importMonarchData(
    transactionsCsv: string,
    balancesCsv?: string,
  ): Promise<MonarchImportSummary> {
    return this.prisma.$transaction(
      async (tx) => importMonarchDataTx(tx, transactionsCsv, balancesCsv),
      BATCH_TRANSACTION,
    );
  }

  async getOverview(): Promise<OverviewSnapshot> {
    const now = this.today();
    const [accountsResult, budgetsResult, cashFlow] = await Promise.all([
      this.listAccounts(),
      this.getBudgets(),
      this.getCashFlow("dec"),
    ]);
    return queryOverviewSnapshot(this.prisma, {
      now,
      canUndo: this.undoStack.length > 0,
      totalSpent: budgetsResult.totalSpent,
      totalBudget: budgetsResult.totalBudget,
      cashFlow,
      accountsResult,
    });
  }

  async listAccounts(filter?: {
    readonly rescuedOnly?: boolean | undefined;
  }): Promise<{
    readonly groups: readonly AccountGroupSummary[];
    readonly accounts: readonly Account[];
    readonly totalNetWorth: number;
    readonly totalAssets: number;
    readonly totalDebt: number;
    readonly totalAccounts: number;
    readonly rescuedCount: number;
  }> {
    return queryAccountsList(this.prisma, filter);
  }

  async listTransactions(filter?: TransactionListFilter): Promise<{
    readonly transactions: readonly Transaction[];
    readonly pendingReviewCount: number;
    readonly highConfidencePendingCount: number;
    readonly categories: readonly string[];
    readonly canUndo: boolean;
  }> {
    return queryTransactionsList(
      this.prisma,
      this.undoStack.length > 0,
      filter,
    );
  }

  async approveTransaction(id: string): Promise<{
    readonly transaction: Transaction;
    readonly nextPendingId: string | null;
  }> {
    return approveTransactionOp(this.prisma, this.undoStack, this.clock(), id);
  }

  async undoLastAction(): Promise<{
    readonly revertedIds: readonly string[];
    readonly focusId: string | null;
  }> {
    return undoLastActionOp(this.prisma, this.undoStack);
  }

  async flagTransactionForReview(
    id: string,
  ): Promise<{ readonly transaction: Transaction }> {
    return flagTransactionForReviewOp(this.prisma, id);
  }

  async saveTransactionSplits(
    id: string,
    splits: readonly TransactionSplit[],
  ): Promise<{ readonly transaction: Transaction }> {
    return saveTransactionSplitsOp(this.prisma, id, splits);
  }

  async approveHighConfidence(minConfidence = 0.95): Promise<{
    readonly approvedIds: readonly string[];
    readonly count: number;
  }> {
    return approveHighConfidenceOp(
      this.prisma,
      this.undoStack,
      this.clock(),
      minConfidence,
    );
  }

  async getCashFlow(period: CashFlowPeriodId): Promise<CashFlowPeriodData> {
    return queryCashFlow(this.prisma, period, this.today());
  }

  async getBudgets(): Promise<{
    readonly categories: readonly BudgetCategory[];
    readonly totalSpent: number;
    readonly totalBudget: number;
    readonly dayOfMonth: number;
    readonly daysInMonth: number;
  }> {
    return queryBudgets(this.prisma, this.today());
  }

  async updateBudgetTarget(
    id: string,
    budget: number,
  ): Promise<{
    readonly category: BudgetCategory;
    readonly totalSpent: number;
    readonly totalBudget: number;
  }> {
    const existing = await this.prisma.category.findUnique({ where: { id } });
    if (existing === null) throw new Error(`Budget category not found: ${id}`);

    const month = formatMonthKey(this.today());
    const plannedCents = dollarsToCents(Math.max(0, Math.round(budget)));
    await this.prisma.budgetAllocation.upsert({
      where: { categoryId_month: { categoryId: id, month } },
      update: { plannedCents },
      create: { categoryId: id, month, plannedCents },
    });

    const refreshed = await this.getBudgets();
    const updated = refreshed.categories.find((c) => c.id === id);
    if (updated === undefined) {
      throw new Error(`Budget category not found after update: ${id}`);
    }
    return {
      category: updated,
      totalSpent: refreshed.totalSpent,
      totalBudget: refreshed.totalBudget,
    };
  }

  async listRecurring(): Promise<{
    readonly upcoming: readonly RecurringUpcoming[];
    readonly subscriptions: readonly RecurringSubscription[];
    readonly monthlyFixedTotal: number;
    readonly activeSubsMonthly: number;
    readonly upcomingNext14d: number;
    readonly priceHikeAlerts: number;
  }> {
    return queryRecurring(this.prisma, this.today());
  }

  async listRules(): Promise<{
    readonly rules: readonly RuleItem[];
    readonly hintsText: string;
  }> {
    const [ruleRows, latestHints] = await Promise.all([
      this.prisma.categorizationRule.findMany({
        include: { targetCategory: true },
        orderBy: { priority: "asc" },
      }),
      this.prisma.auditEvent.findFirst({
        where: { entityType: "hints", entityId: "default" },
        orderBy: { createdAt: "desc" },
      }),
    ]);

    return {
      rules: ruleRows.map((row) => mapRule(row)),
      hintsText: readStringField(
        asJsonRecord(latestHints?.after),
        "hintsText",
        "",
      ),
    };
  }

  async toggleRule(id: string): Promise<{ readonly rule: RuleItem }> {
    const existing = await this.prisma.categorizationRule.findUnique({
      where: { id },
      include: { targetCategory: true },
    });
    if (existing === null) throw new Error(`Rule not found: ${id}`);
    const updated = await this.prisma.categorizationRule.update({
      where: { id },
      data: { isEnabled: !existing.isEnabled },
      include: { targetCategory: true },
    });
    return { rule: mapRule(updated) };
  }

  async saveHints(
    hintsText: string,
  ): Promise<{ readonly hintsText: string; readonly savedAt: string }> {
    const savedAt = this.clock().toISOString();
    await this.prisma.auditEvent.create({
      data: {
        actor: "workbench",
        action: "hints.save",
        entityType: "hints",
        entityId: "default",
        after: { hintsText, savedAt },
      },
    });
    return { hintsText, savedAt };
  }

  listSources(): Promise<readonly SourceHealth[]> {
    return querySources(this.prisma, this.sources, this.clock());
  }

  recordSourceFailure(source: SourceId, failure: SourceFailure): Promise<void> {
    return recordFailure(this.prisma, source, failure);
  }

  async ingestWalletFeed(
    event: WalletFeedEvent,
  ): Promise<{ readonly accepted: boolean; readonly transactionId: string }> {
    const dedupHash = `walletfeed:${event.id}`;
    const existing = await this.prisma.transaction.findUnique({
      where: { dedupHash },
    });
    if (existing !== null) {
      if (event.isUpdate === true) {
        const transactionId = await this.prisma.$transaction(async (tx) =>
          updateWalletFeedTx(tx, existing.id, event, this.clock()),
        );
        return { accepted: true, transactionId };
      }
      return { accepted: true, transactionId: existing.id };
    }

    const transactionId = await this.prisma.$transaction(async (tx) =>
      ingestWalletFeedTx(tx, event, dedupHash, this.clock()),
    );
    return { accepted: true, transactionId };
  }

  async ingestConnectorSyncResult(
    source: SourceId,
    result: ConnectorSyncResult,
  ): Promise<ConnectorIngestSummary> {
    return ingestConnectorSyncResultOp(
      this.prisma,
      source,
      result,
      this.clock(),
    );
  }

  async getMailboxCursor(): Promise<number> {
    return getMailboxCursorOp(this.prisma);
  }

  async setMailboxCursor(cursor: number): Promise<number> {
    return setMailboxCursorOp(this.prisma, cursor, this.clock());
  }
}

/** Instantiates a `PrismaFinanceStore` connected to PostgreSQL via `DATABASE_URL`. */
export function createPrismaFinanceStore(
  connectionString: string,
  sources: readonly SourceId[],
): PrismaFinanceStore {
  const prisma = createFinancePrismaClient(connectionString);
  return new PrismaFinanceStore(prisma, { sources });
}
