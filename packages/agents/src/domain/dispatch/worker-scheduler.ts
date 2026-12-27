import type { WorkerVitalsRecord } from "#shared/contract.ts";
import {
  WorkerSummarySchema,
  type AgentAssignmentRecord,
  type WorkerSummary,
} from "@shepherdjerred/agent-identity/dispatch-contract";
import type {
  RuntimeWorkerConfig,
  RuntimeWorkerPlatform,
  WorkerProbeResult,
} from "#domain/execution-runtime.ts";
import type { ForumResourceLease } from "#domain/dispatch/ports.ts";
import {
  collectWorkerActiveLocks,
  computeWorkerLoad,
  findVitalsForWorker,
  isWorkerOnline,
} from "#domain/dispatch/worker-load.ts";

const ROUND_ROBIN_LOAD_BAND = 15;

export type SelectWorkerInput = {
  readonly workers: readonly RuntimeWorkerConfig[];
  readonly vitalsByMachine: ReadonlyMap<string, WorkerVitalsRecord>;
  readonly probesByMachine: ReadonlyMap<string, WorkerProbeResult>;
  readonly activeAssignments: readonly AgentAssignmentRecord[];
  readonly forumLeases: readonly ForumResourceLease[];
  readonly requestedWorker?: string | null | undefined;
  readonly requestedLocks?: readonly string[] | undefined;
  readonly requiredPlatform?: RuntimeWorkerPlatform | null | undefined;
  readonly now: Date;
};

export type WorkerCandidateEvaluation = {
  readonly worker: RuntimeWorkerConfig;
  readonly eligible: boolean;
  readonly rejectionReason: string | null;
  readonly effectiveLoad: number;
  readonly projectedCpuPct: number | null;
  readonly lastDispatchedAt: string | null;
  readonly activeLocks: readonly string[];
  readonly summary: WorkerSummary;
};

export type SelectWorkerResult = {
  readonly selected: RuntimeWorkerConfig | null;
  readonly reason: string;
  readonly evaluations: readonly WorkerCandidateEvaluation[];
  readonly summaries: readonly WorkerSummary[];
};

function rejectionReasonForCandidate(
  worker: RuntimeWorkerConfig,
  state: {
    readonly online: boolean;
    readonly saturated: boolean;
    readonly activeLocks: readonly string[];
  },
  input: SelectWorkerInput,
): string | null {
  const requestedWorker = input.requestedWorker ?? null;
  if (requestedWorker !== null && worker.id !== requestedWorker) {
    return "worker_not_requested";
  }
  const requiredPlatform = input.requiredPlatform ?? null;
  if (requiredPlatform !== null && worker.platform !== requiredPlatform) {
    return "platform_mismatch";
  }
  if (!state.online) return "worker_offline";
  if (state.saturated) return "worker_saturated";
  const activeSet = new Set(state.activeLocks);
  for (const lock of input.requestedLocks ?? []) {
    if (activeSet.has(lock)) return `resource_lock_conflict:${lock}`;
  }
  return null;
}

const NO_VITALS = {
  cpuUtilPct: null,
  cpuCores: null,
  memoryUsedPct: null,
  freeMemoryMb: null,
  memoryPressure: null,
  loadAvg1m: null,
  iowaitPct: null,
  diskUsedPct: null,
  diskFreeGb: null,
  inodeUsedPct: null,
  processCount: null,
  onBattery: null,
  vitalsObservedAt: null,
};

function summarizeVitals(vitals: WorkerVitalsRecord | undefined) {
  if (vitals === undefined) return NO_VITALS;
  return {
    cpuUtilPct: vitals.cpuUtilPct,
    cpuCores: vitals.cpuCores,
    memoryUsedPct: vitals.memoryUsedPct,
    freeMemoryMb: vitals.freeMemoryMb,
    memoryPressure: vitals.memoryPressure ?? null,
    loadAvg1m: vitals.loadAvg1m ?? null,
    iowaitPct: vitals.iowaitPct ?? null,
    diskUsedPct: vitals.diskUsedPct ?? null,
    diskFreeGb: vitals.diskFreeGb ?? null,
    inodeUsedPct: vitals.inodeUsedPct ?? null,
    processCount: vitals.processCount ?? null,
    onBattery: vitals.onBattery,
    vitalsObservedAt: vitals.observedAt,
  };
}

function buildWorkerSummaryRecord(params: {
  readonly worker: RuntimeWorkerConfig;
  readonly vitals: WorkerVitalsRecord | undefined;
  readonly online: boolean;
  readonly activeAgents: number;
  readonly activeMachineAgents: number;
  readonly projectedCpuPct: number | null;
  readonly activeLocks: readonly string[];
  readonly saturated: boolean;
  readonly lastDispatchedAt: string | null;
}): WorkerSummary {
  const { worker, vitals } = params;
  return WorkerSummarySchema.parse({
    id: worker.id,
    label: vitals?.hostname ?? worker.id,
    platform: worker.platform,
    online: params.online,
    ...summarizeVitals(vitals),
    activeAgents: params.activeAgents,
    activeMachineAgents: params.activeMachineAgents,
    projectedCpuPct: params.projectedCpuPct,
    activeLocks: [...params.activeLocks],
    saturated: params.saturated,
    lastDispatchedAt: params.lastDispatchedAt,
  });
}

function evaluateWorker(
  worker: RuntimeWorkerConfig,
  input: SelectWorkerInput,
): WorkerCandidateEvaluation {
  const vitals = findVitalsForWorker(worker, input.vitalsByMachine);
  const probe = input.probesByMachine.get(worker.id);
  const online = isWorkerOnline(probe, vitals, input.now);
  const load = computeWorkerLoad({
    workerId: worker.id,
    vitals,
    probe,
    activeAssignments: input.activeAssignments,
    now: input.now,
  });
  const activeLocks = collectWorkerActiveLocks(
    worker,
    vitals,
    input.activeAssignments,
    input.forumLeases,
  );
  const lastDispatchedAt = vitals?.lastDispatchedAt ?? null;
  const rejectionReason = rejectionReasonForCandidate(
    worker,
    { online, saturated: load.saturated, activeLocks },
    input,
  );
  const summary = buildWorkerSummaryRecord({
    worker,
    vitals,
    online,
    activeAgents: load.activeAgents,
    activeMachineAgents: load.activeMachineAgents,
    projectedCpuPct: load.projectedCpuPct,
    activeLocks,
    saturated: load.saturated,
    lastDispatchedAt,
  });

  return {
    worker,
    eligible: rejectionReason === null,
    rejectionReason,
    effectiveLoad: load.effectiveLoad,
    projectedCpuPct: load.projectedCpuPct,
    lastDispatchedAt,
    activeLocks,
    summary,
  };
}

function compareByRoundRobin(
  left: WorkerCandidateEvaluation,
  right: WorkerCandidateEvaluation,
): number {
  if (left.lastDispatchedAt === null && right.lastDispatchedAt !== null) {
    return -1;
  }
  if (left.lastDispatchedAt !== null && right.lastDispatchedAt === null) {
    return 1;
  }
  if (left.lastDispatchedAt !== null && right.lastDispatchedAt !== null) {
    const cmp = left.lastDispatchedAt.localeCompare(right.lastDispatchedAt);
    if (cmp !== 0) return cmp;
  }
  if (left.effectiveLoad !== right.effectiveLoad) {
    return left.effectiveLoad - right.effectiveLoad;
  }
  return left.worker.id.localeCompare(right.worker.id);
}

export function buildWorkerSummaries(
  input: Omit<
    SelectWorkerInput,
    "requestedWorker" | "requestedLocks" | "requiredPlatform"
  >,
): WorkerSummary[] {
  return input.workers.map((worker) => evaluateWorker(worker, input).summary);
}

export function selectWorker(input: SelectWorkerInput): SelectWorkerResult {
  const evaluations = input.workers.map((worker) =>
    evaluateWorker(worker, input),
  );
  const summaries = evaluations.map((entry) => entry.summary);
  const eligible = evaluations.filter((entry) => entry.eligible);

  if (eligible.length === 0) {
    const requested = input.requestedWorker ?? null;
    const matchedRequested =
      requested === null
        ? undefined
        : evaluations.find((entry) => entry.worker.id === requested);
    const reason =
      requested === null
        ? "no_eligible_worker"
        : (matchedRequested?.rejectionReason ??
          `worker_not_found:${requested}`);
    return { selected: null, reason, evaluations, summaries };
  }

  const minLoad = Math.min(...eligible.map((entry) => entry.effectiveLoad));
  const nearMin = eligible.filter(
    (entry) => entry.effectiveLoad <= minLoad + ROUND_ROBIN_LOAD_BAND,
  );
  const winner = nearMin.toSorted(compareByRoundRobin)[0];
  return {
    selected: winner?.worker ?? null,
    reason: winner === undefined ? "no_eligible_worker" : "selected_worker",
    evaluations,
    summaries,
  };
}
