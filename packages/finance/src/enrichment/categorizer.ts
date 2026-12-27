/**
 * 3-Tier transaction categorizer:
 * - Tier 1: Deterministic rules via `packages/finance/src/engine/rules.ts`
 *   (including Transfer Guard + `hints.txt` parsing)
 * - Tier 2: Historical merchant/item memory lookup (`HistoricalMemoryIndex`)
 * - Tier 3: Swappable `LlmCategorizerPort` fallback with configurable
 *   auto-approve confidence threshold (default 0.90; below stays `review`).
 *
 * Non-negotiable invariant: `applyTransferGuard` is enforced across ALL tiers.
 */

import type { CategoryType } from "@shepherdjerred/finance/engine/budget-types.ts";
import type { CategorizationRuleDef } from "@shepherdjerred/finance/engine/hints-parser.ts";
import {
  type BlockedRuleRecord,
  evaluateRules,
  parseHintsTxt,
} from "@shepherdjerred/finance/engine/rules.ts";
import {
  type CategoryLookup,
  buildCategoryLookup,
  checkProposedCategoryGuard,
  combineNotes,
  hintRuleToDef,
  resolveCurrentCategoryType,
} from "./categorizer-helpers.ts";
import type { HistoricalMemoryIndex } from "./memory.ts";
import type {
  ActiveVendor,
  CategorizationTier,
  CategoryOption,
  EnrichmentDecisionStatus,
  EnrichmentTransactionInput,
  LlmCategorizerInput,
  LlmCategorizerPort,
  ReceiptLineItem,
} from "./types.ts";

export const DEFAULT_AUTO_APPROVE_THRESHOLD = 0.9;

export type CategorizationContext = {
  readonly rules?: readonly CategorizationRuleDef[];
  readonly hintsText?: string;
  readonly categories?: readonly CategoryOption[];
  readonly memory?: HistoricalMemoryIndex;
  readonly llmCategorizer?: LlmCategorizerPort;
  readonly autoApproveThreshold?: number;
};

export type VendorCategorizationContext = {
  readonly vendor?: ActiveVendor | null;
  readonly vendorMerchant?: string;
  readonly vendorCategory?: string;
  readonly vendorNote?: string;
  readonly receiptItems?: readonly ReceiptLineItem[];
};

export type CategorizationDecision = {
  readonly tier?: CategorizationTier;
  readonly category?: string;
  readonly categoryId?: string;
  readonly merchant?: string;
  readonly tags: readonly string[];
  readonly confidence: number;
  readonly status: EnrichmentDecisionStatus;
  readonly reasoning?: string;
  readonly blockedByTransferGuard: readonly BlockedRuleRecord[];
};

type TierEvalEnv = {
  readonly tx: EnrichmentTransactionInput;
  readonly context: CategorizationContext;
  readonly lookup: CategoryLookup;
  readonly currentType: CategoryType | null;
  readonly threshold: number;
  readonly vendorContext?: VendorCategorizationContext;
};

function buildCombinedRules(
  context: CategorizationContext,
  lookup: CategoryLookup,
): CategorizationRuleDef[] {
  const explicitRules = context.rules ?? [];
  const maxPriority = explicitRules.reduce(
    (max, rule) => Math.max(max, rule.priority),
    0,
  );
  const hintsText = context.hintsText?.trim() ?? "";
  const hintRules =
    hintsText.length > 0
      ? parseHintsTxt(hintsText).rules.map((hint) =>
          hintRuleToDef(hint, lookup, maxPriority + 1000),
        )
      : [];
  return [...explicitRules, ...hintRules];
}

function tryTier1Rules(env: TierEvalEnv): CategorizationDecision | null {
  const { tx, context, lookup, currentType, vendorContext } = env;
  const ruleResult = evaluateRules(
    {
      merchantName: vendorContext?.vendorMerchant ?? tx.merchant,
      originalStatement: tx.originalStatement ?? null,
      notes: combineNotes(tx.notes, vendorContext?.vendorNote),
      accountName: tx.accountName,
      amountCents: tx.amountCents,
      currentCategoryId: tx.categoryId ?? null,
      currentCategoryType: currentType,
      ...(tx.existingTags === undefined
        ? {}
        : { existingTags: tx.existingTags }),
    },
    buildCombinedRules(context, lookup),
    lookup.typeById,
  );

  if (ruleResult.matchedRuleIds.length === 0) {
    return null;
  }

  const blocked = ruleResult.blockedByTransferGuard;
  const resolvedCat =
    ruleResult.categoryId === null
      ? undefined
      : lookup.byId.get(ruleResult.categoryId);
  const needsReview = ruleResult.needsReview === true || blocked.length > 0;

  return {
    tier: 1,
    ...(resolvedCat === undefined
      ? {}
      : { category: resolvedCat.name, categoryId: resolvedCat.id }),
    ...(ruleResult.merchantName === tx.merchant
      ? {}
      : { merchant: ruleResult.merchantName }),
    tags: ruleResult.tags,
    confidence: blocked.length > 0 ? 0.5 : 1,
    status: needsReview ? "review" : "auto_approved",
    reasoning: `Matched rule(s): ${ruleResult.matchedRuleIds.join(", ")}`,
    blockedByTransferGuard: blocked,
  };
}

function tryTier2Memory(env: TierEvalEnv): CategorizationDecision | null {
  const { tx, context, lookup, currentType, threshold, vendorContext } = env;
  if (context.memory === undefined) {
    return null;
  }
  const match = context.memory.lookup(
    vendorContext?.vendorMerchant ?? tx.merchant,
    vendorContext?.receiptItems,
  );
  if (match === null) {
    return null;
  }

  const guardCheck = checkProposedCategoryGuard({
    currentType,
    proposedCategory: match.category,
    ...(match.categoryId === undefined
      ? {}
      : { proposedCategoryId: match.categoryId }),
    lookup,
    sourceRuleId: "tier2-historical-memory",
  });
  if (!guardCheck.allowed) {
    return {
      tier: 2,
      tags: tx.existingTags ?? [],
      confidence: 0,
      status: "review",
      reasoning: "Historical memory proposal blocked by Transfer Guard",
      blockedByTransferGuard: [guardCheck.blocked],
    };
  }

  return {
    tier: 2,
    category: match.category,
    ...(guardCheck.resolvedId === undefined
      ? {}
      : { categoryId: guardCheck.resolvedId }),
    tags: tx.existingTags ?? [],
    confidence: match.confidence,
    status: match.confidence >= threshold ? "auto_approved" : "review",
    reasoning: `Historical ${match.source} memory (${String(match.sampleCount)} approved matches)`,
    blockedByTransferGuard: [],
  };
}

function tryVendorDefault(env: TierEvalEnv): CategorizationDecision | null {
  const { tx, lookup, currentType, threshold, vendorContext } = env;
  if (vendorContext?.vendorCategory === undefined) {
    return null;
  }
  const guardCheck = checkProposedCategoryGuard({
    currentType,
    proposedCategory: vendorContext.vendorCategory,
    lookup,
    sourceRuleId: `vendor-default:${vendorContext.vendor ?? "unknown"}`,
  });
  if (!guardCheck.allowed) {
    return {
      tags: tx.existingTags ?? [],
      confidence: 0,
      status: "review",
      blockedByTransferGuard: [guardCheck.blocked],
    };
  }
  return {
    category: vendorContext.vendorCategory,
    ...(guardCheck.resolvedId === undefined
      ? {}
      : { categoryId: guardCheck.resolvedId }),
    tags: tx.existingTags ?? [],
    confidence: 0.95,
    status: 0.95 >= threshold ? "auto_approved" : "review",
    blockedByTransferGuard: [],
  };
}

function buildLlmCategorizationInput(env: TierEvalEnv): LlmCategorizerInput {
  const { tx, context, vendorContext } = env;
  return {
    transaction: tx,
    candidateCategories: context.categories ?? [],
    ...(context.hintsText === undefined
      ? {}
      : { hintsText: context.hintsText }),
    ...(vendorContext?.receiptItems === undefined
      ? {}
      : { receiptItems: vendorContext.receiptItems }),
    ...(vendorContext?.vendor === undefined
      ? {}
      : { vendor: vendorContext.vendor }),
    ...(vendorContext?.vendorNote === undefined
      ? {}
      : { vendorNote: vendorContext.vendorNote }),
  };
}

async function tryTier3Llm(
  env: TierEvalEnv,
): Promise<CategorizationDecision | null> {
  const { tx, context, lookup, currentType, threshold } = env;
  if (context.llmCategorizer === undefined) {
    return null;
  }
  const llmOutput = await context.llmCategorizer.categorize(
    buildLlmCategorizationInput(env),
  );
  if (llmOutput === null) {
    return null;
  }

  const guardCheck = checkProposedCategoryGuard({
    currentType,
    proposedCategory: llmOutput.category,
    lookup,
    sourceRuleId: "tier3-llm-categorizer",
  });
  const tags = tx.existingTags ?? [];
  if (!guardCheck.allowed) {
    return {
      tier: 3,
      tags,
      confidence: 0,
      status: "review",
      reasoning: `LLM proposal blocked by Transfer Guard: ${llmOutput.reasoning}`,
      blockedByTransferGuard: [guardCheck.blocked],
    };
  }

  const clamped = Math.max(0, Math.min(1, llmOutput.confidence));
  return {
    tier: 3,
    category: llmOutput.category,
    ...(guardCheck.resolvedId === undefined
      ? {}
      : { categoryId: guardCheck.resolvedId }),
    ...(llmOutput.merchant === undefined
      ? {}
      : { merchant: llmOutput.merchant }),
    tags,
    confidence: clamped,
    status: clamped >= threshold ? "auto_approved" : "review",
    reasoning: llmOutput.reasoning,
    blockedByTransferGuard: [],
  };
}

export async function categorizeTransaction(
  tx: EnrichmentTransactionInput,
  context: CategorizationContext,
  vendorContext?: VendorCategorizationContext,
): Promise<CategorizationDecision> {
  const lookup = buildCategoryLookup(context.categories);
  const env: TierEvalEnv = {
    tx,
    context,
    lookup,
    currentType: resolveCurrentCategoryType(tx, lookup),
    threshold: context.autoApproveThreshold ?? DEFAULT_AUTO_APPROVE_THRESHOLD,
    ...(vendorContext === undefined ? {} : { vendorContext }),
  };

  return (
    tryTier1Rules(env) ??
    tryTier2Memory(env) ??
    tryVendorDefault(env) ??
    (await tryTier3Llm(env)) ?? {
      tags: tx.existingTags ?? [],
      confidence: 0,
      status: "review",
      blockedByTransferGuard: [],
    }
  );
}
