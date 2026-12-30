import { log, proxyActivities } from "@temporalio/workflow";
import type {
  AntispamActivities,
  AntispamInternalResponse,
  AntispamShadowBackfillInput,
} from "#activities/infra/antispam.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { FIRST_PARTY_OUTAGE_RETRY } from "#workflows/infra/first-party-retry.ts";

const {
  runAntispamReconcile,
  runAntispamMaintenance,
  runAntispamShadowBackfill,
} = proxyActivities<AntispamActivities>({
  taskQueue: TASK_QUEUES.INFRA,
  startToCloseTimeout: "5 minutes",
  heartbeatTimeout: "3 minutes",
  retry: FIRST_PARTY_OUTAGE_RETRY,
});

export async function runAntispamReconcileWorkflow(): Promise<AntispamInternalResponse> {
  const result = await runAntispamReconcile();
  log.info("Antispam reconcile completed", result);
  return result;
}

export async function runAntispamDailyMaintenanceWorkflow(): Promise<AntispamInternalResponse> {
  const result = await runAntispamMaintenance();
  log.info("Antispam daily maintenance completed", result);
  return result;
}

export async function antispamShadowBackfillWorkflow(
  input: AntispamShadowBackfillInput = {},
): Promise<AntispamInternalResponse> {
  const result = await runAntispamShadowBackfill(input);
  log.info("Antispam shadow backfill completed", result);
  return result;
}
