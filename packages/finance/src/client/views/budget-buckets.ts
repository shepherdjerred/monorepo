import type { BudgetBucket } from "@shepherdjerred/finance/server/types.ts";

export const BUCKETS: readonly {
  readonly key: BudgetBucket;
  readonly title: string;
  readonly sub: string;
}[] = [
  {
    key: "Fixed",
    title: "Fixed Expenses",
    sub: "Same amount every month",
  },
  {
    key: "Non-Monthly",
    title: "Non-Monthly Rollover",
    sub: "Irregular costs, carried between months",
  },
  {
    key: "Flexible",
    title: "Flexible Discretionary",
    sub: "Everyday spending",
  },
];
