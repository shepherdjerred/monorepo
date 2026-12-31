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
  /** Every row waiting for review, the same merchant's rows together. */
  readonly transactions: readonly EnrichmentTransactionInput[];
  /** Questions the model already answered, by transaction. */
  readonly answered: ReadonlyMap<string, string>;
  readonly history: readonly HistoricalTransactionRecord[];
  readonly categories: readonly CategoryOption[];
  readonly rules: readonly CategorizationRuleDef[];
  readonly hintsText: string;
  readonly emails: readonly EnrichmentEmailInput[];
  readonly documents: readonly StoredDocument[];
};

export type GroomedProposal = EnrichmentProposal & {
  readonly fingerprint?: string;
};

export type GroomingStore = {
  readonly readInput: () => Promise<GroomingInput>;
  readonly apply: (
    proposals: readonly GroomedProposal[],
  ) => Promise<{ readonly appliedCount: number }>;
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
  /** A category the row did not get, because its type differs. */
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
