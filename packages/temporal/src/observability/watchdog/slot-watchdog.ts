import type { ActivityInterceptorsFactory } from "@temporalio/worker";
import { Gauge, type Registry } from "prom-client";
import type { WorkerRole } from "#shared/infra/worker-role.ts";
import { register } from "#observability/metrics.ts";

/**
 * Fast activity worker roles whose slots are expected to stay responsive.
 * When every concurrent slot is occupied with zero start/completion/heartbeat
 * progress for at least `FAST_ROLE_UNHEALTHY_AFTER_MS`, `/healthz` flips to
 * HTTP 503 so Kubernetes restarts the wedged pod.
 *
 * Long-running agent, media, infra, repo, and platform roles are intentionally
 * omitted here (observe-only in Prometheus) so legitimate long activities are
 * never killed by the liveness probe.
 */
export const FAST_ACTIVITY_ROLES: ReadonlySet<WorkerRole> = new Set<WorkerRole>(
  ["delivery", "merge", "billing", "home", "streambot", "discord-archive"],
);

export const FAST_ROLE_UNHEALTHY_AFTER_MS = 10 * 60 * 1000;

export function unhealthyAfterMsForRole(role: WorkerRole): number | null {
  return FAST_ACTIVITY_ROLES.has(role) ? FAST_ROLE_UNHEALTHY_AFTER_MS : null;
}

export type StarvedWorkerPayload = {
  readonly status: "starved";
  readonly workerRole: WorkerRole;
  readonly taskQueue: string;
  readonly inFlight: number;
  readonly maxConcurrent: number;
  readonly stalledForMs: number;
};

export type SlotTrackerSnapshot = {
  readonly workerRole: WorkerRole;
  readonly taskQueue: string;
  readonly inFlight: number;
  readonly maxConcurrent: number;
  readonly lastProgressAt: number;
  readonly unhealthyAfterMs: number | null;
  readonly stalledForMs: number;
  readonly starved: boolean;
};

export type RegisterWorkerOptions = {
  readonly workerRole: WorkerRole;
  readonly taskQueue: string;
  readonly maxConcurrent: number;
  readonly unhealthyAfterMs?: number | null;
};

export type SlotWatchdog = {
  readonly metric: Gauge<"worker_role" | "task_queue">;
  readonly registerWorker: (
    options: RegisterWorkerOptions,
  ) => ActivityInterceptorsFactory;
  readonly findStarvedWorker: () => StarvedWorkerPayload | undefined;
  readonly healthzResponse: () => Response;
  readonly snapshots: () => readonly SlotTrackerSnapshot[];
};

type SlotTrackerState = {
  readonly workerRole: WorkerRole;
  readonly taskQueue: string;
  readonly maxConcurrent: number;
  readonly unhealthyAfterMs: number | null;
  inFlight: number;
  lastProgressAt: number;
};

function computeStalledForMs(state: SlotTrackerState, nowMs: number): number {
  if (state.maxConcurrent <= 0 || state.inFlight < state.maxConcurrent) {
    return 0;
  }
  return Math.max(0, nowMs - state.lastProgressAt);
}

function wrapContextHeartbeat(
  context: Parameters<ActivityInterceptorsFactory>[0],
  onHeartbeat: () => void,
): void {
  const originalHeartbeat = context.heartbeat;
  Object.defineProperty(context, "heartbeat", {
    value: (details?: unknown): void => {
      onHeartbeat();
      originalHeartbeat.call(context, details);
    },
    configurable: true,
    enumerable: true,
    writable: true,
  });
}

export function createSlotWatchdog(options?: {
  readonly now?: () => number;
  readonly registry?: Registry;
}): SlotWatchdog {
  const now = options?.now ?? Date.now;
  const registry = options?.registry ?? register;
  const trackers: SlotTrackerState[] = [];

  function syncGauge(gauge: Gauge<"worker_role" | "task_queue">): void {
    const nowMs = now();
    const maxBySeries = new Map<
      string,
      { workerRole: WorkerRole; taskQueue: string; stalledMs: number }
    >();
    for (const state of trackers) {
      const key = `${state.workerRole}\0${state.taskQueue}`;
      const stalledMs = computeStalledForMs(state, nowMs);
      const existing = maxBySeries.get(key);
      if (existing === undefined || stalledMs > existing.stalledMs) {
        maxBySeries.set(key, {
          workerRole: state.workerRole,
          taskQueue: state.taskQueue,
          stalledMs,
        });
      }
    }
    for (const series of maxBySeries.values()) {
      gauge.set(
        { worker_role: series.workerRole, task_queue: series.taskQueue },
        series.stalledMs / 1000,
      );
    }
  }

  const metric = new Gauge({
    name: "temporal_worker_slot_starvation_seconds",
    help: "Seconds an activity worker's concurrent slots have been saturated without activity start, completion, or heartbeat progress",
    labelNames: ["worker_role", "task_queue"] as const,
    registers: [registry],
    collect() {
      syncGauge(this);
    },
  });

  function registerWorker(
    workerOptions: RegisterWorkerOptions,
  ): ActivityInterceptorsFactory {
    const state: SlotTrackerState = {
      workerRole: workerOptions.workerRole,
      taskQueue: workerOptions.taskQueue,
      maxConcurrent: workerOptions.maxConcurrent,
      unhealthyAfterMs:
        workerOptions.unhealthyAfterMs === undefined
          ? unhealthyAfterMsForRole(workerOptions.workerRole)
          : workerOptions.unhealthyAfterMs,
      inFlight: 0,
      lastProgressAt: now(),
    };
    trackers.push(state);
    return (context) => {
      wrapContextHeartbeat(context, () => {
        state.lastProgressAt = now();
      });
      return {
        inbound: {
          async execute(input, next) {
            state.inFlight += 1;
            state.lastProgressAt = now();
            try {
              return await next(input);
            } finally {
              state.inFlight = Math.max(0, state.inFlight - 1);
              state.lastProgressAt = now();
            }
          },
        },
      };
    };
  }

  function findStarvedWorker(): StarvedWorkerPayload | undefined {
    const nowMs = now();
    let worst: StarvedWorkerPayload | undefined;
    for (const state of trackers) {
      if (state.unhealthyAfterMs === null) continue;
      const stalledForMs = computeStalledForMs(state, nowMs);
      if (stalledForMs < state.unhealthyAfterMs) continue;
      if (worst === undefined || stalledForMs > worst.stalledForMs) {
        worst = {
          status: "starved",
          workerRole: state.workerRole,
          taskQueue: state.taskQueue,
          inFlight: state.inFlight,
          maxConcurrent: state.maxConcurrent,
          stalledForMs,
        };
      }
    }
    return worst;
  }

  function healthzResponse(): Response {
    syncGauge(metric);
    const starved = findStarvedWorker();
    if (starved !== undefined) {
      return Response.json(starved, { status: 503 });
    }
    return new Response("ok\n", { status: 200 });
  }

  function snapshots(): readonly SlotTrackerSnapshot[] {
    const nowMs = now();
    return trackers.map((state) => {
      const stalledForMs = computeStalledForMs(state, nowMs);
      return {
        workerRole: state.workerRole,
        taskQueue: state.taskQueue,
        inFlight: state.inFlight,
        maxConcurrent: state.maxConcurrent,
        lastProgressAt: state.lastProgressAt,
        unhealthyAfterMs: state.unhealthyAfterMs,
        stalledForMs,
        starved:
          state.unhealthyAfterMs !== null &&
          stalledForMs >= state.unhealthyAfterMs,
      };
    });
  }

  return {
    metric,
    registerWorker,
    findStarvedWorker,
    healthzResponse,
    snapshots,
  };
}

export const slotWatchdog = createSlotWatchdog({ registry: register });
export const temporalWorkerSlotStarvationSeconds = slotWatchdog.metric;
