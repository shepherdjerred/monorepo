/** The format of `config/system-budgets.json`. */

import { z } from "zod";

export const BUDGETS_FILE = "config/system-budgets.json";

export const BUDGET_NUMBERS = [
  "sourceLines",
  "modules",
  "transitivePairs",
  "edgesPerModule",
  "exports",
  "entryPoints",
  "versionedIds",
  "workspaceDeps",
] as const;
export type BudgetNumber = (typeof BUDGET_NUMBERS)[number];

const count = z.number().int().nonnegative();
export const BudgetNumbersSchema = z.strictObject({
  sourceLines: count,
  modules: count,
  transitivePairs: count,
  edgesPerModule: z.number().nonnegative(),
  exports: count,
  entryPoints: count,
  versionedIds: count,
  workspaceDeps: count,
});
export type BudgetNumbers = Readonly<z.output<typeof BudgetNumbersSchema>>;

const BudgetRowSchema = z.strictObject({
  mode: z.enum(["growing", "frozen"]),
  /** The measured numbers when the row was last written. */
  baseline: BudgetNumbersSchema,
  /** Why the latest raise was needed; null until the first one. */
  reason: z.string().trim().min(20).nullable(),
});
export type BudgetRow = Readonly<z.output<typeof BudgetRowSchema>>;
export type BudgetMode = BudgetRow["mode"];
export type BudgetRows = Readonly<Record<string, BudgetRow>>;

const BudgetFileSchema = z.strictObject({
  version: z.literal(1),
  rows: z.record(z.string(), BudgetRowSchema),
});

export function parseBudgets(text: string): BudgetRows {
  return BudgetFileSchema.parse(JSON.parse(text)).rows;
}

/** The file's text, with rows in code-unit order. */
export function formatBudgets(rows: BudgetRows): string {
  const sorted = Object.fromEntries(
    Object.keys(rows)
      .toSorted()
      .map((workspace) => [workspace, rows[workspace]]),
  );
  return `${JSON.stringify({ version: 1, rows: sorted }, null, 2)}\n`;
}
