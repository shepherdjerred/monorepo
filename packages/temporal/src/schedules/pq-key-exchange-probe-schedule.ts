import { ScheduleOverlapPolicy } from "@temporalio/client";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import type { ScheduleDefinition } from "./schedule-types.ts";

export const PQ_KEY_EXCHANGE_PROBE_SCHEDULE: ScheduleDefinition = {
  namespace: "prod",
  id: "pq-key-exchange-probe",
  workflowType: "runPqKeyExchangeProbe",
  args: [],
  timing: { kind: "interval", every: "15 minutes", offset: "7 minutes" },
  taskQueue: TASK_QUEUES.WORKFLOWS,
  overlap: ScheduleOverlapPolicy.SKIP,
  // A full run is a few seconds of parallel handshakes; the Activity's own
  // retries and 10 s per-endpoint deadline bound it well inside this.
  workflowExecutionTimeout: "10 minutes",
  memo: "Probes the negotiated TLS key-exchange group of every audited endpoint and publishes pq_probe_* metrics; PqKeyExchangeRegressed alerts when a post-quantum endpoint negotiates a classical group or cannot be probed (AI-1268)",
};
