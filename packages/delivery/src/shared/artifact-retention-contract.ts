import { z } from "zod";

/** The self-hosted store whose objects Delivery decides retention for (A6). */
export const RETENTION_BUCKET = "delivery-artifacts";
export const RETENTION_URI_PREFIX = `s3://${RETENTION_BUCKET}/`;

/**
 * An object younger than this is never deletable. It outlasts everything that
 * can still turn an uploaded or registered archive into a selection without
 * leaving a Delivery record first: the CI handoff that carries an upload's
 * digest to its registering step expires after seven days.
 */
export const RETENTION_MINIMUM_AGE_DAYS = 14;

/** The `delivery-rollback-window-days` flag's default, and its minimum. */
export const ROLLBACK_WINDOW_DEFAULT_DAYS = 14;

export const RetentionObjectSchema = z
  .object({
    key: z.string().min(1).max(1024),
    size: z.number().int().nonnegative(),
    lastModified: z.iso.datetime(),
  })
  .strict();
export type RetentionObject = z.infer<typeof RetentionObjectSchema>;

/**
 * `inventory` claims a complete bucket listing, so a referenced archive it
 * does not show blocks the whole decision. `recheck` re-reads the references
 * of a few objects immediately before they are deleted.
 */
export const EvaluateArtifactRetentionSchema = z.discriminatedUnion("scope", [
  z
    .object({
      scope: z.literal("inventory"),
      listingStartedAt: z.iso.datetime(),
      objects: z.array(RetentionObjectSchema).min(1).max(60_000),
    })
    .strict(),
  z
    .object({
      scope: z.literal("recheck"),
      objects: z.array(RetentionObjectSchema).min(1).max(1000),
    })
    .strict(),
]);
export type EvaluateArtifactRetention = z.infer<
  typeof EvaluateArtifactRetentionSchema
>;

/** Why an object stays, strongest first; an object counts under its first. */
export const RETENTION_REASONS = [
  "environment",
  "held-deployment",
  "accepted",
  "live-set",
  "platform",
  "worker",
  "forum-baseline",
  "open-build",
  "recent",
] as const;
export const RetentionReasonSchema = z.enum(RETENTION_REASONS);
export type RetentionReason = z.infer<typeof RetentionReasonSchema>;

export const RetentionVerdictSchema = z.enum([
  ...RETENTION_REASONS,
  "too-young",
  "candidate-unreferenced",
  "candidate-unregistered",
]);
export type RetentionVerdict = z.infer<typeof RetentionVerdictSchema>;

export const RetentionTotalSchema = z
  .object({
    /** `sites/<site>`, or the producer's top-level prefix. */
    prefix: z.string().min(1),
    verdict: RetentionVerdictSchema,
    objects: z.number().int().nonnegative(),
    bytes: z.number().int().nonnegative(),
  })
  .strict();
export type RetentionTotal = z.infer<typeof RetentionTotalSchema>;

export const ArtifactRetentionDecisionSchema = z
  .object({
    evaluatedAt: z.iso.datetime(),
    minimumAgeDays: z.number().int().positive(),
    /** Null when Flags did not answer; nothing is deletable without it. */
    rollbackWindowDays: z.number().int().positive().nullable(),
    /** Any entry means the evidence is not trustworthy: nothing is deletable. */
    blocked: z.array(z.string()),
    /** Deletable objects, oldest first; empty whenever `blocked` is not. */
    candidates: z.array(RetentionObjectSchema),
    totals: z.array(RetentionTotalSchema),
  })
  .strict();
export type ArtifactRetentionDecision = z.infer<
  typeof ArtifactRetentionDecisionSchema
>;
