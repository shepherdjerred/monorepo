import { proxyActivities } from "@temporalio/workflow";
import type { SiteHealthActivities } from "#activities/infra/site-health/activities.ts";
import type { SiteHealthReport } from "#shared/site-health/types.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";

// One Activity probes every configured live site and publishes all
// `site_health_*` gauges from the infra worker in a single synchronous update.
// Failed individual HTTP checks are recorded as `site_health_check_ok == 0`
// metrics that Prometheus alerts on, rather than failing the Workflow.
const { probeSiteHealth } = proxyActivities<SiteHealthActivities>({
  taskQueue: TASK_QUEUES.INFRA,
  startToCloseTimeout: "3 minutes",
  retry: {
    maximumAttempts: 2,
    initialInterval: "30 seconds",
  },
});

/**
 * Probe every public and hidden site plus active apex `www.` redirects and
 * publish `site_health_*` Prometheus gauges. Expectations live in
 * `config/site-health-targets.ts`.
 */
export async function runSiteHealthAudit(): Promise<SiteHealthReport> {
  return probeSiteHealth();
}
