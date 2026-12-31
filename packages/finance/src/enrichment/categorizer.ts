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

import type {
  CategoryPurpose,
  CategoryType,
} from "@shepherdjerred/finance/engine/flows.ts";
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
  resolveCurrentPurpose,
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
  readonly suggestedCategory?: string;
  readonly blockedByTransferGuard: readonly BlockedRuleRecord[];
};

type TierEvalEnv = {
  readonly tx: EnrichmentTransactionInput;
  readonly context: CategorizationContext;
  readonly lookup: CategoryLookup;
  readonly currentType: CategoryType | null;
  readonly currentPurpose: CategoryPurpose | null;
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

function describeBlocked(
  blocked: BlockedRuleRecord,
  category: string,
  because: string,
): string {
  return `Looks like ${category}, which would change this from ${blocked.fromType} to ${blocked.toType}. ${because}`;
}

/** A category of another type is a suggestion: only a person may accept it. */
function blockedDecision(
  env: TierEvalEnv,
  blocked: BlockedRuleRecord,
  proposal: {
    readonly tier?: CategorizationTier;
    readonly category: string;
    readonly because: string;
  },
): CategorizationDecision {
  return {
    ...(proposal.tier === undefined ? {} : { tier: proposal.tier }),
    tags: env.tx.existingTags ?? [],
    confidence: 0,
    status: "review",
    suggestedCategory: proposal.category,
    reasoning: describeBlocked(blocked, proposal.category, proposal.because),
    blockedByTransferGuard: [blocked],
  };
}

function describePastMatches(count: number, source: "merchant" | "item") {
  return `You filed this ${source} the same way ${String(count)} times.`;
}

/** A rule covers many rows, and may not have meant one that did something else. */
function explainRule(
  lookup: CategoryLookup,
  refused: BlockedRuleRecord | undefined,
): Pick<CategorizationDecision, "reasoning" | "suggestedCategory"> {
  const because = "One of your rules covers it.";
  if (refused === undefined) return { reasoning: because };
  const wanted = lookup.byId.get(refused.targetCategoryId)?.name;
  return wanted === undefined
    ? { reasoning: because }
    : {
        suggestedCategory: wanted,
        reasoning: describeBlocked(refused, wanted, because),
      };
}

function tryTier1Rules(env: TierEvalEnv): CategorizationDecision | null {
  const { tx, context, lookup, currentPurpose, vendorContext } = env;
  const ruleResult = evaluateRules(
    {
      merchantName: vendorContext?.vendorMerchant ?? tx.merchant,
      originalStatement: tx.originalStatement ?? null,
      notes: combineNotes(tx.notes, vendorContext?.vendorNote),
      accountName: tx.accountName,
      amountCents: tx.amountCents,
      currentCategoryId: tx.categoryId ?? null,
      currentPurpose,
      ...(tx.existingTags === undefined
        ? {}
        : { existingTags: tx.existingTags }),
    },
    buildCombinedRules(context, lookup),
    lookup.purposeById,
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
    ...explainRule(lookup, blocked[0]),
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
    currentPurpose: env.currentPurpose,
    proposedCategory: match.category,
    ...(match.categoryId === undefined
      ? {}
      : { proposedCategoryId: match.categoryId }),
    lookup,
    sourceRuleId: "tier2-historical-memory",
  });
  // One merchant's payments can be part principal and part interest. History
  // knows only the merchant, so ask the model, which sees the rest of the row.
  if (
    !guardCheck.allowed &&
    currentType === lookup.typeById.get(guardCheck.blocked.targetCategoryId)
  ) {
    return null;
  }
  if (!guardCheck.allowed) {
    return blockedDecision(env, guardCheck.blocked, {
      tier: 2,
      category: match.category,
      because: describePastMatches(match.sampleCount, match.source),
    });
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
    reasoning: describePastMatches(match.sampleCount, match.source),
    blockedByTransferGuard: [],
  };
}

function tryVendorDefault(env: TierEvalEnv): CategorizationDecision | null {
  const { tx, lookup, threshold, vendorContext } = env;
  if (vendorContext?.vendorCategory === undefined) {
    return null;
  }
  // A receipt parser may name a category this ledger does not have.
  const { byNameLower } = lookup;
  if (
    byNameLower.size > 0 &&
    !byNameLower.has(vendorContext.vendorCategory.toLowerCase())
  ) {
    return null;
  }
  const guardCheck = checkProposedCategoryGuard({
    currentPurpose: env.currentPurpose,
    proposedCategory: vendorContext.vendorCategory,
    lookup,
    sourceRuleId: `vendor-default:${vendorContext.vendor ?? "unknown"}`,
  });
  if (!guardCheck.allowed) {
    return blockedDecision(env, guardCheck.blocked, {
      category: vendorContext.vendorCategory,
      because: "A receipt or statement matches it.",
    });
  }
  return {
    category: vendorContext.vendorCategory,
    ...(guardCheck.resolvedId === undefined
      ? {}
      : { categoryId: guardCheck.resolvedId }),
    tags: tx.existingTags ?? [],
    confidence: 0.95,
    status: 0.95 >= threshold ? "auto_approved" : "review",
    reasoning: "A receipt or statement matches it.",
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
  const { tx, context, lookup, threshold } = env;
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
    currentPurpose: env.currentPurpose,
    proposedCategory: llmOutput.category,
    lookup,
    sourceRuleId: "tier3-llm-categorizer",
  });
  const tags = tx.existingTags ?? [];
  if (!guardCheck.allowed) {
    return blockedDecision(env, guardCheck.blocked, {
      tier: 3,
      category: llmOutput.category,
      because: llmOutput.reasoning,
    });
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
    currentPurpose: resolveCurrentPurpose(tx, lookup),
    threshold: context.autoApproveThreshold ?? DEFAULT_AUTO_APPROVE_THRESHOLD,
    ...(vendorContext === undefined ? {} : { vendorContext }),
  };

  const settled = tryTier1Rules(env);
  if (settled !== null) return settled;
  // Mixed history settles nothing on its own, so the model gets a look first.
  const remembered = tryTier2Memory(env);
  if (remembered?.status === "auto_approved") return remembered;
  return (
    tryVendorDefault(env) ??
    (await tryTier3Llm(env)) ??
    remembered ?? {
      tags: tx.existingTags ?? [],
      confidence: 0,
      status: "review",
      blockedByTransferGuard: [],
    }
  );
}
