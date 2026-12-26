import { z } from "zod";

export const RuntimeWorkerPlatformSchema = z.enum(["darwin", "win32", "linux"]);
export type RuntimeWorkerPlatform = z.infer<typeof RuntimeWorkerPlatformSchema>;

export const RuntimeWorkerConfigSchema = z.object({
  id: z.string().min(1),
  /** The machine ID its reporter sends, when the computer is not named `id`. */
  machineId: z.string().min(1).optional(),
  host: z.string().min(1),
  user: z.string().min(1),
  port: z.number().int().min(1).max(65_535).default(22),
  platform: RuntimeWorkerPlatformSchema,
  repoRoot: z.string().min(1).optional(),
  worktreesRoot: z.string().min(1).optional(),
  identityFile: z.string().min(1).optional(),
  knownHostsFile: z.string().min(1).optional(),
  defaultBaseBranch: z.string().min(1).optional(),
});
export type RuntimeWorkerConfig = z.infer<typeof RuntimeWorkerConfigSchema>;

export const RuntimeSessionInitiatorSchema = z.enum(["human", "machine"]);
export type RuntimeSessionInitiator = z.infer<
  typeof RuntimeSessionInitiatorSchema
>;

export const RuntimeSessionSummarySchema = z.object({
  sessionRef: z.string().min(1),
  initiator: RuntimeSessionInitiatorSchema,
  issueIdentifier: z.string().nullable().default(null),
  state: z.string().min(1),
});
export type RuntimeSessionSummary = z.infer<typeof RuntimeSessionSummarySchema>;

export const WorkerProbeResultSchema = z.object({
  workerId: z.string().min(1),
  reachable: z.boolean(),
  checkedAt: z.string(),
  liveSessions: z.array(RuntimeSessionSummarySchema),
  error: z.string().nullable().default(null),
});
export type WorkerProbeResult = z.infer<typeof WorkerProbeResultSchema>;

export type StartRunInput = {
  readonly worker: RuntimeWorkerConfig;
  readonly assignmentId: string;
  readonly issueIdentifier: string;
  readonly provider: string;
  readonly prompt: string;
  readonly repoRoot?: string | undefined;
  readonly worktreesRoot?: string | undefined;
  readonly title?: string | undefined;
  readonly branch?: string | undefined;
  readonly source?: string | undefined;
  readonly retryId?: string | undefined;
  readonly agentArgs?: readonly string[] | undefined;
  readonly safe?: boolean | undefined;
  readonly labels?: Readonly<Record<string, string>> | undefined;
};

export type StartRunResult = {
  readonly ok: boolean;
  readonly sessionRef: string | null;
  readonly workspaceRef: string | null;
  readonly branch: string | null;
  readonly worktreePath: string | null;
  readonly error: string | null;
};

export type DeliverGuidanceInput = {
  readonly worker: RuntimeWorkerConfig;
  readonly sessionRef: string;
  readonly issueIdentifier: string;
  readonly author: string;
  readonly body: string;
};

export type DeliverGuidanceResult = {
  readonly delivered: boolean;
  readonly error: string | null;
};

export type TakeOverInput = {
  readonly worker: RuntimeWorkerConfig;
  readonly sessionRef: string;
};

export type TakeOverResult = {
  readonly ok: boolean;
  readonly error: string | null;
};

export type StopRunInput = TakeOverInput;
export type StopRunResult = TakeOverResult;

/** The part of `toolkit incident sweep --json` this service reads. */
export const IncidentSweepReportSchema = z.object({
  spawned: z.array(z.object({ incident: z.string(), provider: z.string() })),
  spawnFailed: z.array(z.object({ incident: z.string(), error: z.string() })),
  exhausted: z.array(z.string()),
  oldestUnownedSeconds: z.number().int().nonnegative(),
  spawnDisabled: z.boolean(),
});
export type IncidentSweepReport = z.infer<typeof IncidentSweepReportSchema>;

export type IncidentSweepOutcome =
  | { readonly ok: true; readonly report: IncidentSweepReport }
  | { readonly ok: false; readonly error: string };

export type ExecutionRuntime = {
  readonly kind: string;
  readonly probeWorkers: (
    workers: readonly RuntimeWorkerConfig[],
  ) => Promise<readonly WorkerProbeResult[]>;
  readonly startRun: (input: StartRunInput) => Promise<StartRunResult>;
  readonly deliverGuidance: (
    input: DeliverGuidanceInput,
  ) => Promise<DeliverGuidanceResult>;
  /** Stops the agent's current turn and leaves its session open. */
  readonly stopRun: (input: StopRunInput) => Promise<StopRunResult>;
  readonly takeOver?: (input: TakeOverInput) => Promise<TakeOverResult>;
  /** Runs one incident sweep on a worker. */
  readonly sweepIncidents?: (
    worker: RuntimeWorkerConfig,
  ) => Promise<IncidentSweepOutcome>;
};
