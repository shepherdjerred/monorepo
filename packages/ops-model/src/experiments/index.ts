import { z } from "zod";
import { APP_HOSTS } from "@shepherdjerred/ops-model/tool-links.ts";

/** Maximum number of due experiments carried in an Ops review summary payload. */
export const OPS_EXPERIMENTS_DUE_LIMIT = 20;

export const OpsDueExperimentSchema = z.strictObject({
  id: z.uuid().toLowerCase(),
  identifier: z
    .string()
    .regex(/^EXP-[1-9]\d*$/u)
    .optional(),
  title: z.string().trim().min(1).max(200),
  owner: z.string().trim().min(1).max(200),
  reviewDate: z.iso.date(),
  evidenceCount: z.int().nonnegative(),
  lastEvidenceAt: z.iso.datetime({ offset: true }).nullable(),
  overdueDays: z.int().nonnegative(),
});
export type OpsDueExperiment = z.infer<typeof OpsDueExperimentSchema>;

/**
 * Wire contract for `GET /internal/v1/review-summary` on the Experiments
 * internal listener. Optional enrichment fields keep rolling deploys backward
 * compatible with older pods emitting only `{ dueCount }`.
 */
export const OpsExperimentsReviewSummarySchema = z.strictObject({
  dueCount: z.int().nonnegative(),
  runningCount: z.int().nonnegative().optional(),
  missingEvidenceCount: z.int().nonnegative().optional(),
  dueMissingEvidenceCount: z.int().nonnegative().optional(),
  dueExperiments: z
    .array(OpsDueExperimentSchema)
    .max(OPS_EXPERIMENTS_DUE_LIMIT)
    .default([]),
  dueTruncated: z.boolean().default(false),
});
export type OpsExperimentsReviewSummary = z.infer<
  typeof OpsExperimentsReviewSummarySchema
>;

export function experimentDisplayRef(
  item: Pick<OpsDueExperiment, "id" | "identifier">,
): string {
  return item.identifier ?? item.id;
}

export function experimentHubUrl(ref: string): string {
  return new URL(
    `/experiments/${encodeURIComponent(ref)}`,
    APP_HOSTS.hub,
  ).toString();
}
