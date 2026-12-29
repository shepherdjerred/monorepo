import { formatUsd } from "#modules/llm/presentation.ts";
import type { BudgetPeriod } from "#modules/llm/schema.ts";
import { formatRecordedUsd } from "#modules/llm/trace-cost.ts";

/** What key and shared budgets have in common. */
export type BudgetLike = {
  readonly id: string;
  readonly period: BudgetPeriod;
  readonly soft_limit_usd: number | null;
  readonly hard_limit_usd: number;
  readonly spent_usd?: number | undefined;
  readonly reserved_usd?: number | undefined;
  readonly resets_at?: string | undefined;
  readonly enforcement?:
    | {
        readonly warning_only: boolean;
      }
    | undefined;
};

export const PERIOD_LABELS: Readonly<Record<BudgetPeriod, string>> = {
  daily: "Daily",
  weekly: "Weekly",
  monthly: "Monthly",
};
const PERIOD_ORDER: readonly BudgetPeriod[] = ["daily", "weekly", "monthly"];

export function byPeriod(left: BudgetLike, right: BudgetLike): number {
  return PERIOD_ORDER.indexOf(left.period) - PERIOD_ORDER.indexOf(right.period);
}

type BudgetStanding = {
  /** Spent and reserved; null when the gateway does not report it. */
  readonly used: number | null;
  readonly severity: "ok" | "warning" | "error";
  /** Why the severity is what it is, for readers who cannot see colour. */
  readonly word: string | null;
  readonly text: string;
};

/** A reservation counts, because the gateway refuses requests against both. */
export function budgetStanding(budget: BudgetLike): BudgetStanding {
  const { hard_limit_usd: hard, soft_limit_usd: soft } = budget;
  if (budget.enforcement?.warning_only === true) {
    const spent = budget.spent_usd;
    const used =
      spent === undefined ? null : spent + (budget.reserved_usd ?? 0);
    const crossed = used !== null && soft !== null && used >= soft;
    const warning =
      soft === null
        ? "Warnings only"
        : `Warnings only · soft limit ${formatUsd(soft)}`;
    return {
      used: null,
      severity: crossed ? "warning" : "ok",
      word: null,
      text:
        used === null
          ? warning
          : `${formatRecordedUsd(used)} recorded · ${warning}`,
    };
  }
  if (budget.spent_usd === undefined) {
    return {
      used: null,
      severity: "ok",
      word: null,
      text: `unknown / ${formatUsd(hard)}`,
    };
  }
  const used = budget.spent_usd + (budget.reserved_usd ?? 0);
  const text = `${formatRecordedUsd(used)} / ${formatUsd(hard)}`;
  if (used >= hard) {
    return { used, severity: "error", word: "over the cap", text };
  }
  return soft !== null && used >= soft
    ? { used, severity: "warning", word: "over the soft limit", text }
    : { used, severity: "ok", word: null, text };
}
