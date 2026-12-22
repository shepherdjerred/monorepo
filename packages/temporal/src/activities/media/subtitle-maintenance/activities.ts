import type { SubtitleMaintenanceActivitiesV1 } from "@shepherdjerred/media/subtitle-maintenance";
import type { createMediaNetworkRuntime } from "@shepherdjerred/media/automation/network";
import { mediaNetworkCall } from "#activities/media/watch-execution.ts";

export function createSubtitleMaintenanceWorkerActivitiesV1(
  load: () => Promise<
    Pick<
      Awaited<ReturnType<typeof createMediaNetworkRuntime>>,
      "subtitleMaintenance"
    >
  >,
): SubtitleMaintenanceActivitiesV1 {
  return {
    listSubtitleMaintenanceV1: (input) =>
      mediaNetworkCall(async () => {
        const runtime = await load();
        return runtime.subtitleMaintenance.listSubtitleMaintenanceV1(input);
      }),
    prepareSubtitleMaintenanceV1: (input) =>
      mediaNetworkCall(async () => {
        const runtime = await load();
        return runtime.subtitleMaintenance.prepareSubtitleMaintenanceV1(input);
      }),
  };
}
