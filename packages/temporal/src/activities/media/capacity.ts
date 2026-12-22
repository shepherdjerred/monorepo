import type { CapacityActivities } from "@shepherdjerred/media/capacity";
import { getMediaFileRuntime } from "#activities/media.ts";
import { capacityCall } from "./capacity-execution.ts";

export const capacityFileActivities: Pick<
  CapacityActivities,
  "sampleMediaCapacity"
> = {
  sampleMediaCapacity: () =>
    capacityCall(async (execution) => {
      const runtime = await getMediaFileRuntime();
      return await runtime.capacity.sampleMediaCapacity(execution);
    }),
};
