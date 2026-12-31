/**
 * Deterministic CategorizationRule evaluator, hints.txt parser, and non-negotiable
 * cross-group Transfer Guard.
 * Pure TypeScript — zero DB, DOM, or React dependencies.
 */

import type { CategoryType } from "./budget-types.ts";
import type { CategoryPurpose } from "./flows.ts";
import {
  type CategorizationRuleDef,
  type HintsParseError,
  matchesRule,
  type ParsedHintRule,
  parseSingleHintLine,
  type RuleEvaluationTransaction,
} from "./hints-parser.ts";

export type TransferGuardResult =
  | { readonly allowed: true }
  | {
      readonly allowed: false;
      readonly reason: "transfer_guard_cross_group_flip";
      readonly fromType: CategoryType;
      readonly toType: CategoryType;
    };

export type BlockedRuleRecord = {
  readonly ruleId: string;
  readonly targetCategoryId: string;
  readonly fromType: CategoryPurpose;
  readonly toType: CategoryPurpose;
};

export type RuleEvaluationResult = {
  readonly categoryId: string | null;
  readonly merchantName: string;
  readonly tags: readonly string[];
  readonly needsReview: boolean | null;
  readonly matchedRuleIds: readonly string[];
  readonly blockedByTransferGuard: readonly BlockedRuleRecord[];
};

export type HintsParseResult = {
  readonly rules: readonly ParsedHintRule[];
  readonly errors: readonly HintsParseError[];
};

/**
 * Non-negotiable cross-group Transfer Guard.
 */
export function applyTransferGuard(
  currentCategoryType: CategoryType | null | undefined,
  proposedCategoryType: CategoryType,
  options?: { readonly allowManualOverride?: boolean },
): TransferGuardResult {
  if (options?.allowManualOverride === true) return { allowed: true };
  if (currentCategoryType === null || currentCategoryType === undefined) {
    return { allowed: true };
  }
  if (currentCategoryType === proposedCategoryType) return { allowed: true };
  return {
    allowed: false,
    reason: "transfer_guard_cross_group_flip",
    fromType: currentCategoryType,
    toType: proposedCategoryType,
  };
}

type EvalState = {
  categoryId: string | null;
  currentCategoryType: CategoryType | null;
  merchantName: string;
  needsReview: boolean | null;
  readonly tagSet: Set<string>;
  readonly matchedRuleIds: string[];
  readonly blockedByTransferGuard: BlockedRuleRecord[];
};

function applyRuleCategory(
  state: EvalState,
  rule: CategorizationRuleDef,
  categoryTypeById: ReadonlyMap<string, CategoryType>,
): void {
  if (rule.targetCategoryId === undefined || rule.targetCategoryId === null) {
    return;
  }
  const proposedType = categoryTypeById.get(rule.targetCategoryId);
  if (proposedType === undefined) return;
  const guard = applyTransferGuard(state.currentCategoryType, proposedType);
  if (guard.allowed) {
    state.categoryId = rule.targetCategoryId;
    state.currentCategoryType = proposedType;
  } else {
    state.blockedByTransferGuard.push({
      ruleId: rule.id,
      targetCategoryId: rule.targetCategoryId,
      fromType: guard.fromType,
      toType: guard.toType,
    });
  }
}

function applyMatchedRule(
  state: EvalState,
  rule: CategorizationRuleDef,
  categoryTypeById: ReadonlyMap<string, CategoryType>,
): void {
  state.matchedRuleIds.push(rule.id);
  applyRuleCategory(state, rule, categoryTypeById);

  if (
    rule.targetMerchantName !== undefined &&
    rule.targetMerchantName !== null
  ) {
    state.merchantName = rule.targetMerchantName;
  }
  for (const tag of rule.addTags ?? []) {
    const trimmed = tag.trim();
    if (trimmed.length > 0) state.tagSet.add(trimmed);
  }
  if (rule.setNeedsReview !== undefined && rule.setNeedsReview !== null) {
    state.needsReview = rule.setNeedsReview;
  }
}

export function evaluateRules(
  tx: RuleEvaluationTransaction,
  rules: readonly CategorizationRuleDef[],
  categoryTypeById: ReadonlyMap<string, CategoryType>,
): RuleEvaluationResult {
  const orderedRules = rules
    .filter((rule) => rule.isEnabled)
    .toSorted((a, b) =>
      a.priority === b.priority
        ? a.id.localeCompare(b.id)
        : a.priority - b.priority,
    );

  const state: EvalState = {
    categoryId: tx.currentCategoryId ?? null,
    currentCategoryType: tx.currentCategoryType ?? null,
    merchantName: tx.merchantName,
    needsReview: null,
    tagSet: new Set<string>(tx.existingTags),
    matchedRuleIds: [],
    blockedByTransferGuard: [],
  };

  for (const rule of orderedRules) {
    if (matchesRule(tx, rule)) {
      applyMatchedRule(state, rule, categoryTypeById);
    }
  }

  return {
    categoryId: state.categoryId,
    merchantName: state.merchantName,
    tags: [...state.tagSet],
    needsReview: state.needsReview,
    matchedRuleIds: state.matchedRuleIds,
    blockedByTransferGuard: state.blockedByTransferGuard,
  };
}

export function parseHintsTxt(content: string): HintsParseResult {
  const lines = content.split(/\r?\n/);
  const rules: ParsedHintRule[] = [];
  const errors: HintsParseError[] = [];

  for (let i = 0; i < lines.length; i += 1) {
    const parsed = parseSingleHintLine(lines[i] ?? "", i + 1);
    if (parsed.kind === "rule") {
      rules.push(parsed.rule);
    } else if (parsed.kind === "error") {
      errors.push(parsed.error);
    }
  }

  return { rules, errors };
}
