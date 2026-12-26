import type { WorkerVitalsRecord } from "#shared/contract.ts";
import type {
  AgentAssignmentRecord,
  AssignmentStatus,
} from "@shepherdjerred/agent-identity/dispatch-contract";
import type {
  RuntimeWorkerConfig,
  WorkerProbeResult,
} from "#domain/execution-runtime.ts";
import type { ForumResourceLease } from "#domain/dispatch/ports.ts";

const STALE_VITALS_MS = 5 * 60 * 1000;
const WARMUP_WINDOW_MS = 4 * 60 * 1000;
const WARMUP_CPU_PENALTY = 15;
const MACHINE_AGENT_CPU_HEADROOM = 5;
const CPU_SATURATION_PCT = 85;
const MEMORY_SATURATION_PCT = 90;
const BATTERY_LOAD_PENALTY = 15;

const LOCK_HOLDING_STATUSES = new Set<AssignmentStatus>([
  "dispatching",
  "running",
  "needs_human",
]);

export function findVitalsForWorker(
  worker: RuntimeWorkerConfig,
  vitalsByMachine: ReadonlyMap<string, WorkerVitalsRecord>,
): WorkerVitalsRecord | undefined {
  const direct = vitalsByMachine.get(worker.machineId ?? worker.id);
  if (direct !== undefined) return direct;
  for (const vitals of vitalsByMachine.values()) {
    if (vitals.hostname === worker.id || vitals.hostname === worker.host) {
      return vitals;
    }
  }
  return undefined;
}

export function isWorkerOnline(
  probe: WorkerProbeResult | undefined,
  vitals: WorkerVitalsRecord | undefined,
  now: Date,
): boolean {
  if (probe !== undefined) return probe.reachable;
  if (vitals === undefined) return false;
  const observedMs = Date.parse(vitals.observedAt);
  if (Number.isNaN(observedMs)) return false;
  return now.getTime() - observedMs <= STALE_VITALS_MS;
}

function isWithinWarmupWindow(iso: string | null, now: Date): boolean {
  if (iso === null) return false;
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return false;
  const elapsed = now.getTime() - parsed;
  return elapsed >= 0 && elapsed <= WARMUP_WINDOW_MS;
}

function countWarmupDispatches(
  workerId: string,
  activeAssignments: readonly AgentAssignmentRecord[],
  now: Date,
): number {
  let count = 0;
  for (const assignment of activeAssignments) {
    if (assignment.workerMachine !== workerId) continue;
    if (
      assignment.status === "dispatching" ||
      isWithinWarmupWindow(assignment.dispatchedAt, now)
    ) {
      count += 1;
    }
  }
  return count;
}

function countWorkerAgents(
  workerId: string,
  probe: WorkerProbeResult | undefined,
  activeAssignments: readonly AgentAssignmentRecord[],
): { readonly activeAgents: number; readonly activeMachineAgents: number } {
  if (probe !== undefined) {
    const activeMachineAgents = probe.liveSessions.filter(
      (session) => session.initiator === "machine",
    ).length;
    return {
      activeAgents: probe.liveSessions.length,
      activeMachineAgents,
    };
  }
  const runningCount = activeAssignments.filter(
    (assignment) =>
      assignment.workerMachine === workerId &&
      LOCK_HOLDING_STATUSES.has(assignment.status),
  ).length;
  return {
    activeAgents: runningCount,
    activeMachineAgents: runningCount,
  };
}

function leaseMatchesWorker(
  leaseMachineId: string,
  worker: RuntimeWorkerConfig,
  vitals: WorkerVitalsRecord | undefined,
): boolean {
  const target = leaseMachineId.toLowerCase();
  if (
    target === worker.id.toLowerCase() ||
    target === worker.host.toLowerCase()
  ) {
    return true;
  }
  if (vitals === undefined) return false;
  return (
    target === vitals.machineId.toLowerCase() ||
    vitals.hostname?.toLowerCase() === target
  );
}

export function collectWorkerActiveLocks(
  worker: RuntimeWorkerConfig,
  vitals: WorkerVitalsRecord | undefined,
  activeAssignments: readonly AgentAssignmentRecord[],
  forumLeases: readonly ForumResourceLease[],
): string[] {
  const locks = new Set<string>();
  for (const assignment of activeAssignments) {
    if (
      assignment.workerMachine === worker.id &&
      LOCK_HOLDING_STATUSES.has(assignment.status)
    ) {
      for (const lock of assignment.resourceLocks) locks.add(lock);
    }
  }
  for (const lease of forumLeases) {
    if (leaseMatchesWorker(lease.machineId, worker, vitals)) {
      locks.add(lease.lock);
    }
  }
  return [...locks].toSorted();
}

export function computeWorkerLoad(params: {
  readonly workerId: string;
  readonly vitals: WorkerVitalsRecord | undefined;
  readonly probe: WorkerProbeResult | undefined;
  readonly activeAssignments: readonly AgentAssignmentRecord[];
  readonly now: Date;
}) {
  const { vitals, probe } = params;
  const { activeAgents, activeMachineAgents } = countWorkerAgents(
    params.workerId,
    probe,
    params.activeAssignments,
  );
  const warmupCount = countWarmupDispatches(
    params.workerId,
    params.activeAssignments,
    params.now,
  );
  const projectedCpuPct =
    vitals === undefined && probe === undefined
      ? null
      : Math.min(
          200,
          (vitals?.cpuUtilPct ?? 0) +
            warmupCount * WARMUP_CPU_PENALTY +
            activeMachineAgents * MACHINE_AGENT_CPU_HEADROOM,
        );
  const effectiveLoad =
    (projectedCpuPct ?? 0) +
    (vitals?.memoryUsedPct ?? 0) * 0.25 +
    (vitals?.onBattery === true ? BATTERY_LOAD_PENALTY : 0);
  const saturated =
    vitals !== undefined &&
    (vitals.cpuUtilPct >= CPU_SATURATION_PCT ||
      vitals.memoryUsedPct >= MEMORY_SATURATION_PCT);
  return {
    activeAgents,
    activeMachineAgents,
    projectedCpuPct,
    effectiveLoad,
    saturated,
  };
}
