import { z } from "zod";
import { MemoryPressureSchema } from "./schema.ts";

export const DISPATCH_PROVIDERS = [
  "claude-code",
  "codex",
  "antigravity",
  "grok",
  "muse",
] as const;

export const DispatchProviderSchema = z.enum(DISPATCH_PROVIDERS);
export type DispatchProvider = z.infer<typeof DispatchProviderSchema>;

export const DISPATCH_PROVIDER_CHOICES = [
  "auto",
  ...DISPATCH_PROVIDERS,
] as const;

export const DispatchProviderChoiceSchema = z.enum(DISPATCH_PROVIDER_CHOICES);
export type DispatchProviderChoice = z.infer<
  typeof DispatchProviderChoiceSchema
>;

export const ASSIGNMENT_STATUSES = [
  "queued",
  "dispatching",
  "running",
  "needs_human",
  "pr_ready",
  "completed",
  "failed",
  "cancelled",
] as const;

export const AssignmentStatusSchema = z.enum(ASSIGNMENT_STATUSES);
export type AssignmentStatus = z.infer<typeof AssignmentStatusSchema>;

export const ACTIVE_ASSIGNMENT_STATUSES: readonly AssignmentStatus[] = [
  "queued",
  "dispatching",
  "running",
  "needs_human",
  "pr_ready",
];

const ACTIVE_ASSIGNMENT_STATUS_SET = new Set<AssignmentStatus>(
  ACTIVE_ASSIGNMENT_STATUSES,
);

export function isActiveAssignmentStatus(status: AssignmentStatus): boolean {
  return ACTIVE_ASSIGNMENT_STATUS_SET.has(status);
}

export const TASK_TIERS = [
  "complex_design",
  "standard",
  "straightforward",
] as const;

export const TaskTierSchema = z.enum(TASK_TIERS);
export type TaskTier = z.infer<typeof TaskTierSchema>;

export const RESOURCE_LOCKS = [
  "test-postgres",
  "docker",
  "mc-harness",
] as const;

export const ResourceLockSchema = z.enum(RESOURCE_LOCKS);
export type ResourceLock = z.infer<typeof ResourceLockSchema>;

export const ProviderQuotaSnapshotSchema = z.object({
  provider: DispatchProviderSchema,
  remainingPct: z.number().min(0).max(100),
  fiveHourUsedPct: z.number().min(0).max(100).nullable(),
  weeklyUsedPct: z.number().min(0).max(100).nullable(),
  resetsAt: z.string().nullable(),
  exhausted: z.boolean(),
});
export type ProviderQuotaSnapshot = z.infer<typeof ProviderQuotaSnapshotSchema>;

export const WorkerSummarySchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  platform: z.enum(["darwin", "win32", "linux"]),
  online: z.boolean(),
  cpuUtilPct: z.number().min(0).max(100).nullable(),
  cpuCores: z.number().int().positive().nullable(),
  memoryUsedPct: z.number().min(0).max(100).nullable(),
  freeMemoryMb: z.number().int().nonnegative().nullable(),
  memoryPressure: MemoryPressureSchema.nullable().optional(),
  /** When the worker sampled these vitals, so a reader can spot stale ones. */
  vitalsObservedAt: z.iso.datetime().nullable().optional(),
  onBattery: z.boolean().nullable(),
  activeAgents: z.number().int().nonnegative(),
  activeMachineAgents: z.number().int().nonnegative(),
  projectedCpuPct: z.number().min(0).max(200).nullable(),
  activeLocks: z.array(z.string()),
  saturated: z.boolean(),
  lastDispatchedAt: z.string().nullable(),
});
export type WorkerSummary = z.infer<typeof WorkerSummarySchema>;

export const AgentAssignmentRecordSchema = z.object({
  id: z.string().min(1),
  issueIdentifier: z.string().min(1),
  issueTitle: z.string().nullable(),
  status: AssignmentStatusSchema,
  requestedProvider: DispatchProviderChoiceSchema,
  provider: DispatchProviderSchema.nullable(),
  requestedWorker: z.string().nullable(),
  workerMachine: z.string().nullable(),
  runtimeKind: z.string().min(1),
  sessionRef: z.string().nullable(),
  workspaceRef: z.string().nullable(),
  branch: z.string().nullable(),
  prNumber: z.number().int().positive().nullable(),
  prUrl: z.string().nullable(),
  resourceLocks: z.array(z.string()),
  questionSummary: z.string().nullable(),
  lastError: z.string().nullable(),
  requestedBy: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  dispatchedAt: z.string().nullable(),
  completedAt: z.string().nullable(),
});
export type AgentAssignmentRecord = z.infer<typeof AgentAssignmentRecordSchema>;
export const AgentAssignmentSchema = AgentAssignmentRecordSchema;
export type AgentAssignment = AgentAssignmentRecord;

export const EnqueueDispatchInputSchema = z.object({
  issueIdentifier: z.string().trim().min(1).max(64),
  issueTitle: z.string().trim().max(500).optional(),
  issueDescription: z.string().max(100_000).optional(),
  issueEffort: z.enum(["xs", "s", "m", "l", "xl"]).nullable().optional(),
  issueKind: z.string().trim().max(64).nullable().optional(),
  issueLabels: z.array(z.string().trim().min(1).max(128)).max(50).optional(),
  provider: DispatchProviderChoiceSchema.default("auto"),
  worker: z.string().trim().min(1).max(64).nullable().optional(),
  resourceLocks: z.array(z.string().trim().min(1).max(64)).max(16).optional(),
  note: z.string().max(4000).optional(),
  requestedBy: z.string().trim().max(256).optional(),
  /** Complete an existing `pr_ready` run and queue a fresh one in its place. */
  restartPrReady: z.boolean().optional(),
});
export type EnqueueDispatchInput = z.infer<typeof EnqueueDispatchInputSchema>;

export const EnqueueDispatchResultSchema = z.object({
  assignment: AgentAssignmentRecordSchema,
  created: z.boolean(),
});
export type EnqueueDispatchResult = z.infer<typeof EnqueueDispatchResultSchema>;

export const CancelDispatchInputSchema = z
  .object({
    assignmentId: z.string().min(1).optional(),
    issueIdentifier: z.string().min(1).optional(),
    reason: z.string().max(500).optional(),
  })
  .refine(
    (value) =>
      value.assignmentId !== undefined || value.issueIdentifier !== undefined,
    { message: "assignmentId or issueIdentifier is required" },
  );
export type CancelDispatchInput = z.infer<typeof CancelDispatchInputSchema>;

export const CancelDispatchResultSchema = z.object({
  assignment: AgentAssignmentRecordSchema,
});
export type CancelDispatchResult = z.infer<typeof CancelDispatchResultSchema>;

export const DeliverGuidanceRequestSchema = z.object({
  issueIdentifier: z.string().trim().min(1).max(64),
  author: z.string().trim().min(1).max(256),
  body: z.string().trim().min(1).max(32_000),
  commentId: z.string().trim().min(1).max(128).optional(),
});
export type DeliverGuidanceRequest = z.infer<
  typeof DeliverGuidanceRequestSchema
>;

export const DeliverGuidanceResponseSchema = z.object({
  delivered: z.boolean(),
  assignmentId: z.string().nullable(),
  status: AssignmentStatusSchema.nullable(),
  error: z.string().nullable(),
});
export type DeliverGuidanceResponse = z.infer<
  typeof DeliverGuidanceResponseSchema
>;

export const TakeOverDispatchInputSchema = z
  .object({
    assignmentId: z.string().min(1).optional(),
    issueIdentifier: z.string().min(1).optional(),
  })
  .refine(
    (value) =>
      value.assignmentId !== undefined || value.issueIdentifier !== undefined,
    { message: "assignmentId or issueIdentifier is required" },
  );
export type TakeOverDispatchInput = z.infer<typeof TakeOverDispatchInputSchema>;

export const TakeOverDispatchResponseSchema = z.object({
  ok: z.boolean(),
  assignment: AgentAssignmentRecordSchema.nullable(),
  error: z.string().nullable(),
});
export type TakeOverDispatchResponse = z.infer<
  typeof TakeOverDispatchResponseSchema
>;

export const DispatchStatusResponseSchema = z.object({
  enabled: z.boolean(),
  autoIntakeEnabled: z.boolean(),
  providers: z.array(ProviderQuotaSnapshotSchema),
  workers: z.array(WorkerSummarySchema),
  activeAssignments: z.array(AgentAssignmentRecordSchema),
  recentAssignments: z.array(AgentAssignmentRecordSchema),
});
export type DispatchStatusResponse = z.infer<
  typeof DispatchStatusResponseSchema
>;
export const DispatchStatusSchema = DispatchStatusResponseSchema;
export type DispatchStatus = DispatchStatusResponse;

export const RecommendProviderInputSchema = z.object({
  /** Providers the caller can launch. */
  candidates: z.array(DispatchProviderSchema).min(1),
});
export type RecommendProviderInput = z.infer<
  typeof RecommendProviderInputSchema
>;

export const RecommendProviderResponseSchema = z.object({
  /** Null when usage could not be read or no measured candidate has quota left. */
  provider: DispatchProviderSchema.nullable(),
  reason: z.enum([
    "highest_ranked_provider",
    "all_providers_exhausted",
    "usage_unavailable",
  ]),
  remainingPct: z.number().min(0).max(100).nullable(),
});
export type RecommendProviderResponse = z.infer<
  typeof RecommendProviderResponseSchema
>;

export const DispatchTickInputSchema = z
  .object({
    maxDispatches: z.number().int().min(1).max(20).optional(),
  })
  .default({});
export type DispatchTickInput = z.infer<typeof DispatchTickInputSchema>;

export const DispatchedItemSchema = z.object({
  assignmentId: z.string(),
  issueIdentifier: z.string(),
  provider: DispatchProviderSchema,
  worker: z.string(),
});

export const DispatchTickResultSchema = z.object({
  skipped: z.boolean(),
  reason: z.string().nullable(),
  dispatched: z.array(DispatchedItemSchema),
  reconciled: z.number().int().nonnegative(),
  errors: z.array(z.string()),
});
export type DispatchTickResult = z.infer<typeof DispatchTickResultSchema>;

export const ForIssueDispatchInputSchema = z.object({
  issueIdentifier: z.string().min(1),
});

export const ForIssueDispatchResponseSchema = z.object({
  assignment: AgentAssignmentRecordSchema.nullable(),
  history: z.array(AgentAssignmentRecordSchema),
});
export type ForIssueDispatchResponse = z.infer<
  typeof ForIssueDispatchResponseSchema
>;

export const ForIssuesDispatchInputSchema = z.object({
  issueIdentifiers: z.array(z.string().min(1)).max(500),
});

export const ForIssuesDispatchResponseSchema = z.object({
  byIssue: z.record(z.string(), AgentAssignmentRecordSchema),
});
export type ForIssuesDispatchResponse = z.infer<
  typeof ForIssuesDispatchResponseSchema
>;
