import {
  BUDGET_HARD_CAP_USD,
  BUDGET_PAUSE_ALL_USD,
  BUDGET_PAUSE_CUSTOM_USD,
  BUDGET_WARN_USD,
  normalizePredicateText,
  type SpendStatusDto,
} from "@shepherdjerred/orange/shared/categories.ts";

export function computePredicateHash(promptText: string): string {
  const normalized = normalizePredicateText(promptText);
  return new Bun.CryptoHasher("sha256").update(normalized).digest("hex");
}

export function currentUtcMonthKey(now: Date = new Date()): string {
  const year = String(now.getUTCFullYear());
  const month = String(now.getUTCMonth() + 1).padStart(2, "0");
  return `${year}-${month}`;
}

export function evaluateBudgetState(
  monthKey: string,
  estimatedUsd: number,
): SpendStatusDto {
  const safeUsd = Number.isFinite(estimatedUsd) ? Math.max(0, estimatedUsd) : 0;
  return {
    monthKey,
    estimatedUsd: safeUsd,
    hardCapUsd: BUDGET_HARD_CAP_USD,
    customPaused: safeUsd >= BUDGET_PAUSE_CUSTOM_USD,
    allPaused: safeUsd >= BUDGET_PAUSE_ALL_USD,
    warningActive: safeUsd >= BUDGET_WARN_USD,
  };
}
