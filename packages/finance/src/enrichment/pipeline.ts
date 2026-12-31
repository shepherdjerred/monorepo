/**
 * Provider-agnostic transaction enrichment & categorization pipeline.
 *
 * Orchestrates:
 * 1. Active vendor email parsing & transaction matching across the 8 active
 *    vendors (Costco, Amazon, USAA, Venmo, Apple, Workday Payslip, Schwab RSU,
 *    Audi Financial / Edfinancial loan statements).
 * 2. Tier 1 -> Tier 2 -> Tier 3 categorization with non-negotiable Transfer Guard.
 * 3. Deterministic `EnrichmentProposal[]` + summary statistics.
 */

import {
  type CategorizationContext,
  type CategorizationDecision,
  DEFAULT_AUTO_APPROVE_THRESHOLD,
  type VendorCategorizationContext,
  categorizeTransaction,
} from "./categorizer.ts";
import { purposeOfName } from "@shepherdjerred/finance/engine/flows.ts";
import { HistoricalMemoryIndex } from "./memory.ts";
import type {
  ActiveVendor,
  CategorizationTier,
  EnrichmentDecisionStatus,
  EnrichmentEmailInput,
  EnrichmentPipelineInput,
  EnrichmentPipelineResult,
  EnrichmentPipelineSummary,
  EnrichmentProposal,
  EnrichmentTransactionInput,
  VendorMatchEvidence,
} from "./types.ts";
import { matchAmazonTransactions, parseAmazonEmail } from "./vendors/amazon.ts";
import { matchAppleTransactions, parseAppleEmail } from "./vendors/apple.ts";
import { matchCostcoTransactions, parseCostcoEmail } from "./vendors/costco.ts";
import {
  matchLoanTransactions,
  parseLoanStatementEmail,
} from "./vendors/loan-statement.ts";
import {
  matchSchwabVestTransactions,
  parseSchwabEquityEmail,
} from "./vendors/schwab-equity.ts";
import { matchUsaaTransactions, parseUsaaEmail } from "./vendors/usaa.ts";
import { matchVenmoTransactions, parseVenmoEmail } from "./vendors/venmo.ts";
import {
  matchWorkdayPayslips,
  parseWorkdayPayslipEmail,
} from "./vendors/workday-payslip.ts";

/** The same for every copy of one receipt, and different for any other. */
function evidenceKey({ documentTitle, note }: VendorMatchEvidence): string {
  return `${documentTitle ?? ""}|${note}`;
}

function collectVendorEvidence(
  transactions: readonly EnrichmentTransactionInput[],
  emails: readonly EnrichmentEmailInput[],
  claimed: ReadonlySet<string>,
): Map<string, VendorMatchEvidence> {
  const costcoReceipts = emails
    .map((email) => parseCostcoEmail(email))
    .filter((item) => item !== null);
  const amazonOrders = emails
    .map((email) => parseAmazonEmail(email))
    .filter((item) => item !== null);
  const usaaStatements = emails
    .map((email) => parseUsaaEmail(email))
    .filter((item) => item !== null);
  const venmoPayments = emails
    .map((email) => parseVenmoEmail(email))
    .filter((item) => item !== null);
  const appleReceipts = emails
    .map((email) => parseAppleEmail(email))
    .filter((item) => item !== null);
  const workdayPayslips = emails
    .map((email) => parseWorkdayPayslipEmail(email))
    .filter((item) => item !== null);
  const schwabVests = emails
    .map((email) => parseSchwabEquityEmail(email))
    .filter((item) => item !== null);
  const loanStatements = emails
    .map((email) => {
      try {
        return parseLoanStatementEmail(email);
      } catch {
        return null;
      }
    })
    .filter((item) => item !== null);

  const allMatches: VendorMatchEvidence[] = [
    ...matchCostcoTransactions(transactions, costcoReceipts),
    ...matchAmazonTransactions(transactions, amazonOrders),
    ...matchUsaaTransactions(transactions, usaaStatements),
    ...matchVenmoTransactions(transactions, venmoPayments),
    ...matchAppleTransactions(transactions, appleReceipts),
    ...matchWorkdayPayslips(transactions, workdayPayslips),
    ...matchSchwabVestTransactions(transactions, schwabVests),
    ...matchLoanTransactions(transactions, loanStatements),
  ];

  const byTx = new Map<string, VendorMatchEvidence>();
  for (const match of allMatches) {
    if (claimed.has(evidenceKey(match))) continue;
    const existing = byTx.get(match.transactionId);
    if (
      existing === undefined ||
      match.confidence > existing.confidence ||
      (match.confidence === existing.confidence &&
        match.vendor.localeCompare(existing.vendor) < 0)
    ) {
      byTx.set(match.transactionId, match);
    }
  }
  return byTx;
}

function toVendorContext(
  evidence: VendorMatchEvidence | undefined,
): VendorCategorizationContext | undefined {
  if (evidence === undefined) {
    return undefined;
  }
  return {
    vendor: evidence.vendor,
    ...(evidence.proposedMerchant === undefined
      ? {}
      : { vendorMerchant: evidence.proposedMerchant }),
    ...(evidence.proposedCategory === undefined
      ? {}
      : { vendorCategory: evidence.proposedCategory }),
    vendorNote: evidence.note,
    ...(evidence.receiptItems === undefined
      ? {}
      : { receiptItems: evidence.receiptItems }),
  };
}

function resolveConfidenceAndStatus(
  decision: CategorizationDecision,
  evidence: VendorMatchEvidence | undefined,
  options: { readonly threshold: number; readonly hasCategory: boolean },
): { readonly confidence: number; readonly status: EnrichmentDecisionStatus } {
  if (decision.blockedByTransferGuard.length > 0) {
    return { confidence: 0, status: "review" };
  }
  if (decision.tier !== undefined) {
    return { confidence: decision.confidence, status: decision.status };
  }
  const confidence = evidence?.confidence ?? decision.confidence;
  // A receipt proves the purchase, not a category nobody has chosen.
  const vendorAutoApproved =
    options.hasCategory &&
    evidence?.sourceTruth === true &&
    confidence >= options.threshold;
  return {
    confidence,
    status: vendorAutoApproved ? "auto_approved" : decision.status,
  };
}

function optionalProposalFields(
  evidence: VendorMatchEvidence | undefined,
  decision: CategorizationDecision,
): Partial<EnrichmentProposal> {
  const proposedMerchant = decision.merchant ?? evidence?.proposedMerchant;
  const splits = evidence?.splits;
  return {
    ...(decision.tier === undefined ? {} : { tier: decision.tier }),
    ...(proposedMerchant === undefined ? {} : { proposedMerchant }),
    ...(decision.category === undefined
      ? {}
      : { proposedCategory: decision.category }),
    ...(decision.categoryId === undefined
      ? {}
      : { proposedCategoryId: decision.categoryId }),
    ...(decision.tags.length > 0 ? { tags: decision.tags } : {}),
    ...(splits !== undefined && splits.length > 0 ? { splits } : {}),
    ...(evidence === undefined ? {} : { evidenceKey: evidenceKey(evidence) }),
    ...(evidence?.documentTitle === undefined
      ? {}
      : { documentTitle: evidence.documentTitle }),
    ...(decision.blockedByTransferGuard.length > 0
      ? { blockedByTransferGuard: decision.blockedByTransferGuard }
      : {}),
  };
}

/**
 * Items count instead of their purchase, so they may not say the money did
 * something else. Only a lender knows how a payment splits into debt and
 * interest, and only for money that was not a transfer or income.
 */
function describeMovedItems(
  tx: EnrichmentTransactionInput,
  evidence: VendorMatchEvidence | undefined,
  decision: CategorizationDecision,
): string | null {
  const category = decision.category ?? tx.category ?? null;
  if (category === null) return null;
  const purpose = purposeOfName(category);
  if (
    evidence?.vendor === "loan-statement" &&
    (purpose === "expense" || purpose === "debt payment")
  ) {
    return null;
  }
  const moved = (evidence?.splits ?? []).find(
    (split) =>
      split.category !== undefined && purposeOfName(split.category) !== purpose,
  );
  return moved?.category === undefined
    ? null
    : `The items include ${moved.category}, which would change part of this from ${purpose} to ${purposeOfName(moved.category)}.`;
}

function assembleProposal(
  tx: EnrichmentTransactionInput,
  evidence: VendorMatchEvidence | undefined,
  decision: CategorizationDecision,
  threshold: number,
): EnrichmentProposal {
  const moved = describeMovedItems(tx, evidence, decision);
  const { confidence, status } = resolveConfidenceAndStatus(
    decision,
    evidence,
    {
      threshold,
      hasCategory: (decision.category ?? tx.category ?? null) !== null,
    },
  );
  return {
    transactionId: tx.id,
    vendor: evidence?.vendor ?? null,
    sourceTruth: evidence?.sourceTruth ?? false,
    confidence,
    status: moved === null ? status : "review",
    note: evidence?.note ?? "",
    reason: moved ?? decision.reasoning ?? "",
    ...(decision.suggestedCategory === undefined
      ? {}
      : { suggestedCategory: decision.suggestedCategory }),
    emailRefIds: evidence?.emailRefIds ?? [],
    ...optionalProposalFields(evidence, decision),
  };
}

function summarizeProposals(
  proposals: readonly EnrichmentProposal[],
): EnrichmentPipelineSummary {
  const byVendor: Partial<Record<ActiveVendor, number>> = {};
  const byTier: Record<CategorizationTier, number> = { 1: 0, 2: 0, 3: 0 };
  let vendorMatchedCount = 0;
  let autoApprovedCount = 0;
  let reviewCount = 0;
  let splitCount = 0;
  let transferGuardBlockedCount = 0;

  for (const proposal of proposals) {
    if (proposal.vendor !== null) {
      vendorMatchedCount += 1;
      byVendor[proposal.vendor] = (byVendor[proposal.vendor] ?? 0) + 1;
    }
    if (proposal.tier !== undefined) {
      byTier[proposal.tier] += 1;
    }
    if (proposal.status === "auto_approved") {
      autoApprovedCount += 1;
    } else {
      reviewCount += 1;
    }
    if (proposal.splits !== undefined && proposal.splits.length > 0) {
      splitCount += 1;
    }
    if (
      proposal.blockedByTransferGuard !== undefined &&
      proposal.blockedByTransferGuard.length > 0
    ) {
      transferGuardBlockedCount += 1;
    }
  }

  return {
    totalTransactions: proposals.length,
    vendorMatchedCount,
    byVendor,
    byTier,
    autoApprovedCount,
    reviewCount,
    splitCount,
    transferGuardBlockedCount,
  };
}

export async function runEnrichmentPipeline(
  input: EnrichmentPipelineInput,
): Promise<EnrichmentPipelineResult> {
  const threshold =
    input.autoApproveThreshold ?? DEFAULT_AUTO_APPROVE_THRESHOLD;
  const memory =
    input.history !== undefined && input.history.length > 0
      ? new HistoricalMemoryIndex(input.history)
      : undefined;

  const categorizationContext: CategorizationContext = {
    ...(input.rules === undefined ? {} : { rules: input.rules }),
    ...(input.hintsText === undefined ? {} : { hintsText: input.hintsText }),
    ...(input.categories === undefined ? {} : { categories: input.categories }),
    ...(memory === undefined ? {} : { memory }),
    ...(input.llmCategorizer === undefined
      ? {}
      : { llmCategorizer: input.llmCategorizer }),
    autoApproveThreshold: threshold,
  };

  const claimed = input.claimedEvidence ?? new Set<string>();
  const vendorEvidenceByTx = collectVendorEvidence(
    input.transactions,
    input.emails,
    claimed,
  );
  // A document agreed with its own printed totals before it was stored.
  for (const match of input.documentEvidence ?? []) {
    if (!claimed.has(evidenceKey(match))) {
      vendorEvidenceByTx.set(match.transactionId, match);
    }
  }

  // The model adapter limits its own concurrency.
  const proposals = await Promise.all(
    input.transactions.map(async (tx) => {
      const evidence = vendorEvidenceByTx.get(tx.id);
      const decision = await categorizeTransaction(
        tx,
        categorizationContext,
        toVendorContext(evidence),
      );
      return assembleProposal(tx, evidence, decision, threshold);
    }),
  );

  return {
    proposals,
    summary: summarizeProposals(proposals),
  };
}
