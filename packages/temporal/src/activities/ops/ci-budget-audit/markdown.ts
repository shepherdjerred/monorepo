import type { CiBudgetCategory } from "./types.ts";

export const CI_BUDGET_TITLE_PREFIX = "[ci-budget]";

export type AuditWindowContext = {
  readonly isoWeek: string;
  readonly windowStartIso: string;
  readonly windowEndIso: string;
};

export function budgetDedupeKey(category: CiBudgetCategory): string {
  return `ci-budget:${category}`;
}

export function budgetIssueMarker(dedupeKey: string): string {
  return `<!-- ci-budget-audit:budget:${dedupeKey} -->`;
}

export function budgetWeekMarker(dedupeKey: string, isoWeek: string): string {
  return `<!-- ci-budget-audit:budget:${dedupeKey}:week:${isoWeek} -->`;
}

export function hasBudgetIssueMarker(text: string, dedupeKey: string): boolean {
  return text.includes(budgetIssueMarker(dedupeKey));
}

export function hasBudgetWeekMarker(
  texts: readonly string[],
  dedupeKey: string,
  isoWeek: string,
): boolean {
  const marker = budgetWeekMarker(dedupeKey, isoWeek);
  return texts.some((text) => text.includes(marker));
}

function escapeCell(value: string): string {
  return value
    .replaceAll("\\", String.raw`\\`)
    .replaceAll("|", String.raw`\|`)
    .replaceAll("\n", " ");
}

export function markdownTable(
  headers: readonly string[],
  rows: readonly (readonly string[])[],
): string {
  const headerLine = `| ${headers.map((cell) => escapeCell(cell)).join(" | ")} |`;
  const dividerLine = `| ${headers.map(() => "---").join(" | ")} |`;
  const bodyLines = rows.map(
    (row) => `| ${row.map((cell) => escapeCell(cell)).join(" | ")} |`,
  );
  return [headerLine, dividerLine, ...bodyLines].join("\n");
}

export function formatMinutes(seconds: number): string {
  return `${(seconds / 60).toFixed(2)}m (${Math.round(seconds).toString()}s)`;
}

export function formatPercent(ratio: number): string {
  return `+${(ratio * 100).toFixed(1)}%`;
}

export function formatFixed(value: number, digits = 1): string {
  return value.toFixed(digits);
}
