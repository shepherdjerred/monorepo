import {
  dispatchPendingDeliveries,
  qualifyDeliveryBuilds,
  reconcileQualifiedReferences,
} from "./dispatch.ts";
import {
  prepareDelivery,
  applyDelivery,
  verifyDelivery,
  finishDelivery,
} from "./execute.ts";
import {
  prepareDeliveryWorker,
  stepDeliveryWorker,
  inspectDeliveryWorkerImages,
} from "./workers/worker-rollout.ts";
import {
  inspectDeliveryWorkerRecovery,
  failDeliveryWorkerRecovery,
} from "./workers/worker-recovery.ts";
import { dispatchDeliveryWorkerRecoveries } from "./workers/worker-recovery-dispatch.ts";
import { retireDrainedWorkerHosts } from "./workers/auto-retirement.ts";
import { applyDeliveryScoutSite } from "./scout-site.ts";
import {
  qualifyDeliveryForumBundles,
  observeDeliveryForumBaseline,
  failDeliveryForumBaseline,
} from "./forum/operations.ts";
import { dispatchDeliveryForumBaselines } from "./forum/dispatch.ts";
import {
  failDeliveryPlatformRecovery,
  dispatchDeliveryPlatformRecoveries,
} from "./platform/recovery.ts";
import { runDeliveryTestStage } from "./test-stage.ts";
import {
  acceptDeliveryModel,
  planDeliveryModel,
  renewDeliveryLease,
  runDeliveryModelStep,
  settleDeliveryModel,
} from "./model/steps.ts";
import {
  observeDeliveryDrift,
  observeDeliveryMonitors,
} from "./model/monitor.ts";
import { removeDeliveryTargets } from "./model/removal.ts";
import {
  claimDeliveryHandoff,
  failDeliveryHandoff,
  handOffDelivery,
} from "./model/handoff.ts";
import { reapSettledDeliveryWorkerJobs } from "./job-reaper.ts";
import { imageRefreshDeliveryActivities } from "./image-refresh/client.ts";
import { imageRefreshJobActivities } from "./image-refresh/job.ts";

export const deliveryActivities = {
  reconcileQualifiedReferences,
  ...imageRefreshDeliveryActivities,
  ...imageRefreshJobActivities,
  reapSettledDeliveryWorkerJobs,
  handOffDelivery,
  claimDeliveryHandoff,
  failDeliveryHandoff,
  observeDeliveryMonitors,
  observeDeliveryDrift,
  removeDeliveryTargets,
  planDeliveryModel,
  renewDeliveryLease,
  runDeliveryModelStep,
  acceptDeliveryModel,
  settleDeliveryModel,
  runDeliveryTestStage,
  failDeliveryPlatformRecovery,
  dispatchDeliveryPlatformRecoveries,
  qualifyDeliveryForumBundles,
  observeDeliveryForumBaseline,
  failDeliveryForumBaseline,
  dispatchDeliveryForumBaselines,
  applyDeliveryScoutSite,
  inspectDeliveryWorkerRecovery,
  failDeliveryWorkerRecovery,
  dispatchDeliveryWorkerRecoveries,
  retireDrainedWorkerHosts,
  inspectDeliveryWorkerImages,
  prepareDeliveryWorker,
  stepDeliveryWorker,
  dispatchPendingDeliveries,
  qualifyDeliveryBuilds,
  prepareDelivery,
  applyDelivery,
  verifyDelivery,
  finishDelivery,
};
export type DeliveryActivities = typeof deliveryActivities;
