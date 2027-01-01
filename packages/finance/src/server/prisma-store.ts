import { createCorrections } from "./transactions/corrections.ts";
import { createInvestments } from "./investments/report.ts";
import { createEquity } from "./equity/store.ts";
import { PrismaClient } from "#generated/prisma/client.ts";
import { createBenefitStore } from "./benefits/store.ts";
import type { ConnectorSyncResult } from "@shepherdjerred/finance/connectors/ports/types.ts";
import { TRPCError } from "@trpc/server";
import { createDatabaseAdapter } from "@shepherdjerred/finance/db.ts";
import {
  createCreditScoreStore,
  type CreditScoreStore,
} from "./credit/scores.ts";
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
import {
  querySources,
  SOURCE_IDS,
  type SourceId,
} from "./ledger/source-health.ts";
import {
  type AccountReports,
  createAccountReports,
} from "./ledger/accounts-view.ts";
import { type BillReports, createBillReports } from "./ledger/bills.ts";
import { createMonthReports, type MonthReports } from "./ledger/months.ts";
import { createTrendReports, type TrendReports } from "./ledger/trends.ts";
import {
  asJsonRecord,
  mapRule,
  readStringField,
  UNCATEGORIZED,
} from "./prisma-store-mappers.ts";
import { ingestWalletFeedTx, updateWalletFeedTx } from "./ledger/walletfeed.ts";
import {
  type ConnectorIngestSummary,
  getMailboxCursorOp,
  ingestConnectorSyncResultOp,
  setMailboxCursorOp,
} from "./prisma-store-sync-ops.ts";
import {
  BATCH_TRANSACTION,
  type FinancePrismaClient,
} from "./prisma-store-types.ts";
import {
  createTransactionEdits,
  type TransactionEdits,
} from "./transactions/edits.ts";
import {
  createTransactionReads,
  type TransactionReads,
} from "./transactions/reads.ts";
import {
  createRecentActivity,
  type RecentActivity,
} from "./transactions/recent.ts";
import type { RuleItem, SourceHealth, WalletFeedEvent } from "./types.ts";

/** Creates a PrismaClient backed by `@prisma/adapter-pg` for the finance database. */
export function createFinancePrismaClient(
  connectionString: string,
): PrismaClient {
  return new PrismaClient({
    adapter: createDatabaseAdapter(connectionString),
  });
}

/**
 * Everything Finance keeps, in PostgreSQL. There is no other store: without a
 * database the service does not start.
 *
 * Monetary amounts are persisted as signed `BigInt` cents and converted cleanly
 * at the API boundary using `engine/money.ts` helpers.
 */
export class PrismaFinanceStore {
  private readonly prisma: FinancePrismaClient;
  private readonly clock: () => Date;
  private readonly sources: readonly SourceId[];
  readonly months: MonthReports;
  readonly bills: BillReports;
  readonly investments: ReturnType<typeof createInvestments>;
  readonly equity: ReturnType<typeof createEquity>;
  readonly benefits: ReturnType<typeof createBenefitStore>;
  readonly trends: TrendReports;
  readonly credit: CreditScoreStore;
  readonly accounts: AccountReports;
  readonly corrections: ReturnType<typeof createCorrections>;
  readonly transactions: TransactionReads;
  readonly recent: RecentActivity;
  readonly edits: TransactionEdits;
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
    // Months and due dates follow the ledger's calendar day.
    const today = () => ledgerDay(this.clock());
    this.investments = createInvestments(prisma, today);
    this.equity = createEquity(prisma, today);
    this.months = createMonthReports(prisma, today);
    this.trends = createTrendReports(prisma, this.months);
    this.credit = createCreditScoreStore(prisma, this.clock);
    this.bills = createBillReports(prisma, today);
    this.benefits = createBenefitStore(prisma, today);
    this.accounts = createAccountReports(prisma, this.clock);
    this.corrections = createCorrections(prisma, this.clock);
    this.transactions = createTransactionReads(prisma, today);
    this.recent = createRecentActivity(prisma, this.clock);
    this.edits = createTransactionEdits(prisma, this.clock);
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

  async disconnect(): Promise<void> {
    await this.prisma.$disconnect();
  }

  /** Names a transaction can be filed under, in alphabetical order. */
  async listCategories(): Promise<readonly string[]> {
    const rows = await this.prisma.category.findMany({
      where: { isHidden: false },
    });
    return rows
      .map((row) => row.name)
      .filter((name) => name !== UNCATEGORIZED)
      .toSorted((a, b) => a.localeCompare(b));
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
    if (existing === null) {
      throw new TRPCError({ code: "NOT_FOUND", message: "Rule not found" });
    }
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
        const transactionId = await this.prisma.$transaction(
          async (tx) =>
            updateWalletFeedTx(tx, existing.id, event, this.clock()),
          BATCH_TRANSACTION,
        );
        return { accepted: true, transactionId };
      }
      return { accepted: true, transactionId: existing.id };
    }

    const transactionId = await this.prisma.$transaction(
      async (tx) => ingestWalletFeedTx(tx, event, dedupHash, this.clock()),
      BATCH_TRANSACTION,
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
