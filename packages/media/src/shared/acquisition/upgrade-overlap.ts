import { z } from "zod";
import { MovieAttemptOperationV4Schema } from "#shared/movie-editions/lifecycle/automation-v4.ts";

const DefaultUpgradeAttempt = z.strictObject({
  kind: z.enum(["ordinary", "series-pack"]),
  operationId: z.uuid(),
  attemptId: z.uuid(),
});
const MovieUpgradeAttempt = MovieAttemptOperationV4Schema.extend({
  kind: z.literal("movie"),
});

/** Workflows carry attempt identities only. Paths and proof stay with the Activities. */
export const MediaUpgradeAttemptV1Schema = z.discriminatedUnion("kind", [
  DefaultUpgradeAttempt,
  MovieUpgradeAttempt,
]);
const CanonicalPhase = { phase: z.literal("canonical").optional() };
export const MediaUpgradeVerificationInputV1Schema = z.discriminatedUnion(
  "kind",
  [
    DefaultUpgradeAttempt.extend(CanonicalPhase),
    MovieUpgradeAttempt.extend(CanonicalPhase),
  ],
);
export const MediaUpgradeBatchV1Schema = z.discriminatedUnion("kind", [
  DefaultUpgradeAttempt.extend({ batchIndex: z.int().min(0).max(24) }),
  MovieUpgradeAttempt.extend({ batchIndex: z.literal(0) }),
]);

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
