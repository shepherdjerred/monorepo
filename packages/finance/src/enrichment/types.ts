/**
 * Canonical types for the provider-agnostic transaction enrichment and
 * categorization pipeline.
 * Pure TypeScript — zero DB, HTTP, DOM, or React dependencies.
 */

import { z } from "zod";
import type { CategoryType } from "@shepherdjerred/finance/engine/flows.ts";
import type { CategorizationRuleDef } from "@shepherdjerred/finance/engine/hints-parser.ts";
import type { Cents } from "@shepherdjerred/finance/engine/money.ts";
import type { BlockedRuleRecord } from "@shepherdjerred/finance/engine/rules.ts";

export const NOTE_PREFIX = "🧾 ";

export const ACTIVE_VENDORS = [
  "costco",
  "amazon",
  "usaa",
  "venmo",
  "apple",
  "workday-payslip",
  "schwab-equity",
  "loan-statement",
] as const;

export type ActiveVendor = (typeof ACTIVE_VENDORS)[number];

export const ActiveVendorSchema = z.enum(ACTIVE_VENDORS);

/**
 * Compatible with `packages/mailbox` `MailboxMessageRecord` fields
 * (`id`, `subject`, `fromAddress`, `receivedAt`, `excerptText`) plus an
 * optional decoded `rawBody` for full-body parsing.
 */
export type EnrichmentEmailInput = {
  readonly id: string;
  readonly subject: string;
  readonly fromAddress: string;
  readonly receivedAt: Date | string;
  readonly excerptText: string;
  readonly rawBody?: string;
};

export const EnrichmentEmailInputSchema = z.object({
  id: z.string().min(1),
  subject: z.string(),
  fromAddress: z.string(),
  receivedAt: z.union([z.date(), z.string()]),
  excerptText: z.string(),
  rawBody: z.string().optional(),
});

export type TransactionStatus = "posted" | "pending" | "review" | "approved";

export type EnrichmentTransactionInput = {
  readonly id: string;
  readonly date: string; // YYYY-MM-DD
  readonly amountCents: Cents; // negative = outflow, positive = inflow
  readonly merchant: string;
  readonly accountName: string;
  /** Money leaving such an account buys something to own, or is a fee. */
  readonly holdsInvestments?: boolean;
  readonly category?: string | null;
  readonly categoryId?: string | null;
  readonly categoryType?: CategoryType | null;
  readonly originalStatement?: string | null;
  readonly notes?: string | null;
  readonly existingTags?: readonly string[];
  readonly isSplit?: boolean;
  readonly status: TransactionStatus;
};

export type EnrichmentSplitProposal = {
  readonly label: string;
  readonly amountCents: Cents;
  readonly category?: string;
  readonly note?: string;
};

export type CategorizationTier = 1 | 2 | 3;

export type EnrichmentDecisionStatus = "auto_approved" | "review";

export type CategorizationDecision = {
  readonly tier?: CategorizationTier;
  readonly category?: string;
  readonly categoryId?: string;
  readonly merchant?: string;
  readonly tags: readonly string[];
  readonly confidence: number;
  readonly status: EnrichmentDecisionStatus;
  readonly reasoning?: string;
  readonly suggestedCategory?: string;
  readonly blockedByTransferGuard: readonly BlockedRuleRecord[];
};

export type EnrichmentProposal = {
  readonly transactionId: string;
  readonly vendor: ActiveVendor | null;
  readonly sourceTruth: boolean;
  readonly confidence: number;
  readonly status: EnrichmentDecisionStatus;
  readonly tier?: CategorizationTier;
  /** What a receipt or statement says; empty without one. */
  readonly note: string;
  /** Why this category, or why a person has to decide. */
  readonly reason: string;
  readonly proposedMerchant?: string;
  readonly proposedCategory?: string;
  readonly proposedCategoryId?: string;
  /** Fits, but would change the type of the money, so it is not applied. */
  readonly suggestedCategory?: string;
  readonly tags?: readonly string[];
  readonly splits?: readonly EnrichmentSplitProposal[];
  readonly emailRefIds: readonly string[];
  readonly documentTitle?: string;
  /** Names the receipt or statement, so that no other row may use it. */
  readonly evidenceKey?: string;
  readonly blockedByTransferGuard?: readonly BlockedRuleRecord[];
};

export type ReceiptLineItem = {
  readonly title: string;
  readonly amountCents: Cents;
  readonly categoryHint?: string;
  readonly isSubscription?: boolean;
};

export type CategoryOption = {
  readonly id: string;
  readonly name: string;
  readonly type: CategoryType;
};

export type LlmCategorizerInput = {
  readonly transaction: EnrichmentTransactionInput;
  readonly candidateCategories: readonly CategoryOption[];
  readonly hintsText?: string;
  readonly receiptItems?: readonly ReceiptLineItem[];
  readonly vendor?: ActiveVendor | null;
  readonly vendorNote?: string;
};

export type LlmCategorizerOutput = {
  readonly category: string;
  readonly merchant?: string;
  readonly confidence: number;
  readonly reasoning: string;
};

/**
 * Swappable LLM categorization port so `@shepherdjerred/llm-gateway` (or a
 * test double) plugs in cleanly without coupling the pure pipeline to HTTP.
 */
export type LlmCategorizerPort = {
  readonly categorize: (
    input: LlmCategorizerInput,
  ) => Promise<LlmCategorizerOutput | null>;
};

export type HistoricalTransactionRecord = {
  readonly merchant: string;
  readonly category: string;
  readonly categoryId?: string;
  readonly itemTitles?: readonly string[];
  readonly approved: boolean;
};

export type VendorMatchEvidence = {
  readonly transactionId: string;
  readonly vendor: ActiveVendor;
  readonly sourceTruth: boolean;
  readonly confidence: number;
  readonly note: string;
  readonly proposedMerchant?: string;
  readonly proposedCategory?: string;
  readonly splits?: readonly EnrichmentSplitProposal[];
  readonly receiptItems?: readonly ReceiptLineItem[];
  readonly emailRefIds: readonly string[];
  readonly documentTitle?: string;
};

export type EnrichmentPipelineInput = {
  readonly transactions: readonly EnrichmentTransactionInput[];
  readonly emails: readonly EnrichmentEmailInput[];
  /** Matches from imported documents, which outrank an email's. */
  readonly documentEvidence?: readonly VendorMatchEvidence[];
  /** Receipts and statements that already explain another transaction. */
  readonly claimedEvidence?: ReadonlySet<string>;
  readonly rules?: readonly CategorizationRuleDef[];
  readonly hintsText?: string;
  readonly categories?: readonly CategoryOption[];
  readonly history?: readonly HistoricalTransactionRecord[];
  readonly llmCategorizer?: LlmCategorizerPort;
  readonly autoApproveThreshold?: number;
};

export type EnrichmentPipelineSummary = {
  readonly totalTransactions: number;
  readonly vendorMatchedCount: number;
  readonly byVendor: Readonly<Partial<Record<ActiveVendor, number>>>;
  readonly byTier: Readonly<Record<CategorizationTier, number>>;
  readonly autoApprovedCount: number;
  readonly reviewCount: number;
  readonly splitCount: number;
  readonly transferGuardBlockedCount: number;
};

export type EnrichmentPipelineResult = {
  readonly proposals: readonly EnrichmentProposal[];
  readonly summary: EnrichmentPipelineSummary;
};
