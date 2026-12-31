/**
 * Helper types and pure lookup/guard utilities for the 3-tier categorizer.
 */

import type { CategoryType } from "@shepherdjerred/finance/engine/budget-types.ts";
import {
  type CategoryPurpose,
  categoryPurpose,
} from "@shepherdjerred/finance/engine/flows.ts";
import type {
  CategorizationRuleDef,
  ParsedHintRule,
} from "@shepherdjerred/finance/engine/hints-parser.ts";
import {
  type BlockedRuleRecord,
  applyTransferGuard,
} from "@shepherdjerred/finance/engine/rules.ts";
import type { CategoryOption, EnrichmentTransactionInput } from "./types.ts";

export type CategoryLookup = {
  readonly byId: Map<string, CategoryOption>;
  readonly byNameLower: Map<string, CategoryOption>;
  readonly typeById: Map<string, CategoryType>;
};

export function buildCategoryLookup(
  categories: readonly CategoryOption[] | undefined,
): CategoryLookup {
  const byId = new Map<string, CategoryOption>();
  const byNameLower = new Map<string, CategoryOption>();
  const typeById = new Map<string, CategoryType>();

  for (const cat of categories ?? []) {
    byId.set(cat.id, cat);
    byNameLower.set(cat.name.toLowerCase(), cat);
    typeById.set(cat.id, cat.type);
  }
  return { byId, byNameLower, typeById };
}

function inferHintCategoryType(categoryName: string): CategoryType {
  if (/transfer|credit card payment/i.test(categoryName)) {
    return "transfer";
  }
  if (/income|paycheck|salary|dividend|interest earned/i.test(categoryName)) {
    return "income";
  }
  return "expense";
}

export function hintRuleToDef(
  hint: ParsedHintRule,
  lookup: CategoryLookup,
  basePriority: number,
): CategorizationRuleDef {
  const matchedCat = lookup.byNameLower.get(
    hint.targetCategoryName.toLowerCase(),
  );
  const targetId =
    matchedCat?.id ?? `hint:${hint.targetCategoryName.toLowerCase()}`;
  if (matchedCat === undefined && !lookup.typeById.has(targetId)) {
    const inferredType = inferHintCategoryType(hint.targetCategoryName);
    const synthetic: CategoryOption = {
      id: targetId,
      name: hint.targetCategoryName,
      type: inferredType,
    };
    lookup.typeById.set(targetId, inferredType);
    lookup.byId.set(targetId, synthetic);
    lookup.byNameLower.set(hint.targetCategoryName.toLowerCase(), synthetic);
  }

  return {
    id: `hint-line-${String(hint.lineNumber)}`,
    name: `Hint line ${String(hint.lineNumber)}`,
    priority: basePriority + hint.lineNumber,
    isEnabled: true,
    matchField: hint.matchField,
    matchOperator: hint.matchOperator,
    matchPattern: hint.matchPattern,
    targetCategoryId: targetId,
    addTags: hint.addTags,
  };
}

export function resolveCurrentCategoryType(
  tx: EnrichmentTransactionInput,
  lookup: CategoryLookup,
): CategoryType | null {
  if (tx.categoryType !== undefined && tx.categoryType !== null) {
    return tx.categoryType;
  }
  if (tx.categoryId !== undefined && tx.categoryId !== null) {
    return lookup.typeById.get(tx.categoryId) ?? null;
  }
  if (tx.category !== undefined && tx.category !== null) {
    return lookup.byNameLower.get(tx.category.toLowerCase())?.type ?? null;
  }
  return null;
}

/** What the row's current category says the money did, if it has one. */
export function resolveCurrentPurpose(
  tx: EnrichmentTransactionInput,
  lookup: CategoryLookup,
): CategoryPurpose | null {
  const type = resolveCurrentCategoryType(tx, lookup);
  if (type === null) return null;
  const name =
    tx.category ??
    (tx.categoryId === undefined || tx.categoryId === null
      ? undefined
      : lookup.byId.get(tx.categoryId)?.name);
  return name === undefined ? type : categoryPurpose(name, type);
}

export type GuardCheckInput = {
  readonly currentType: CategoryType | null;
  readonly currentPurpose: CategoryPurpose | null;
  readonly proposedCategory: string;
  readonly proposedCategoryId?: string;
  readonly lookup: CategoryLookup;
  readonly sourceRuleId: string;
};

export type GuardCheckResult =
  | { readonly allowed: true; readonly resolvedId?: string }
  | { readonly allowed: false; readonly blocked: BlockedRuleRecord };

export function checkProposedCategoryGuard(
  input: GuardCheckInput,
): GuardCheckResult {
  const {
    currentType,
    currentPurpose,
    proposedCategory,
    proposedCategoryId,
    lookup,
    sourceRuleId,
  } = input;
  const catOption =
    (proposedCategoryId === undefined
      ? undefined
      : lookup.byId.get(proposedCategoryId)) ??
    lookup.byNameLower.get(proposedCategory.toLowerCase());

  if (catOption === undefined) {
    return {
      allowed: true,
      ...(proposedCategoryId === undefined
        ? {}
        : { resolvedId: proposedCategoryId }),
    };
  }

  const guard = applyTransferGuard(currentType, catOption.type);
  if (!guard.allowed) {
    return {
      allowed: false,
      blocked: {
        ruleId: sourceRuleId,
        targetCategoryId: catOption.id,
        fromType: guard.fromType,
        toType: guard.toType,
      },
    };
  }

  // Loan interest and loan principal are both expenses, but only one is spending.
  const proposedPurpose = categoryPurpose(catOption.name, catOption.type);
  if (currentPurpose !== null && currentPurpose !== proposedPurpose) {
    return {
      allowed: false,
      blocked: {
        ruleId: sourceRuleId,
        targetCategoryId: catOption.id,
        fromType: currentPurpose,
        toType: proposedPurpose,
      },
    };
  }

  return { allowed: true, resolvedId: catOption.id };
}

export function combineNotes(
  txNotes: string | null | undefined,
  vendorNote: string | undefined,
): string | null {
  const parts: string[] = [];
  if (txNotes !== undefined && txNotes !== null && txNotes.length > 0) {
    parts.push(txNotes);
  }
  if (vendorNote !== undefined && vendorNote.length > 0) {
    parts.push(vendorNote);
  }
  return parts.length > 0 ? parts.join(" | ") : null;
}
