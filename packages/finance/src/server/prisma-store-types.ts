import type { InvestmentDelegates } from "./investments/delegates.ts";
import type { EmailRefDelegate } from "./grooming/types.ts";
import type { CreditScoreDelegate } from "./credit/delegate.ts";
import type { DocumentDelegates } from "./documents/delegates.ts";
import type { SyncConnectionDelegate } from "./ledger/connection-types.ts";
import type {
  Account as PrismaAccount,
  AccountStatus as PrismaAccountStatus,
  AccountType as PrismaAccountType,
  AuditEvent as PrismaAuditEvent,
  BalanceSnapshot as PrismaBalanceSnapshot,
  BenefitProfile,
  CategorizationRule as PrismaCategorizationRule,
  Category as PrismaCategory,
  CategoryGroup as PrismaCategoryGroup,
  CategoryType as PrismaCategoryType,
  CreditLimitSource,
  FlowType as PrismaFlowType,
  Prisma,
  RecurringSeries,
  SyncConnection as PrismaSyncConnection,
  Transaction as PrismaTransaction,
  TransactionEnrichment as PrismaTransactionEnrichment,
} from "#generated/prisma/client.ts";

type BenefitProfileKey = { accountId: string };
type ScheduleFields = Pick<
  RecurringSeries,
  | "name"
  | "expectedAmountCents"
  | "isActive"
  | "isAutoDetected"
  | "cadence"
  | "nextDueDate"
>;
type BenefitProfileData = {
  settings: Prisma.InputJsonValue;
  decisions: Prisma.InputJsonValue;
};
type ProfileDelegate = {
  findMany: () => Promise<BenefitProfile[]>;
  findUnique: (args: {
    where: BenefitProfileKey;
  }) => Promise<BenefitProfile | null>;
  upsert: (args: {
    where: BenefitProfileKey;
    create: BenefitProfileData & BenefitProfileKey;
    update: BenefitProfileData;
  }) => Promise<BenefitProfile>;
  delete: (args: { where: BenefitProfileKey }) => Promise<BenefitProfile>;
};

export type PrismaAccountWithConnection = PrismaAccount & {
  readonly connection?: PrismaSyncConnection | null;
};

type PrismaTransactionInclude = {
  readonly emailRefs?: { select: { subject: true } };
  readonly account?: boolean;
  readonly category?: boolean;
  readonly splitChildren?:
    | boolean
    | { readonly include?: { readonly category?: boolean } };
  readonly enrichments?: boolean;
};

export type PrismaTransactionWithRelations = PrismaTransaction & {
  readonly emailRefs?: readonly { subject: string }[];
  readonly account?: PrismaAccount | null;
  readonly category?: PrismaCategory | null;
  readonly splitChildren?: readonly (PrismaTransaction & {
    readonly category?: PrismaCategory | null;
  })[];
  readonly enrichments?: readonly PrismaTransactionEnrichment[];
};

export type PrismaRuleWithCategory = PrismaCategorizationRule & {
  readonly targetCategory?: PrismaCategory | null;
};

type PrismaAccountMutableFields = {
  readonly connectionId?: string | null;
  readonly status?: PrismaAccountStatus;
  readonly statusReason?: string | null;
  readonly balanceCents?: bigint;
  readonly availableCents?: bigint | null;
  readonly creditLimitCents?: bigint | null;
  readonly creditLimitSource?: CreditLimitSource | null;
  readonly creditLimitAsOf?: Date | null;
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
  readonly id?: { readonly in: string[] };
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
  readonly splitChildren?: {
    readonly some: { readonly category: { readonly name: string } };
  };
  readonly date?: { readonly gte?: Date; readonly lte?: Date };
  readonly createdAt?: { readonly gt: Date };
  readonly AND?: PrismaTransactionWhereInput[];
  readonly OR?: PrismaTransactionWhereInput[];
};

export type FinancePrismaTx = InvestmentDelegates &
  DocumentDelegates & {
    /** Missing from the in-memory database. */
    readonly $queryRaw?: (
      query: TemplateStringsArray,
      ...values: readonly unknown[]
    ) => Promise<unknown>;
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
        readonly where?: {
          readonly accountId?: string;
          readonly asOfDate?: { readonly gte: Date; readonly lte: Date };
        };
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
          readonly availableCents?: bigint | null;
          readonly source: string;
          readonly createdAt?: Date;
        };
        readonly create: {
          readonly accountId: string;
          readonly asOfDate: Date;
          readonly balanceCents: bigint;
          readonly availableCents?: bigint | null;
          readonly source: string;
          readonly createdAt?: Date;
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
        readonly orderBy?: { readonly sortOrder?: "asc" | "desc" };
      }) => Promise<PrismaCategory[]>;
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
              readonly id?: "asc" | "desc";
            }[];
        readonly take?: number;
        readonly skip?: number;
      }) => Promise<PrismaTransactionWithRelations[]>;
      readonly count: (args?: {
        readonly where?: PrismaTransactionWhereInput;
      }) => Promise<number>;
      readonly findUnique: (args: {
        readonly where:
          | { readonly id: string }
          | { readonly dedupHash: string };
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
        readonly where: PrismaTransactionWhereInput;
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
          readonly isHidden?: boolean;
          readonly flowOverride?: PrismaFlowType | null;
          readonly flaggedAt?: Date | null;
        };
        readonly include?: PrismaTransactionInclude;
      }) => Promise<PrismaTransactionWithRelations>;
      readonly updateMany: (args: {
        readonly where:
          | { readonly accountId: string }
          | { readonly parentTransactionId: string };
        readonly data:
          | { readonly accountId: string }
          | { readonly isHidden: boolean }
          | { readonly date: Date };
      }) => Promise<{ readonly count: number }>;
      readonly deleteMany: (args: {
        readonly where: { readonly parentTransactionId: string };
      }) => Promise<{ readonly count: number }>;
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
    readonly syncConnection: SyncConnectionDelegate;
    readonly financeEmailRef: EmailRefDelegate;
    readonly creditScore: CreditScoreDelegate;
    readonly benefitProfile: ProfileDelegate;
    readonly recurringSeries: {
      findMany: () => Promise<RecurringSeries[]>;
      upsert: (args: {
        where: { id: string };
        create: ScheduleFields & { id: string };
        update: ScheduleFields;
      }) => Promise<RecurringSeries>;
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
          readonly action?: { readonly in: string[] };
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
  readonly $disconnect: () => Promise<void>;
};

/** Prisma's five-second default is too short for a full account sync. */
export const BATCH_TRANSACTION = { timeout: 120_000 } as const;

export const TX_INCLUDE = {
  account: true,
  category: true,
  splitChildren: { include: { category: true } },
  enrichments: true,
} as const;

/** Transactions a person still has to look at. */
export const AWAITING_REVIEW = {
  isHidden: false,
  parentTransactionId: null,
  needsReview: true,
  account: { status: { not: "excluded" } },
} as const satisfies PrismaTransactionWhereInput;
