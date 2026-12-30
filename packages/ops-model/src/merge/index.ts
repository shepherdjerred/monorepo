import { z } from "zod";

export const MergeShaSchema = z.string().regex(/^[a-f0-9]{40}$/u);
export const MergePositiveIntSchema = z.int().positive();
export const MergeReasonSchema = z.string().min(1).max(2000);
export const MergeProviderIdSchema = z.string().min(1).max(200);
export const MergeRequestIdSchema = z.uuid();
const sha = MergeShaSchema;
const positive = MergePositiveIntSchema;
const reason = MergeReasonSchema;
const providerId = MergeProviderIdSchema;
const requestId = MergeRequestIdSchema;
export const MergeIncidentIdSchema = z.string().regex(/^INC-[1-9]\d{0,15}$/u);
const incidentId = MergeIncidentIdSchema.optional();

export const MergeIdSchema = z.string().regex(/^MB-[1-9]\d{0,15}$/u);
const trainId = z
  .string()
  .regex(/^MT-[1-9]\d{0,15}$/u)
  .optional();
export const MergeProducerSchema = z.enum([
  "ci-image-pin",
  "data-dragon",
  "scout-queue-windows",
  "link-rot",
  "cooklang-release",
  "scout-lane-priors",
  "scout-champion-meta",
  "scout-tips",
  "glitter-context",
]);
export type MergeProducer = z.infer<typeof MergeProducerSchema>;
export function mergeProducerTokenName(producer: MergeProducer): string {
  return "MERGE_" + producer.toUpperCase().replaceAll("-", "_") + "_TOKEN";
}
export const MergeMemberSchema = z.strictObject({ pr: positive, headSha: sha });
export type MergeMember = z.infer<typeof MergeMemberSchema>;

const members = z
  .array(MergeMemberSchema)
  .min(1)
  .max(15)
  .refine(
    (items) => new Set(items.map((item) => item.pr)).size === items.length,
    "Each pull request must appear once",
  );

export const MergeSubmissionSchema = z
  .strictObject({
    requestId,
    mode: z.enum(["single", "atomic"]),
    incidentId,
    members,
  })
  .refine(
    (input) => (input.mode === "single") === (input.members.length === 1),
    "Submit one PR or a complete ordered stack",
  )
  .refine(
    (input) => input.incidentId === undefined || input.mode === "single",
    "Incident priority requires a single recovery PR",
  );
export type MergeSubmission = z.infer<typeof MergeSubmissionSchema>;
export const MergeMutationSchema = z.strictObject({
  requestId,
  expectedAttempt: positive,
  members: members.optional(),
});
export type MergeMutation = z.infer<typeof MergeMutationSchema>;
export const MergePriorityRequestSchema = z.strictObject({
  requestId,
  expectedAttempt: positive,
  members,
  reason: z
    .string()
    .trim()
    .min(1)
    .max(240)
    .regex(/^[^\p{Cc}\p{Zl}\p{Zp}]+$/u),
});
export type MergePriorityRequest = z.infer<typeof MergePriorityRequestSchema>;
export const MergePriorityReceiptSchema = z.strictObject({
  id: MergeIdSchema,
  attempt: positive,
  requestId,
  requestedAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
});
export type MergePriorityReceipt = z.infer<typeof MergePriorityReceiptSchema>;
export const MergeBotRebaseCheckpointSchema = z.strictObject({
  pr: positive,
  previousHeadSha: sha,
  expectedUpdateFromSha: sha,
  requestedAt: z.iso.datetime(),
});
export type MergeBotRebaseCheckpoint = z.infer<
  typeof MergeBotRebaseCheckpointSchema
>;
export const MergeBotRebaseCheckpointRequestSchema = z.strictObject({
  requestId,
  id: MergeIdSchema,
  pr: positive,
  previousHeadSha: sha,
  expectedUpdateFromSha: sha,
  action: z.enum(["start", "conflict", "expired", "unexpected-head"]),
});
export type MergeBotRebaseCheckpointRequest = z.infer<
  typeof MergeBotRebaseCheckpointRequestSchema
>;
export const MergeBotRetrySchema = z
  .strictObject({
    requestId,
    id: MergeIdSchema,
    pr: positive,
    previousHeadSha: sha,
    headSha: sha,
  })
  .refine(
    (input) => input.headSha !== input.previousHeadSha,
    "Bot auto-rebase retry requires an updated head SHA",
  );
export type MergeBotRetry = z.infer<typeof MergeBotRetrySchema>;

export const MergePreparedSchema = z.strictObject({
  baseSha: sha,
  treeSha: sha,
  stackNumber: positive.nullable(),
});
export type MergePrepared = z.infer<typeof MergePreparedSchema>;

const identity = {
  id: MergeIdSchema,
  attempt: positive,
  revision: positive,
};
const batch = {
  ...identity,
  producer: MergeProducerSchema.optional(),
  mode: z.enum(["single", "atomic", "automatic"]),
  members,
  prepared: MergePreparedSchema.nullable(),
  githubRequestId: providerId.nullable(),
};
const evidence = {
  affectedPr: positive.optional(),
  pipelineUrl: z.url({ protocol: /^https$/u }).optional(),
  ci: z
    .strictObject({ startedAt: z.iso.datetime(), finishedAt: z.iso.datetime() })
    .optional(),
};
export const MergeMainCoverageTargetSchema = z.strictObject({
  id: positive,
  url: z.url({ protocol: /^https$/u }),
  commit: sha,
});
export type MergeMainCoverageTarget = z.infer<
  typeof MergeMainCoverageTargetSchema
>;

export const MergeMainPipelineSchema = z.strictObject({
  status: z.enum([
    "success",
    "failed",
    "ambiguous",
    "missing",
    "superseded",
    "covered-by-later-main",
    "pending",
  ]),
  id: positive.optional(),
  url: z.url({ protocol: /^https$/u }).optional(),
  urls: z.array(z.url({ protocol: /^https$/u })).max(100),
  reason,
  duplicateCount: z.int().nonnegative(),
  coveredBy: MergeMainCoverageTargetSchema.optional(),
});
export type MergeMainPipeline = z.infer<typeof MergeMainPipelineSchema>;

export const MergeMainCoverageRequestSchema = z.strictObject({
  requestId,
  id: MergeIdSchema,
  coveredBy: MergeMainCoverageTargetSchema,
});
export type MergeMainCoverageRequest = z.infer<
  typeof MergeMainCoverageRequestSchema
>;

export const MergeTrainMainCoverageRequestSchema = z.strictObject({
  requestId,
  id: trainId.unwrap(),
  coveredBy: MergeMainCoverageTargetSchema,
});
export type MergeTrainMainCoverageRequest = z.infer<
  typeof MergeTrainMainCoverageRequestSchema
>;

export const MergeStateSchema = z.enum([
  "queued",
  "checking",
  "ready",
  "dispatching",
  "reconciling",
  "needs-action",
  "unknown",
  "landed",
  "merged",
  "cancelled",
]);
export type MergeState = z.infer<typeof MergeStateSchema>;
export const MergeStatusSchema = z.strictObject({
  ...batch,
  ...evidence,
  incidentId,
  trainId,
  trainEligibleBaseSha: sha.optional(),
  botRebasePending: MergeBotRebaseCheckpointSchema.optional(),
  state: MergeStateSchema,
  needsAction: z.boolean(),
  terminal: z.boolean(),
  reason: reason.nullable(),
  commits: z.array(sha),
  mainPipeline: MergeMainPipelineSchema.optional(),
  landedAt: z.iso.datetime().optional(),
  queuePosition: positive.nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type MergeStatus = z.infer<typeof MergeStatusSchema>;
export const MergeListSchema = z.strictObject({
  items: z.array(MergeStatusSchema),
  truncated: z.boolean().optional(),
});
export type MergeList = z.infer<typeof MergeListSchema>;

/** Internal owner read only. The batch is still queued and CI decides its fate. */
export const MERGE_REPAIR_HINT_TTL_SECONDS = 600;
const MergeRepairHintSchema = z.strictObject({
  batchId: MergeIdSchema,
  attempt: positive,
  trainId: trainId.unwrap(),
  parentTrainId: trainId.unwrap(),
  pr: positive,
  headSha: sha,
  pipeline: positive,
  failedAt: z.iso.datetime(),
});
export type MergeRepairHint = z.infer<typeof MergeRepairHintSchema>;
export const MergeOwnerListSchema = MergeListSchema.extend({
  // Older Hub deployments return a plain MergeList.
  repairHints: z.array(MergeRepairHintSchema).optional(),
});
export type MergeOwnerList = z.infer<typeof MergeOwnerListSchema>;

/** Both the sender and the final delivery check exclude bot, incident and stack work. */
export function isRepairCandidate(status: MergeStatus): boolean {
  return (
    status.state === "queued" &&
    status.trainId !== undefined &&
    !status.terminal &&
    !status.needsAction &&
    status.incidentId === undefined &&
    status.producer === undefined &&
    status.botRebasePending === undefined &&
    status.mode === "single" &&
    status.members.length === 1
  );
}

const milliseconds = z.int().nonnegative();
export const MergeTimingSchema = z.strictObject({
  id: MergeIdSchema,
  attempts: z.array(
    z.strictObject({
      attempt: positive,
      state: MergeStateSchema,
      startedAt: z.iso.datetime(),
      endedAt: z.iso.datetime().nullable(),
      queueMs: milliseconds,
      verificationMs: milliseconds,
      ciMs: milliseconds.nullable(),
      landingMs: milliseconds.nullable(),
      mainProofMs: milliseconds.nullable(),
      deployMs: z.null(),
      candidateCount: z.int().nonnegative(),
      reason: reason.nullable(),
      tipSha: sha.nullable(),
    }),
  ),
});
export type MergeTiming = z.infer<typeof MergeTimingSchema>;
export const MergeErrorSchema = z.object({ error: z.string() });

/** Dispatch is single-use. Reconciliation must never issue a write. */
export const MergeWorkSchema = z.strictObject({
  ...batch,
  kind: z.enum(["prepare", "dispatch", "reconcile"]),
  trainMode: z.boolean().optional(),
  trainFirst: z.boolean().optional(),
  landedCommits: z.array(sha).min(1).max(15).optional(),
  landedAt: z.iso.datetime().optional(),
  recovery: z
    .strictObject({
      incidentId: incidentId.unwrap(),
      pr: positive,
      headSha: sha,
      baseSha: sha.nullable(),
    })
    .optional(),
});
export type MergeWork = z.infer<typeof MergeWorkSchema>;
export const MergeClaimSchema = z.strictObject({ requestId });
export type MergeClaim = z.infer<typeof MergeClaimSchema>;
export const MergeClaimResponseSchema = z.strictObject({
  work: MergeWorkSchema.nullable(),
  pendingBotRebases: z.array(MergeStatusSchema).max(10).optional(),
  staleMainProofs: z.array(MergeStatusSchema).max(10).optional(),
});
export type MergeClaimResponse = z.infer<typeof MergeClaimResponseSchema>;

export const MergeOutcomeSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("ready"),
    prepared: MergePreparedSchema,
    ...evidence,
  }),
  z.strictObject({
    kind: z.literal("needs-train"),
    baseSha: sha,
    reason,
    ...evidence,
  }),
  z.strictObject({ kind: z.literal("submitted"), githubRequestId: providerId }),
  z.strictObject({
    kind: z.literal("merged"),
    commits: z.array(sha).min(1).max(15),
    mainPipeline: MergeMainPipelineSchema.optional(),
  }),
  z.strictObject({
    kind: z.literal("landed"),
    reason,
    commits: z.array(sha).min(1).max(15),
    mainPipeline: MergeMainPipelineSchema.optional(),
  }),
  z.strictObject({ kind: z.literal("pending"), reason, ...evidence }),
  z.strictObject({ kind: z.literal("needs-action"), reason, ...evidence }),
  z.strictObject({ kind: z.literal("unauthorized"), reason }),
  z.strictObject({ kind: z.literal("unknown"), reason, ...evidence }),
  z.strictObject({ kind: z.literal("rejected"), reason, ...evidence }),
]);
export type MergeOutcome = z.infer<typeof MergeOutcomeSchema>;
export const MergeResultSchema = z.strictObject({
  requestId,
  ...identity,
  outcome: MergeOutcomeSchema,
});
export type MergeResult = z.infer<typeof MergeResultSchema>;
