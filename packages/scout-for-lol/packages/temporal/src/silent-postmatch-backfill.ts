import { z } from "zod";
import { defineVersionedCodec } from "@scout-for-lol/domain/codec/versioned.ts";
import { RiotMatchIdSchema } from "@scout-for-lol/domain/identity/brands.ts";
import { ScoutStageSchema, ScoutWorkflowStatusSchema } from "./contracts.ts";
import { SCOUT_CONTRACT_VERSION } from "./pipeline-contracts.ts";

/**
 * The silent post-match backfill records the operator's decision to leave an
 * eligible missed report unsent. It writes a suppression receipt for matches
 * whose V2 core finished without minting the expected notification. Raw
 * evidence stays archived, and the activity produces no images or messages.
 * Existing image receipts continue to satisfy the historical repair check.
 */

/**
 * Why a match was left alone. Each is a fact the backend read, not a failure:
 * a rerun over the same list reads the same facts and declines the same way.
 */
export const ScoutSilentBackfillSkipReasonSchema = z.enum([
  "already-rendered",
  "not-v2-owned",
  "archive-only",
  "observed-silent",
  "core-incomplete",
  "postmatch-intent-standing",
  "no-deliverable-channel",
]);
export type ScoutSilentBackfillSkipReason = z.infer<
  typeof ScoutSilentBackfillSkipReasonSchema
>;

/**
 * One match's backfill result. The legacy `rendered` wire value now reports
 * a newly written suppression receipt. `reused` means a concurrent request
 * already wrote the same receipt.
 */
export const ScoutSilentPostmatchBackfillResultSchema = z.discriminatedUnion(
  "outcome",
  [
    z.strictObject({ outcome: z.literal("rendered") }),
    z.strictObject({ outcome: z.literal("reused") }),
    z.strictObject({
      outcome: z.literal("skipped"),
      reason: ScoutSilentBackfillSkipReasonSchema,
    }),
  ],
);
export type ScoutSilentPostmatchBackfillResult = z.infer<
  typeof ScoutSilentPostmatchBackfillResultSchema
>;

/**
 * The most matches one execution takes. The gap is under two hundred; the
 * bound keeps an execution's history and its result payload small rather than
 * sizing a batch to a list nobody has yet.
 */
export const SCOUT_SILENT_BACKFILL_MAX_MATCHES = 500;

/**
 * Keep the manual repair's background Activity concurrency bounded.
 */
export const SCOUT_SILENT_BACKFILL_CONCURRENCY = 2;

export const ScoutSilentPostmatchBackfillInputSchema = z
  .strictObject({
    stage: ScoutStageSchema,
    riotMatchIds: z
      .array(RiotMatchIdSchema)
      .min(1)
      .max(SCOUT_SILENT_BACKFILL_MAX_MATCHES)
      .readonly(),
  })
  .refine(
    (input) => new Set(input.riotMatchIds).size === input.riotMatchIds.length,
    { error: "riotMatchIds must not repeat a match", path: ["riotMatchIds"] },
  );
export const ScoutSilentBackfillMatchOutcomeSchema = z.discriminatedUnion(
  "outcome",
  [
    z.strictObject({
      riotMatchId: RiotMatchIdSchema,
      outcome: z.enum(["rendered", "reused"]),
    }),
    z.strictObject({
      riotMatchId: RiotMatchIdSchema,
      outcome: z.literal("skipped"),
      reason: ScoutSilentBackfillSkipReasonSchema,
    }),
    z.strictObject({
      riotMatchId: RiotMatchIdSchema,
      outcome: z.literal("failed"),
      message: z.string(),
    }),
  ],
);
export type ScoutSilentBackfillMatchOutcome = z.infer<
  typeof ScoutSilentBackfillMatchOutcomeSchema
>;

export const ScoutSilentPostmatchBackfillSummarySchema = z.strictObject({
  status: ScoutWorkflowStatusSchema,
  requested: z.int().nonnegative(),
  rendered: z.int().nonnegative(),
  reused: z.int().nonnegative(),
  skipped: z.int().nonnegative(),
  failed: z.int().nonnegative(),
  /** Every requested match, in request order. */
  outcomes: z.array(ScoutSilentBackfillMatchOutcomeSchema).readonly(),
});
export const scoutSilentPostmatchBackfillInputCodec = defineVersionedCodec({
  kind: "scout-silent-postmatch-backfill-v2-input",
  version: SCOUT_CONTRACT_VERSION,
  schema: ScoutSilentPostmatchBackfillInputSchema,
});
export const scoutSilentPostmatchBackfillResultCodec = defineVersionedCodec({
  kind: "scout-silent-postmatch-backfill-v2-result",
  version: SCOUT_CONTRACT_VERSION,
  schema: ScoutSilentPostmatchBackfillSummarySchema,
});

export type ScoutSilentPostmatchBackfillInputEnvelope = ReturnType<
  typeof scoutSilentPostmatchBackfillInputCodec.serialize
>;
export type ScoutSilentPostmatchBackfillResultEnvelope = ReturnType<
  typeof scoutSilentPostmatchBackfillResultCodec.serialize
>;
