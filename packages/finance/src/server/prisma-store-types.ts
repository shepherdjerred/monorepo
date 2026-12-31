import type {
  Account as PrismaAccount,
  AccountStatus as PrismaAccountStatus,
  AccountType as PrismaAccountType,
  AuditEvent as PrismaAuditEvent,
  BalanceSnapshot as PrismaBalanceSnapshot,
  BudgetAllocation as PrismaBudgetAllocation,
  CategorizationRule as PrismaCategorizationRule,
  Category as PrismaCategory,
  CategoryGroup as PrismaCategoryGroup,
  CategoryType as PrismaCategoryType,
  ConnectorDriftEvent as PrismaConnectorDriftEvent,
  FlexBucket as PrismaFlexBucket,
  FlowType as PrismaFlowType,
  Prisma,
  RecurringSeries as PrismaRecurringSeries,
  SyncConnection as PrismaSyncConnection,
  Transaction as PrismaTransaction,
  TransactionEnrichment as PrismaTransactionEnrichment,
} from "#generated/prisma/client.ts";
import type { MonarchImportError } from "@shepherdjerred/finance/import/monarch-csv-types.ts";
import type { TransactionStatus } from "./types.ts";

export type PrismaAccountWithConnection = PrismaAccount & {
  readonly connection?: PrismaSyncConnection | null;
};

type PrismaTransactionInclude = {
  readonly account?: boolean;
  readonly category?: boolean;
  readonly splitChildren?:
    | boolean
    | { readonly include?: { readonly category?: boolean } };
  readonly enrichments?: boolean;
};

export type PrismaTransactionWithRelations = PrismaTransaction & {
  readonly account?: PrismaAccount | null;
  readonly category?: PrismaCategory | null;
  readonly splitChildren?: readonly (PrismaTransaction & {
    readonly category?: PrismaCategory | null;
  })[];
  readonly enrichments?: readonly PrismaTransactionEnrichment[];
};

export type PrismaCategoryWithBudgets = PrismaCategory & {
  readonly budgetAllocations?: readonly PrismaBudgetAllocation[];
};

export type PrismaRuleWithCategory = PrismaCategorizationRule & {
  readonly targetCategory?: PrismaCategory | null;
};

export type PrismaRecurringWithRelations = PrismaRecurringSeries & {
  readonly account?: PrismaAccount | null;
  readonly category?: PrismaCategory | null;
  readonly merchant?: { readonly name: string } | null;
};

export type PrismaSyncConnectionWithRelations = PrismaSyncConnection & {
  readonly accounts?: readonly PrismaAccount[];
  readonly driftEvents?: readonly PrismaConnectorDriftEvent[];
};

type PrismaAccountMutableFields = {
  readonly status?: PrismaAccountStatus;
  readonly statusReason?: string | null;
  readonly balanceCents?: bigint;
  readonly externalId?: string | null;
  readonly institutionName?: string | null;
  readonly mask?: string | null;
  readonly lastActivityAt?: Date | null;
  readonly lastSyncedAt?: Date | null;
  readonly externalRefs?: Prisma.InputJsonValue;
};

type PrismaStringFilter = {
  readonly contains?: string;
  readonly mode?: "insensitive";
};

export type PrismaTransactionWhereInput = {
  readonly isHidden?: boolean;
  readonly parentTransactionId?: string | null;
  readonly needsReview?: boolean;
  readonly isTransfer?: boolean;
  readonly accountId?: string;
  readonly categoryId?: string | null;
  readonly isSplitParent?: boolean;
  readonly reviewedAt?: { readonly not?: null } | null;
  readonly merchantName?: string | PrismaStringFilter;
  readonly originalStatement?: string | PrismaStringFilter | null;
  readonly notes?: string | PrismaStringFilter | null;
  readonly category?: { readonly name?: string | PrismaStringFilter };
  readonly account?: {
    readonly name?: PrismaStringFilter;
    readonly status?: { readonly not: PrismaAccountStatus };
  };
  readonly enrichments?: { readonly some?: Record<string, never> };
  readonly externalRefs?: {
    readonly path: string[];
    readonly equals: boolean;
  };
  readonly date?: { readonly gte?: Date; readonly lte?: Date };
  readonly AND?: PrismaTransactionWhereInput[];
  readonly OR?: PrismaTransactionWhereInput[];
};

export type FinancePrismaTx = {
  readonly account: {
    readonly findMany: (args?: {
      readonly where?: { readonly status?: PrismaAccountStatus };
      readonly include?: { readonly connection?: boolean };
      readonly orderBy?: { readonly name?: "asc" | "desc" };
    }) => Promise<PrismaAccountWithConnection[]>;
    readonly findFirst: (args: {
      readonly where: {
        readonly name?: string;
        readonly id?: string;
        readonly externalId?: string;
      };
    }) => Promise<PrismaAccount | null>;
    readonly create: (args: {
      readonly data: PrismaAccountMutableFields & {
        readonly name: string;
        readonly type: PrismaAccountType;
        readonly isAsset: boolean;
      };
    }) => Promise<PrismaAccount>;
    readonly update: (args: {
      readonly where: { readonly id: string };
      readonly data: PrismaAccountMutableFields & {
        readonly type?: PrismaAccountType;
        readonly isAsset?: boolean;
      };
    }) => Promise<PrismaAccount>;
  };
  readonly balanceSnapshot: {
    readonly findMany: (args?: {
      readonly where?: { readonly accountId: string };
      readonly orderBy?: { readonly asOfDate: "asc" | "desc" };
    }) => Promise<PrismaBalanceSnapshot[]>;
    readonly upsert: (args: {
      readonly where: {
        readonly accountId_asOfDate: {
          readonly accountId: string;
          readonly asOfDate: Date;
        };
      };
      readonly update: {
        readonly balanceCents: bigint;
        readonly source: string;
      };
      readonly create: {
        readonly accountId: string;
        readonly asOfDate: Date;
        readonly balanceCents: bigint;
        readonly source: string;
      };
    }) => Promise<PrismaBalanceSnapshot>;
  };
  readonly categoryGroup: {
    readonly upsert: (args: {
      readonly where: { readonly name: string };
      readonly update: Record<string, never>;
      readonly create: {
        readonly name: string;
        readonly type: PrismaCategoryType;
      };
    }) => Promise<PrismaCategoryGroup>;
  };
  readonly category: {
    readonly findMany: (args?: {
      readonly where?: {
        readonly type?: PrismaCategoryType;
        readonly isHidden?: boolean;
      };
      readonly include?: {
        readonly budgetAllocations?:
          | boolean
          | { readonly where?: { readonly month: string } };
      };
      readonly orderBy?: { readonly sortOrder?: "asc" | "desc" };
    }) => Promise<PrismaCategoryWithBudgets[]>;
    readonly findUnique: (args: {
      readonly where: { readonly id: string } | { readonly name: string };
    }) => Promise<PrismaCategory | null>;
    readonly upsert: (args: {
      readonly where: { readonly name: string };
      readonly update: Record<string, never>;
      readonly create: {
        readonly name: string;
        readonly groupId: string;
        readonly type: PrismaCategoryType;
        readonly flexBucket?: PrismaFlexBucket;
      };
    }) => Promise<PrismaCategory>;
  };
  readonly transaction: {
    readonly findMany: (args?: {
      readonly where?: PrismaTransactionWhereInput;
      readonly include?: PrismaTransactionInclude;
      readonly orderBy?:
        | { readonly date: "asc" | "desc" }
        | {
            readonly date?: "asc" | "desc";
            readonly createdAt?: "asc" | "desc";
          }[];
      readonly take?: number;
    }) => Promise<PrismaTransactionWithRelations[]>;
    readonly count: (args?: {
      readonly where?: PrismaTransactionWhereInput;
    }) => Promise<number>;
    readonly findUnique: (args: {
      readonly where: { readonly id: string } | { readonly dedupHash: string };
      readonly include?: {
        readonly account?: boolean;
        readonly category?: boolean;
        readonly splitChildren?:
          | boolean
          | { readonly include?: { readonly category?: boolean } };
        readonly enrichments?: boolean;
      };
    }) => Promise<PrismaTransactionWithRelations | null>;
    readonly findFirst: (args: {
      readonly where: {
        readonly needsReview?: boolean;
        readonly isHidden?: boolean;
        readonly parentTransactionId?: string | null;
      };
      readonly orderBy?: { readonly date: "asc" | "desc" };
    }) => Promise<PrismaTransaction | null>;
    readonly create: (args: {
      readonly data: {
        readonly accountId: string;
        readonly categoryId?: string | null;
        readonly parentTransactionId?: string | null;
        readonly date: Date;
        readonly amountCents: bigint;
        readonly merchantName: string;
        readonly originalStatement?: string | null;
        readonly notes?: string | null;
        readonly owner?: string | null;
        readonly pending?: boolean;
        readonly isTransfer?: boolean;
        readonly flowOverride?: PrismaFlowType | null;
        readonly isSplitParent?: boolean;
        readonly needsReview?: boolean;
        readonly reviewedAt?: Date | null;
        readonly reviewedBy?: string | null;
        readonly dedupHash: string;
        readonly externalRefs?: Prisma.InputJsonValue;
      };
      readonly include?: PrismaTransactionInclude;
    }) => Promise<PrismaTransactionWithRelations>;
    readonly update: (args: {
      readonly where: { readonly id: string };
      readonly data: {
        readonly needsReview?: boolean;
        readonly pending?: boolean;
        readonly isTransfer?: boolean;
        readonly reviewedAt?: Date | null;
        readonly reviewedBy?: string | null;
        readonly isSplitParent?: boolean;
        readonly merchantName?: string;
        readonly amountCents?: bigint;
        readonly date?: Date;
        readonly categoryId?: string | null;
        readonly notes?: string | null;
        readonly externalRefs?: Prisma.InputJsonValue;
      };
      readonly include?: PrismaTransactionInclude;
    }) => Promise<PrismaTransactionWithRelations>;
    readonly updateMany: (args: {
      readonly where: { readonly accountId: string };
      readonly data: { readonly accountId: string };
    }) => Promise<{ readonly count: number }>;
    readonly deleteMany: (args: {
      readonly where: { readonly parentTransactionId: string };
    }) => Promise<{ readonly count: number }>;
  };
  readonly budgetAllocation: {
    readonly upsert: (args: {
      readonly where: {
        readonly categoryId_month: {
          readonly categoryId: string;
          readonly month: string;
        };
      };
      readonly update: { readonly plannedCents: bigint };
      readonly create: {
        readonly categoryId: string;
        readonly month: string;
        readonly plannedCents: bigint;
      };
    }) => Promise<PrismaBudgetAllocation>;
  };
  readonly recurringSeries: {
    readonly findMany: (args?: {
      readonly where?: { readonly isActive?: boolean };
      readonly include?: {
        readonly account?: boolean;
        readonly category?: boolean;
        readonly merchant?: boolean;
      };
      readonly orderBy?: { readonly nextDueDate: "asc" | "desc" };
    }) => Promise<PrismaRecurringWithRelations[]>;
  };
  readonly categorizationRule: {
    readonly findMany: (args?: {
      readonly include?: { readonly targetCategory?: boolean };
      readonly orderBy?: { readonly priority: "asc" | "desc" };
    }) => Promise<PrismaRuleWithCategory[]>;
    readonly findUnique: (args: {
      readonly where: { readonly id: string };
      readonly include?: { readonly targetCategory?: boolean };
    }) => Promise<PrismaRuleWithCategory | null>;
    readonly update: (args: {
      readonly where: { readonly id: string };
      readonly data: { readonly isEnabled: boolean };
      readonly include?: { readonly targetCategory?: boolean };
    }) => Promise<PrismaRuleWithCategory>;
  };
  readonly syncConnection: {
    readonly findMany: (args?: {
      readonly include?: {
        readonly accounts?: boolean;
        readonly driftEvents?: boolean;
      };
      readonly orderBy?: { readonly provider: "asc" | "desc" };
    }) => Promise<PrismaSyncConnectionWithRelations[]>;
    readonly updateMany: (args: {
      readonly where: {
        readonly provider?: string;
        readonly status: { readonly not: "archived" };
      };
      readonly data: { readonly lastSyncedAt: Date };
    }) => Promise<{ readonly count: number }>;
  };
  readonly auditEvent: {
    readonly create: (args: {
      readonly data: {
        readonly actor: string;
        readonly action: string;
        readonly entityType: string;
        readonly entityId: string;
        readonly before?: Prisma.InputJsonValue;
        readonly after?: Prisma.InputJsonValue;
        readonly metadata?: Prisma.InputJsonValue;
      };
    }) => Promise<PrismaAuditEvent>;
    readonly findFirst: (args: {
      readonly where: {
        readonly entityType: string;
        readonly entityId: string;
      };
      readonly orderBy: { readonly createdAt: "desc" };
    }) => Promise<PrismaAuditEvent | null>;
  };
};

export type FinancePrismaClient = FinancePrismaTx & {
  readonly $transaction: <T>(
    fn: (tx: FinancePrismaTx) => Promise<T>,
    options?: { readonly timeout?: number },
  ) => Promise<T>;
  readonly $queryRaw?: (
    query: TemplateStringsArray,
    ...values: readonly unknown[]
  ) => Promise<unknown>;
  readonly $disconnect: () => Promise<void>;
};

export type MonarchImportSummary = {
  readonly accountsUpserted: number;
  readonly categoriesUpserted: number;
  readonly transactionsInserted: number;
  readonly transactionsSkipped: number;
  readonly balanceSnapshotsUpserted: number;
  readonly errors: readonly MonarchImportError[];
};

/** Prisma's five-second default is too short for a full account sync. */
export const BATCH_TRANSACTION = { timeout: 120_000 } as const;

export type UndoEntry = {
  readonly ids: readonly string[];
  readonly prevStatus: TransactionStatus;
};

export const TX_INCLUDE = {
  account: true,
  category: true,
  splitChildren: { include: { category: true } },
  enrichments: true,
} as const;
