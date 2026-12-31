/** One grooming batch: decide what can be decided, save it, report the rest. */

import { collectDocumentEvidence } from "@shepherdjerred/finance/documents/collect.ts";
import type {
  LlmCategorizerRun,
  LlmCategorizerRunSummary,
} from "@shepherdjerred/finance/enrichment/llm/categorizer.ts";
import { createModelBatch } from "@shepherdjerred/finance/enrichment/model-batch.ts";
import { runEnrichmentPipeline } from "@shepherdjerred/finance/enrichment/pipeline.ts";
import type { EnrichmentProposal } from "@shepherdjerred/finance/enrichment/types.ts";
import type { GroomedProposal, GroomingStore } from "./types.ts";

/** Short enough to answer well inside an HTTP timeout. */
const MODEL_TRANSACTIONS_PER_BATCH = 25;

export type GroomingBatchResult = {
  readonly transactionsProcessed: number;
  readonly tier1Categorized: number;
  readonly tier2Categorized: number;
  readonly tier3Categorized: number;
  readonly autoApproved: number;
  /** Rows still waiting for a person after this batch. */
  readonly awaitingReview: number;
  readonly uncategorizedRemaining: number;
  /** Rows another batch would ask the model about. */
  readonly remaining: number;
  readonly model: {
    readonly configured: boolean;
    readonly calls: number;
    readonly costUsd: number;
    /** The model is unavailable; asking again now would not help. */
    readonly stopped: boolean;
    readonly failures: Readonly<Record<string, number>>;
  };
};

function countFailures(
  failures: LlmCategorizerRunSummary["failures"],
): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const { kind } of failures) counts[kind] = (counts[kind] ?? 0) + 1;
  return counts;
}

function describeModel(
  model: LlmCategorizerRun | undefined,
): GroomingBatchResult["model"] {
  if (model === undefined) {
    return {
      configured: false,
      calls: 0,
      costUsd: 0,
      stopped: false,
      failures: {},
    };
  }
  const { failures, ...spent } = model.summary();
  return { configured: true, ...spent, failures: countFailures(failures) };
}

function saysSomething(proposal: EnrichmentProposal): boolean {
  return (
    proposal.tier !== undefined ||
    proposal.vendor !== null ||
    proposal.suggestedCategory !== undefined
  );
}

export async function runGroomingBatch(
  store: GroomingStore,
  model: LlmCategorizerRun | undefined,
): Promise<GroomingBatchResult> {
  const input = await store.readInput();
  const batch =
    model === undefined
      ? undefined
      : createModelBatch({
          port: model,
          maxTransactions: MODEL_TRANSACTIONS_PER_BATCH,
          answered: input.answered,
        });
  const { proposals } = await runEnrichmentPipeline({
    transactions: input.transactions,
    emails: input.emails,
    documentEvidence: collectDocumentEvidence(
      input.transactions,
      input.documents,
    ),
    claimedEvidence: input.claimedEvidence,
    rules: input.rules,
    hintsText: input.hintsText,
    categories: input.categories,
    history: input.history,
    ...(batch === undefined ? {} : { llmCategorizer: batch.port }),
  });

  const settled = proposals.filter(
    ({ transactionId: id }) =>
      batch === undefined ||
      !(
        batch.deferred.has(id) ||
        batch.unchanged.has(id) ||
        batch.unanswered.has(id)
      ),
  );
  const decided: GroomedProposal[] = settled
    .filter((proposal) => saysSomething(proposal))
    .map((proposal) => {
      const fingerprint = batch?.fingerprints.get(proposal.transactionId);
      return fingerprint === undefined
        ? proposal
        : { ...proposal, fingerprint };
    });
  await store.apply(decided, input.versions);

  const inTier = (tier: number) =>
    decided.filter((proposal) => proposal.tier === tier).length;
  const autoApproved = decided.filter(
    (proposal) => proposal.status === "auto_approved",
  ).length;
  const uncategorized = new Set(
    input.transactions
      .filter((tx) => (tx.category ?? null) === null)
      .map((tx) => tx.id),
  );
  for (const proposal of decided) {
    if (
      proposal.status === "auto_approved" &&
      proposal.proposedCategory !== undefined
    ) {
      uncategorized.delete(proposal.transactionId);
    }
  }
  return {
    transactionsProcessed: input.transactions.length,
    tier1Categorized: inTier(1),
    tier2Categorized: inTier(2),
    tier3Categorized: inTier(3),
    autoApproved,
    awaitingReview: input.transactions.length - autoApproved,
    uncategorizedRemaining: uncategorized.size,
    remaining: batch?.deferred.size ?? 0,
    model: describeModel(model),
  };
}
