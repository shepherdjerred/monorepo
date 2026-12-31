import type { StoredDocument } from "@shepherdjerred/finance/documents/records.ts";
import type { FinanceEmailRef } from "#generated/prisma/client.ts";
import type { CategorizationRuleDef } from "@shepherdjerred/finance/engine/hints-parser.ts";
import type {
  CategorizationTier,
  CategoryOption,
  EnrichmentEmailInput,
  EnrichmentProposal,
  EnrichmentTransactionInput,
  HistoricalTransactionRecord,
} from "@shepherdjerred/finance/enrichment/types.ts";

/** Everything one grooming batch reads from the ledger. */
export type GroomingInput = {
  /**
   * Every row waiting for review, the same merchant's rows together. Rows the
   * model failed on before come last, so that they cannot hold up the others.
   */
  readonly transactions: readonly EnrichmentTransactionInput[];
  /** When each row last changed, so a later decision can be recognised. */
  readonly versions: ReadonlyMap<string, Date>;
  /** Questions the model already answered, by transaction. */
  readonly answered: ReadonlyMap<string, string>;
  /** Rows the model failed on too recently to ask again. */
  readonly resting: ReadonlySet<string>;
  readonly history: readonly HistoricalTransactionRecord[];
  readonly categories: readonly CategoryOption[];
  readonly rules: readonly CategorizationRuleDef[];
  readonly hintsText: string;
  readonly emails: readonly EnrichmentEmailInput[];
  readonly documents: readonly StoredDocument[];
  /** Receipts and statements that explain a row no longer in the queue. */
  readonly claimedEvidence: ReadonlySet<string>;
};

export type GroomedProposal = EnrichmentProposal & {
  readonly fingerprint?: string;
};

export type GroomingStore = {
  readonly readInput: () => Promise<GroomingInput>;
  /** Skips every row that changed since `versions` was read. */
  readonly apply: (
    proposals: readonly GroomedProposal[],
    versions: GroomingInput["versions"],
  ) => Promise<{ readonly appliedCount: number }>;
  /** The model was asked about these and had no answer; others go first. */
  readonly rememberFailures: (ids: readonly string[]) => Promise<void>;
  /** Runs the work unless grooming runs already; then it returns null. */
  readonly exclusively: <T>(work: () => Promise<T>) => Promise<T | null>;
  /** Keeps each email once; returns how many were new. */
  readonly saveEmails: (
    emails: readonly EnrichmentEmailInput[],
  ) => Promise<number>;
};

/** Kept in `externalRefs.grooming`: what was suggested for a row, and why. */
export type GroomingRecord = {
  readonly tier: CategorizationTier | null;
  readonly confidence: number;
  readonly reason: string;
  /** A guess that waits for a person. It counts for nothing until then. */
  readonly suggestedCategory: string | null;
  readonly fingerprint: string | null;
};

export type EmailRefDelegate = {
  readonly findMany: (args?: {
    readonly where?: {
      readonly receivedAt?: { readonly gte: Date };
      readonly transactionId?: string;
    };
    readonly orderBy?: { readonly receivedAt: "asc" | "desc" };
  }) => Promise<FinanceEmailRef[]>;
  readonly createMany: (args: {
    readonly data: {
      readonly messageId: string;
      readonly fromAddress: string;
      readonly subject: string;
      readonly receivedAt: Date;
      readonly kind: string;
      readonly extractedData: Readonly<Record<string, string>>;
    }[];
    readonly skipDuplicates: true;
  }) => Promise<{ readonly count: number }>;
  readonly updateMany: (args: {
    readonly where: { readonly messageId: { readonly in: string[] } };
    readonly data: {
      readonly transactionId: string;
      readonly processedAt: Date;
    };
  }) => Promise<{ readonly count: number }>;
};
