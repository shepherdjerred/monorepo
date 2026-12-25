import { z } from "zod/v4";

export const SCOUT_TIP_MODEL = "claude-sonnet-5-5";

export const DataDragonTipVersion = z
  .string()
  .regex(/^\d{1,4}\.\d{1,4}\.\d{1,4}$/u)
  .brand<"ScoutTipDataDragonVersion">();

export type DataDragonTipVersion = z.infer<typeof DataDragonTipVersion>;

export const ScoutTipPolicySchema = z.strictObject({
  model: z.literal(SCOUT_TIP_MODEL),
  maxCostUsd: z.number().nonnegative(),
  afterDataDragonVersion: DataDragonTipVersion,
});

export type ScoutTipPolicy = z.input<typeof ScoutTipPolicySchema>;

export const ScoutTipPatchSchema = ScoutTipPolicySchema.extend({
  dataDragonVersion: DataDragonTipVersion,
  maxCostUsd: z.number().positive(),
});

export type ScoutTipPatch = z.infer<typeof ScoutTipPatchSchema>;

export const ScoutTipSummarySchema = z.strictObject({
  current: z.number().int().nonnegative(),
  generated: z.number().int().nonnegative(),
  dropped: z.number().int().nonnegative(),
  notStarted: z.number().int().nonnegative(),
  stoppedByBudget: z.boolean(),
  spentUsd: z.number().nonnegative(),
  modelCalls: z.number().int().nonnegative(),
});

export type ScoutTipRefreshResult =
  | {
      outcome: "skipped";
      reason:
        | "disabled"
        | "version-current"
        | "notes-pending"
        | "already-attempted";
    }
  | {
      outcome: "skipped";
      reason: "version-changed";
      dataDragonVersion: DataDragonTipVersion;
    }
  | ({
      outcome: "skipped" | "success";
      reason: "no-diff" | "pr-created" | "pr-already-open";
      dataDragonVersion: DataDragonTipVersion;
      changedFiles: number;
      prUrl?: string;
      autoMergeConfigured?: boolean;
    } & { summary: z.infer<typeof ScoutTipSummarySchema> });

export function newerDataDragonVersion(
  latest: DataDragonTipVersion,
  baseline: DataDragonTipVersion,
): boolean {
  const baselineParts = baseline.split(".").map(Number);
  for (const [index, part] of latest.split(".").entries()) {
    const previous = baselineParts[index] ?? 0;
    if (Number(part) !== previous) return Number(part) > previous;
  }
  return false;
}
