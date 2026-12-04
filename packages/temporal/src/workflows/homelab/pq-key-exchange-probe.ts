import { proxyActivities } from "@temporalio/workflow";
import type { PqProbeActivities } from "#activities/infra/pq-probe/activities.ts";
import type { PqProbeReport } from "#shared/pq-probe/types.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";

// One Activity probes every endpoint and publishes the metrics from the worker
// Prometheus scrapes, so a run's series are consistent. An unreachable or
// classical endpoint is a metric the PQ alert reads, not a Workflow failure; a
// probe that cannot run at all fails the Activity and the Schedule's run.
const { probePostQuantumEndpoints } = proxyActivities<PqProbeActivities>({
  taskQueue: TASK_QUEUES.INFRA,
  startToCloseTimeout: "3 minutes",
  retry: {
    maximumAttempts: 2,
    initialInterval: "30 seconds",
  },
});

/**
 * Probe each audited endpoint's negotiated TLS key-exchange group and record it
 * as `pq_probe_*` metrics, so post-quantum key exchange cannot regress
 * silently (AI-1268). Expectations live in `config/pq-probe-endpoints.ts`.
 */
export async function runPqKeyExchangeProbe(): Promise<PqProbeReport> {
  return probePostQuantumEndpoints();
}
