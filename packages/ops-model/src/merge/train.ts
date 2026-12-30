import { z } from "zod";
import {
  MergeIdSchema,
  MergeIncidentIdSchema,
  MergeMainPipelineSchema,
  MergeMemberSchema,
  MergePositiveIntSchema as positive,
  MergeProviderIdSchema as providerId,
  MergeReasonSchema as reason,
  MergeRequestIdSchema as requestId,
  MergeShaSchema as sha,
} from "./index.ts";

export const MergeTrainIdSchema = z.string().regex(/^MT-[1-9]\d{0,15}$/u);
export type MergeTrainId = z.infer<typeof MergeTrainIdSchema>;

export const MERGE_TRAIN_BRANCH_PREFIX = "merge-train/";
export const MERGE_TRAIN_STAGING_PREFIX = "merge-train-staging/";
export const MERGE_TRAIN_BRANCH_RE =
  /^merge-train\/(?<id>MT-[1-9]\d{0,15})-a(?<attempt>[1-9]\d{0,9})$/u;

export function trainBranchName(id: string, attempt: number): string {
  return `${MERGE_TRAIN_BRANCH_PREFIX}${MergeTrainIdSchema.parse(id)}-a${String(positive.parse(attempt))}`;
}

export function trainStagingBranchName(id: string, attempt: number): string {
  return `${MERGE_TRAIN_STAGING_PREFIX}${MergeTrainIdSchema.parse(id)}-a${String(positive.parse(attempt))}`;
}

export function formatTrainCommitMessage(input: {
  id: string;
  attempt: number;
  baseSha: string;
  members: readonly { pr: number; headSha: string }[];
}): string {
  const shortBase = input.baseSha.slice(0, 10);
  const count = input.members.length;
  const trailers = [
    `Merge-Train: ${MergeTrainIdSchema.parse(input.id)}`,
    `Train-Attempt: ${String(positive.parse(input.attempt))}`,
    `Base-Sha: ${sha.parse(input.baseSha)}`,
    ...input.members.map(
      (member) =>
        `Member-PR: #${String(member.pr)}@${sha.parse(member.headSha)}`,
    ),
  ];
  return `merge-train(${input.id}): verify ${String(count)} PR(s) onto ${shortBase}\n\n${trailers.join("\n")}`;
}

export const MAX_TRAIN_MEMBERS = 30;
const trainCoalesceWindow = z.number().int().min(0).max(600);
const trainBatchBound = z.number().int().min(2).max(MAX_TRAIN_MEMBERS);

export const MergeTrainConfigSchema = z.strictObject({
  enabled: z.boolean(),
  coalesceWindowSeconds: trainCoalesceWindow,
  maxBatchSize: trainBatchBound,
  maxPrsPerTrain: trainBatchBound.default(15),
  speculativeOverlap: z.boolean(),
  trainFirst: z.boolean().default(false),
  flakeRetryEnabled: z.boolean().default(true),
  ejectEnabled: z.boolean().default(true),
  /** Trains that may run CI at once. Only one ever lands at a time. */
  maxParallelTrains: z.int().min(1).max(2).default(1),
});
export type MergeTrainConfig = z.infer<typeof MergeTrainConfigSchema>;

export const DEFAULT_MERGE_TRAIN_CONFIG: MergeTrainConfig = {
  enabled: false,
  coalesceWindowSeconds: 60,
  maxBatchSize: 6,
  maxPrsPerTrain: 15,
  speculativeOverlap: true,
  trainFirst: false,
  flakeRetryEnabled: true,
  ejectEnabled: true,
  maxParallelTrains: 1,
};

export const MergeTrainStateSchema = z.enum([
  "coalescing",
  "assembling",
  "verifying",
  "ready",
  "landing",
  "reconciling",
  "landed",
  "merged",
  "bisected",
  "failed",
  "cancelled",
  "unknown",
]);
export type MergeTrainState = z.infer<typeof MergeTrainStateSchema>;

export const MergeTrainMemberStatusSchema = z.enum([
  "included",
  "evicted_conflict",
  "landed",
  "bisected",
  "aborted",
  "needs_action",
]);
export type MergeTrainMemberStatus = z.infer<
  typeof MergeTrainMemberStatusSchema
>;

/** The CI workflow and step that names which member broke a cheap root gate. */
export const TRAIN_GATES_STEP = "train-gates";
const TRAIN_GATES_VERDICT_PREFIX = "TRAIN_GATES_VERDICT ";

const TrainGatesVerdictSchema = z.strictObject({
  version: z.literal(1),
  trainSha: sha,
  /** Members that make a gate fail although main and the members before them pass it. */
  culprits: z
    .array(
      z.strictObject({
        pr: positive,
        gate: z.string().min(1).max(100),
        error: z.string().max(500),
        fix: z.string().min(1).max(300),
      }),
    )
    .max(MAX_TRAIN_MEMBERS),
});
export type TrainGatesVerdict = z.infer<typeof TrainGatesVerdictSchema>;

export function formatTrainGatesVerdict(verdict: TrainGatesVerdict): string {
  return `${TRAIN_GATES_VERDICT_PREFIX}${JSON.stringify(TrainGatesVerdictSchema.parse(verdict))}`;
}

/** The verdict a `train-gates` log ends with, or null when it has no usable one. */
export function parseTrainGatesVerdict(log: string): TrainGatesVerdict | null {
  const line = log
    .split("\n")
    .findLast((candidate) => candidate.startsWith(TRAIN_GATES_VERDICT_PREFIX));
  if (line === undefined) return null;
  try {
    const parsed = TrainGatesVerdictSchema.safeParse(
      JSON.parse(line.slice(TRAIN_GATES_VERDICT_PREFIX.length)),
    );
    return parsed.success ? parsed.data : null;
  } catch {
    // Redaction can cut the JSON short. The train then splits as before.
    return null;
  }
}

export const MergeTrainMemberSchema = z.strictObject({
  batchId: MergeIdSchema,
  members: z.array(MergeMemberSchema).min(1).max(15),
  status: MergeTrainMemberStatusSchema,
  expectedTreeSha: sha.nullable(),
  reason: reason.optional(),
  githubRequestId: providerId.nullable(),
  landedCommits: z.array(sha),
});
export type MergeTrainMember = z.infer<typeof MergeTrainMemberSchema>;

export const MergeTrainStatusSchema = z.strictObject({
  id: MergeTrainIdSchema,
  attempt: positive,
  revision: positive,
  flakeRetries: z.int().nonnegative().default(0),
  /** Automatic re-assemblies after CI ended before any workflow failed. */
  infraRetries: positive.optional(),
  incidentId: MergeIncidentIdSchema.optional(),
  state: MergeTrainStateSchema,
  baseSha: sha,
  branchName: z.string().min(1).max(200).nullable(),
  trainSha: sha.nullable(),
  parentTrainId: MergeTrainIdSchema.nullable(),
  members: z.array(MergeTrainMemberSchema).min(1).max(MAX_TRAIN_MEMBERS),
  pipelineUrl: z.url({ protocol: /^https$/u }).optional(),
  ci: z
    .strictObject({ startedAt: z.iso.datetime(), finishedAt: z.iso.datetime() })
    .optional(),
  mainPipeline: MergeMainPipelineSchema.optional(),
  reason: reason.nullable(),
  terminal: z.boolean(),
  needsAction: z.boolean(),
  landedAt: z.iso.datetime().optional(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type MergeTrainStatus = z.infer<typeof MergeTrainStatusSchema>;

export const MergeTrainListSchema = z.strictObject({
  items: z.array(MergeTrainStatusSchema),
  truncated: z.boolean().optional(),
});
export type MergeTrainList = z.infer<typeof MergeTrainListSchema>;

export const MergeTrainWorkKindSchema = z.enum([
  "assemble",
  "verify",
  "land",
  "reconcile",
  "cleanup",
]);
export type MergeTrainWorkKind = z.infer<typeof MergeTrainWorkKindSchema>;

export const MergeTrainWorkSchema = z.strictObject({
  id: MergeTrainIdSchema,
  attempt: positive,
  revision: positive,
  flakeRetries: z.int().nonnegative().optional(),
  flakeRetryEnabled: z.boolean().optional(),
  infraRetries: positive.optional(),
  /**
   * Sent only when on: this Hub accepts the `eject` outcome and counts
   * infrastructure retries apart from `attempt`.
   */
  ejectEnabled: z.literal(true).optional(),
  /** Both Hub and the claiming worker accept advisory split hints. */
  splitHintsEnabled: z.literal(true).optional(),
  /** Both peers can exchange diagnostics outside the scheduler snapshot. */
  evidenceEnabled: z.literal(true).optional(),
  /** This initial assembly may return vacancies before publishing a CI ref. */
  refillEnabled: z.literal(true).optional(),
  incidentId: MergeIncidentIdSchema.optional(),
  kind: MergeTrainWorkKindSchema,
  baseSha: sha,
  branchName: z.string().min(1).max(200).nullable(),
  trainSha: sha.nullable(),
  members: z.array(MergeTrainMemberSchema).min(1).max(MAX_TRAIN_MEMBERS),
  landedAt: z.iso.datetime().optional(),
  // Where main ends after a train verified beside this one landed.
  siblingLandedTip: sha.optional(),
  // Batches Hub can prove were never sent to GitHub. Absent means no proof.
  undispatched: z.array(MergeIdSchema).max(MAX_TRAIN_MEMBERS).optional(),
});
export type MergeTrainWork = z.infer<typeof MergeTrainWorkSchema>;

export const MergeTrainClaimResponseSchema = z.strictObject({
  work: MergeTrainWorkSchema.nullable(),
  staleMainProofs: z.array(MergeTrainStatusSchema).max(10).optional(),
});
export type MergeTrainClaimResponse = z.infer<
  typeof MergeTrainClaimResponseSchema
>;

export const MergeTrainEvictionSchema = z.strictObject({
  batchId: MergeIdSchema,
  pr: positive.optional(),
  reason,
  requeue: z.boolean().optional(),
});
export type MergeTrainEviction = z.infer<typeof MergeTrainEvictionSchema>;

export const MergeTrainAssembledMemberSchema = z.strictObject({
  batchId: MergeIdSchema,
  expectedTreeSha: sha,
});

export const MergeTrainMemberLandResultSchema = z.strictObject({
  batchId: MergeIdSchema,
  status: z.enum(["landed", "aborted", "needs_action"]),
  commits: z.array(sha),
  githubRequestId: providerId.nullable().optional(),
  reason: reason.optional(),
});
export type MergeTrainMemberLandResult = z.infer<
  typeof MergeTrainMemberLandResultSchema
>;

const workflowEvidence = z.strictObject({
  name: z.string().min(1).max(200),
  state: z.string().min(1).max(50),
  startedAt: z.iso.datetime().optional(),
  finishedAt: z.iso.datetime().optional(),
});

/** Evidence belongs to the operation that just ran, even if it reset the attempt. */
export const MergeTrainEvidenceSchema = z.strictObject({
  stalePass: z
    .strictObject({
      pipelineUrl: z.url({ protocol: /^https$/u }),
      ci: MergeTrainStatusSchema.shape.ci,
    })
    .optional(),
  landingGate: z
    .strictObject({
      blocker: z.enum(["main", "pipeline", "verification", "publication"]),
      headSha: sha,
      pipelineUrl: MergeTrainStatusSchema.shape.pipelineUrl,
      workflows: z.array(workflowEvidence).max(100),
    })
    .optional(),
  mainWorkflows: z.array(workflowEvidence).max(100).optional(),
  isolateBatchId: MergeIdSchema.optional(),
});
export type MergeTrainEvidence = z.infer<typeof MergeTrainEvidenceSchema>;

export const MergeTrainOutcomeSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("refill"),
    baseSha: sha,
    evicted: z.array(MergeTrainEvictionSchema).min(1).max(MAX_TRAIN_MEMBERS),
  }),
  z.strictObject({
    kind: z.literal("assembled"),
    baseSha: sha,
    branchName: z.string().min(1).max(200),
    trainSha: sha,
    included: z
      .array(MergeTrainAssembledMemberSchema)
      .min(1)
      .max(MAX_TRAIN_MEMBERS),
    evicted: z.array(MergeTrainEvictionSchema).max(MAX_TRAIN_MEMBERS),
  }),
  z.strictObject({
    kind: z.literal("all-evicted"),
    evicted: z.array(MergeTrainEvictionSchema).min(1).max(MAX_TRAIN_MEMBERS),
    reason,
  }),
  z.strictObject({
    kind: z.literal("pending"),
    reason,
    landingGate: MergeTrainEvidenceSchema.shape.landingGate,
    pipelineUrl: z.url({ protocol: /^https$/u }).optional(),
  }),
  z.strictObject({
    kind: z.literal("verified"),
    pipelineUrl: MergeTrainStatusSchema.shape.pipelineUrl,
    ci: MergeTrainStatusSchema.shape.ci,
  }),
  z.strictObject({
    kind: z.literal("ci-failed"),
    /** Verify this entire batch separately. A hint never rejects a PR. */
    isolateBatchId: MergeIdSchema.optional(),
    reason,
    pipelineUrl: MergeTrainStatusSchema.shape.pipelineUrl,
    ci: MergeTrainStatusSchema.shape.ci,
    configError: z.boolean().optional(),
  }),
  z.strictObject({
    kind: z.literal("stale-base"),
    newBaseSha: sha,
    stalePass: MergeTrainEvidenceSchema.shape.stalePass,
    reason,
    flakeRetry: z.boolean().optional(),
    infraRetry: z.boolean().optional(),
    configError: z.boolean().optional(),
  }),
  // Named members leave; the rest re-assemble as one train instead of splitting.
  z.strictObject({
    kind: z.literal("eject"),
    newBaseSha: sha,
    evicted: z.array(MergeTrainEvictionSchema).min(1).max(MAX_TRAIN_MEMBERS),
    reason,
    pipelineUrl: z.url({ protocol: /^https$/u }).optional(),
  }),
  z.strictObject({
    kind: z.literal("landed"),
    reason,
    memberResults: z
      .array(MergeTrainMemberLandResultSchema)
      .min(1)
      .max(MAX_TRAIN_MEMBERS),
    mainPipeline: MergeMainPipelineSchema.optional(),
  }),
  z.strictObject({
    kind: z.literal("merged"),
    mainWorkflows: MergeTrainEvidenceSchema.shape.mainWorkflows,
    memberResults: z
      .array(MergeTrainMemberLandResultSchema)
      .min(1)
      .max(MAX_TRAIN_MEMBERS),
    mainPipeline: MergeMainPipelineSchema,
  }),
  z.strictObject({
    kind: z.literal("unknown"),
    reason,
    memberResults: z
      .array(MergeTrainMemberLandResultSchema)
      .max(MAX_TRAIN_MEMBERS)
      .optional(),
  }),
  z.strictObject({
    kind: z.literal("cleaned"),
  }),
]);
export type MergeTrainOutcome = z.infer<typeof MergeTrainOutcomeSchema>;

export const MergeTrainResultSchema = z.strictObject({
  requestId,
  id: MergeTrainIdSchema,
  attempt: positive,
  revision: positive,
  outcome: MergeTrainOutcomeSchema,
});
export type MergeTrainResult = z.infer<typeof MergeTrainResultSchema>;

/** One landing step, reported before GitHub is asked to merge a batch (null)
 * and again once GitHub has returned the request ID. */
export const MergeTrainDispatchSchema = z.strictObject({
  kind: z.literal("dispatch"),
  batchId: MergeIdSchema,
  githubRequestId: z.uuid().nullable(),
});
export type MergeTrainDispatch = z.infer<typeof MergeTrainDispatchSchema>;

export const MergeTrainProgressSchema = z.strictObject({
  id: MergeTrainIdSchema,
  attempt: positive,
  revision: positive,
  dispatch: MergeTrainDispatchSchema,
});
export type MergeTrainProgress = z.infer<typeof MergeTrainProgressSchema>;

export const MergeTrainProgressReplySchema = z.object({
  recorded: z.boolean(),
});
