import {
  ActivityFailure,
  ApplicationFailure,
  continueAsNew,
  isCancellation,
  patched,
  proxyActivities,
} from "@temporalio/workflow";
import type { MediaNetworkActivities } from "@shepherdjerred/media/automation";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { network } from "./acquisition/activities.ts";

const catalog = proxyActivities<
  Pick<MediaNetworkActivities, "refreshMediaCatalog">
>({
  taskQueue: TASK_QUEUES.MEDIA_NETWORK,
  startToCloseTimeout: "5 minutes",
  scheduleToCloseTimeout: "40 minutes",
  heartbeatTimeout: "2 minutes",
  retry: {
    maximumAttempts: 5,
    initialInterval: "30 seconds",
    maximumInterval: "4 minutes",
  },
});

function failureReason(error: ActivityFailure) {
  const cause = error.cause;
  if (cause instanceof ApplicationFailure) {
    switch (cause.type ?? "") {
      case "CatalogRateLimited":
        return "catalog_rate_limited";
      case "CatalogUnavailable":
        return "catalog_unavailable";
      case "CatalogAuthentication":
        return "catalog_authentication";
      case "CatalogInvalidResponse":
        return "catalog_invalid_response";
      case "CatalogDatabaseUnavailable":
        return "catalog_database_unavailable";
      default:
        return "catalog_activity_failed";
    }
  }
  return "catalog_activity_failed";
}

type CatalogInput = Parameters<
  MediaNetworkActivities["refreshMediaCatalog"]
>[0] & { periodicRefresh?: true };

/** Every page is checkpointed. Only scheduled transient failures can await the next pass. */
async function refreshCatalogPage(input: CatalogInput) {
  try {
    return await catalog.refreshMediaCatalog(input);
  } catch (error) {
    if (isCancellation(error) || !(error instanceof ActivityFailure))
      throw error;
    const reason = failureReason(error);
    await network.finishMediaOperation({
      operationId: input.operationId,
      status: "failed",
      reason,
    });
    if (
      input.periodicRefresh === true &&
      (reason === "catalog_rate_limited" || reason === "catalog_unavailable")
    )
      return null;
    throw error;
  }
}

export function refreshMediaCatalogWorkflow(
  input: CatalogInput,
): Promise<void> {
  return runCatalogPages(
    input,
    patched("media-catalog-refresh-recovery-v1")
      ? refreshCatalogPage
      : network.refreshMediaCatalog,
  );
}

export function expandCatalogRequestsWorkflow(
  input: CatalogInput,
): Promise<void> {
  return runCatalogPages(input, network.expandCatalogRequests);
}

async function runCatalogPages(
  input: CatalogInput,
  advance: typeof refreshCatalogPage,
): Promise<void> {
  let cursor = input.cursor;
  for (let page = 0; page < 20; page++) {
    const result = await advance({ ...input, cursor });
    if (result === null) return;
    cursor = result.nextCursor;
    if (cursor === null) {
      await network.finishMediaOperation({
        operationId: input.operationId,
        status: "completed",
        reason: null,
      });
      return;
    }
  }
  return continueAsNew<typeof refreshMediaCatalogWorkflow>({
    ...input,
    cursor,
  });
}
