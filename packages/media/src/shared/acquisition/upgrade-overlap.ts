import { z } from "zod";

const DefaultUpgradeAttempt = z.strictObject({
  kind: z.enum(["ordinary", "series-pack"]),
  operationId: z.uuid(),
  attemptId: z.uuid(),
});

/** Workflows carry attempt identities only. Paths and proof stay with the Activities. */
export const MediaUpgradeAttemptV1Schema = DefaultUpgradeAttempt;
const CanonicalPhase = { phase: z.literal("canonical").optional() };
export const MediaUpgradeVerificationInputV1Schema =
  DefaultUpgradeAttempt.extend(CanonicalPhase);
export const MediaUpgradeBatchV1Schema = DefaultUpgradeAttempt.extend({
  batchIndex: z.int().min(0).max(24),
});

export type MediaUpgradeAttemptV1 = z.infer<typeof MediaUpgradeAttemptV1Schema>;
export type MediaUpgradeVerificationInputV1 = z.infer<
  typeof MediaUpgradeVerificationInputV1Schema
>;
export type MediaUpgradeBatchV1 = z.infer<typeof MediaUpgradeBatchV1Schema>;
export type MediaUpgradeBatchResultV1<
  State extends "exposed" | "aborted" | "retired",
> =
  | { status: State; nextBatchIndex: number | null }
  | { status: "protected" | "obsolete"; reason: string; checkpointed?: true };
export type MediaUpgradeVerificationV1 =
  | { status: "verified" }
  | { status: "waiting" | "protected" | "obsolete"; reason: string };
