/**
 * Unified facade for the pure TypeScript personal-finance domain engine.
 * Individual modules (`money.ts`, `budget.ts`, `cashflow.ts`, `recurring.ts`,
 * `loan.ts`, `rules.ts`) can also be imported directly for tree-shaking.
 */

import * as budget from "./budget.ts";
import * as cashflow from "./cashflow.ts";
import * as loan from "./loan.ts";
import * as money from "./money.ts";
import * as recurring from "./recurring.ts";
import * as rules from "./rules.ts";

export const financeEngine = {
  money,
  budget,
  cashflow,
  recurring,
  loan,
  rules,
} as const;
