import {
  DEFAULT_TIMEOUT_MS,
  DEFAULT_TRPC_PATH,
  executeTrpcCall,
  type AgentsRegistryCallOptions,
  type AgentsRegistryClientOptions,
  type FetchLike,
} from "@shepherdjerred/agent-identity/client";
import { MemoryPressureSchema } from "@shepherdjerred/agent-identity/schema";
import { z } from "zod";
import {
  resolveAgentsClientConfig,
  type ResolveAgentsClientOptions,
} from "#lib/agent/client-config.ts";

export const DISPATCH_PROVIDERS = [
  "claude-code",
  "codex",
  "antigravity",
  "grok",
  "muse",
] as const;

export const DISPATCH_PROVIDER_CHOICES = [
  "auto",
  ...DISPATCH_PROVIDERS,
] as const;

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

export const DispatchProviderSchema = z.enum(DISPATCH_PROVIDERS);
export const DispatchProviderChoiceSchema = z.enum(DISPATCH_PROVIDER_CHOICES);
export const AssignmentStatusSchema = z.enum(ASSIGNMENT_STATUSES);

export type DispatchProvider = z.infer<typeof DispatchProviderSchema>;
export type DispatchProviderChoice = z.infer<
  typeof DispatchProviderChoiceSchema
>;
export type AssignmentStatus = z.infer<typeof AssignmentStatusSchema>;

const pct = () => z.number().min(0).max(100);
const optNullable = <T extends z.ZodType>(schema: T) => schema.nullable();
const textOrNull = () => optNullable(z.string());
const count = () => z.number().int().nonnegative();

export const ProviderQuotaSnapshotSchema = z.object({
  provider: DispatchProviderSchema,
  exhausted: z.boolean(),
  remainingPct: pct(),
  fiveHourUsedPct: optNullable(pct()),
  weeklyUsedPct: optNullable(pct()),
  resetsAt: textOrNull(),
});
export type ProviderQuotaSnapshot = z.infer<typeof ProviderQuotaSnapshotSchema>;

const WorkerHostShape = {
  id: z.string().min(1),
  label: z.string().min(1),
  platform: z.enum(["darwin", "win32", "linux"]),
  online: z.boolean(),
  saturated: z.boolean(),
};

const WorkerMetricsShape = {
  cpuUtilPct: optNullable(pct()),
  cpuCores: optNullable(z.number().int().positive()),
  memoryUsedPct: optNullable(pct()),
  freeMemoryMb: optNullable(count()),
  // Absent from servers that predate these fields.
  memoryPressure: optNullable(MemoryPressureSchema).optional(),
  vitalsObservedAt: textOrNull().optional(),
  onBattery: optNullable(z.boolean()),
  projectedCpuPct: optNullable(z.number().min(0).max(200)),
  activeAgents: count(),
  activeMachineAgents: count(),
  activeLocks: z.array(z.string()),
  lastDispatchedAt: textOrNull(),
};

export const WorkerSummarySchema = z.object({
  ...WorkerHostShape,
  ...WorkerMetricsShape,
});
export type WorkerSummary = z.infer<typeof WorkerSummarySchema>;

const AssignmentIdentityShape = {
  id: z.string().min(1),
  issueIdentifier: z.string().min(1),
  issueTitle: textOrNull(),
  status: AssignmentStatusSchema,
  runtimeKind: z.string().min(1),
};

const AssignmentRoutingShape = {
  requestedProvider: DispatchProviderChoiceSchema,
  provider: optNullable(DispatchProviderSchema),
  requestedWorker: textOrNull(),
  workerMachine: textOrNull(),
  resourceLocks: z.array(z.string()),
};

const AssignmentArtifactShape = {
  sessionRef: textOrNull(),
  workspaceRef: textOrNull(),
  branch: textOrNull(),
  prNumber: optNullable(z.number().int().positive()),
  prUrl: textOrNull(),
  questionSummary: textOrNull(),
  lastError: textOrNull(),
  requestedBy: textOrNull(),
};

const AssignmentAuditShape = {
  createdAt: z.string(),
  updatedAt: z.string(),
  dispatchedAt: textOrNull(),
  completedAt: textOrNull(),
};

export const AgentAssignmentRecordSchema = z.object({
  ...AssignmentIdentityShape,
  ...AssignmentRoutingShape,
  ...AssignmentArtifactShape,
  ...AssignmentAuditShape,
});
export type AgentAssignmentRecord = z.infer<typeof AgentAssignmentRecordSchema>;

const trimmedStr = (max: number) => z.string().trim().max(max);
const nonEmptyStr = (max: number) => z.string().trim().min(1).max(max);

export const EnqueueDispatchInputSchema = z.object({
  issueIdentifier: nonEmptyStr(64),
  provider: DispatchProviderChoiceSchema.default("auto"),
  worker: optNullable(nonEmptyStr(64)).optional(),
  resourceLocks: z.array(nonEmptyStr(64)).max(16).optional(),
  note: z.string().max(4000).optional(),
  requestedBy: trimmedStr(256).optional(),
  issueTitle: trimmedStr(500).optional(),
  issueDescription: z.string().max(100_000).optional(),
  issueEffort: optNullable(z.enum(["xs", "s", "m", "l", "xl"])).optional(),
  issueKind: optNullable(trimmedStr(64)).optional(),
  issueLabels: z.array(nonEmptyStr(128)).max(50).optional(),
});
export type EnqueueDispatchInput = z.input<typeof EnqueueDispatchInputSchema>;

export const EnqueueDispatchResultSchema = z.object({
  created: z.boolean(),
  assignment: AgentAssignmentRecordSchema,
});
export type EnqueueDispatchResult = z.infer<typeof EnqueueDispatchResultSchema>;

const CancelReasonShape = { reason: z.string().max(500).optional() };

export const CancelDispatchInputSchema = z.union([
  z.object({ issueIdentifier: z.string().min(1), ...CancelReasonShape }),
  z.object({ assignmentId: z.string().min(1), ...CancelReasonShape }),
]);
export type CancelDispatchInput = z.infer<typeof CancelDispatchInputSchema>;

export const CancelDispatchResultSchema = z.union([
  AgentAssignmentRecordSchema,
  z.object({
    cancelled: z.boolean().optional(),
    assignment: optNullable(AgentAssignmentRecordSchema),
  }),
]);
export type CancelDispatchResult = z.infer<typeof CancelDispatchResultSchema>;

export const DispatchStatusResponseSchema = z.object({
  enabled: z.boolean(),
  autoIntakeEnabled: z.boolean(),
  workers: z.array(WorkerSummarySchema),
  activeAssignments: z.array(AgentAssignmentRecordSchema),
  recentAssignments: z.array(AgentAssignmentRecordSchema),
  providers: z.array(ProviderQuotaSnapshotSchema),
});
export type DispatchStatusResponse = z.infer<
  typeof DispatchStatusResponseSchema
>;

export const RecommendProviderInputSchema = z.object({
  candidates: z.array(DispatchProviderSchema).min(1),
});
export type RecommendProviderInput = z.infer<
  typeof RecommendProviderInputSchema
>;

export const RecommendProviderResponseSchema = z.object({
  provider: optNullable(DispatchProviderSchema),
  reason: z.string(),
  remainingPct: optNullable(pct()),
});
export type RecommendProviderResponse = z.infer<
  typeof RecommendProviderResponseSchema
>;

function stripTrailingSlashes(raw: string): string {
  return raw.trim().replace(/\/+$/u, "");
}

function resolveTrpcBasePath(raw: string | undefined): string {
  const cleaned = raw?.trim();
  if (cleaned === undefined || cleaned.length === 0) return DEFAULT_TRPC_PATH;
  const prefixed = cleaned.startsWith("/") ? cleaned : `/${cleaned}`;
  return stripTrailingSlashes(prefixed);
}

const VoidInputSchema = z.undefined().optional();

type DispatchTransport = {
  readonly endpointPrefix: string;
  readonly token: string | undefined;
  readonly defaultTimeoutMs: number | null;
  readonly fetchImpl: FetchLike;
};

type DispatchRequest<TInput, TOutput> = {
  readonly method: "GET" | "POST";
  readonly procedure: string;
  readonly input: z.ZodType<TInput>;
  readonly output: z.ZodType<TOutput>;
  readonly rawInput: unknown;
  readonly callOptions?: AgentsRegistryCallOptions | undefined;
};

function runDispatchProcedure<TInput, TOutput>(
  transport: DispatchTransport,
  request: DispatchRequest<TInput, TOutput>,
): Promise<TOutput> {
  const { callOptions } = request;
  return executeTrpcCall({
    baseProcedureUrl: `${transport.endpointPrefix}/${request.procedure}`,
    doFetch: transport.fetchImpl,
    identity: callOptions?.identity,
    inputSchema: request.input,
    method: request.method,
    outputSchema: request.output,
    procedure: request.procedure,
    rawInput: request.rawInput,
    signal: callOptions?.signal,
    timeoutMs:
      callOptions?.timeoutMs === undefined
        ? transport.defaultTimeoutMs
        : callOptions.timeoutMs,
    token: transport.token,
  });
}

/**
 * Typed HTTP tRPC client for `packages/agents` `dispatch.*` procedures.
 */
export class AgentDispatchClient {
  readonly baseUrl: string;
  readonly trpcPath: string;
  private readonly transport: DispatchTransport;

  constructor(options: AgentsRegistryClientOptions) {
    this.baseUrl = stripTrailingSlashes(options.baseUrl);
    this.trpcPath = resolveTrpcBasePath(options.trpcPath);
    const trimmedToken = options.token?.trim();
    this.transport = {
      endpointPrefix: `${this.baseUrl}${this.trpcPath}`,
      token:
        trimmedToken !== undefined && trimmedToken.length > 0
          ? trimmedToken
          : undefined,
      defaultTimeoutMs:
        options.timeoutMs === undefined
          ? DEFAULT_TIMEOUT_MS
          : options.timeoutMs,
      fetchImpl:
        options.fetch ?? ((input, init) => globalThis.fetch(input, init)),
    };
  }

  enqueue(
    input: EnqueueDispatchInput,
    options?: AgentsRegistryCallOptions,
  ): Promise<EnqueueDispatchResult> {
    return runDispatchProcedure(this.transport, {
      method: "POST",
      procedure: "dispatch.enqueue",
      input: EnqueueDispatchInputSchema,
      output: EnqueueDispatchResultSchema,
      rawInput: input,
      callOptions: options,
    });
  }

  status(options?: AgentsRegistryCallOptions): Promise<DispatchStatusResponse> {
    return runDispatchProcedure(this.transport, {
      method: "GET",
      procedure: "dispatch.status",
      input: VoidInputSchema,
      output: DispatchStatusResponseSchema,
      rawInput: undefined,
      callOptions: options,
    });
  }

  recommendProvider(
    input: RecommendProviderInput,
    options?: AgentsRegistryCallOptions,
  ): Promise<RecommendProviderResponse> {
    return runDispatchProcedure(this.transport, {
      method: "GET",
      procedure: "dispatch.recommendProvider",
      input: RecommendProviderInputSchema,
      output: RecommendProviderResponseSchema,
      rawInput: input,
      callOptions: options,
    });
  }

  cancel(
    input: CancelDispatchInput,
    options?: AgentsRegistryCallOptions,
  ): Promise<CancelDispatchResult> {
    return runDispatchProcedure(this.transport, {
      method: "POST",
      procedure: "dispatch.cancel",
      input: CancelDispatchInputSchema,
      output: CancelDispatchResultSchema,
      rawInput: input,
      callOptions: options,
    });
  }
}

export async function createAgentDispatchClient(
  options: ResolveAgentsClientOptions = {},
): Promise<AgentDispatchClient> {
  const { baseUrl, token } = await resolveAgentsClientConfig(options);
  return new AgentDispatchClient({
    baseUrl,
    token,
    timeoutMs: options.timeoutMs,
    fetch: options.fetch,
  });
}
