import type { LegacyHandoverActivities } from "@shepherdjerred/media/legacy-handover";
import { getMediaNetworkRuntime } from "#activities/media.ts";
import { mediaCall } from "./call.ts";

export const legacyHandoverActivities: LegacyHandoverActivities = {
  handOverLegacyTitles: (input) =>
    mediaCall(async () => {
      const runtime = await getMediaNetworkRuntime();
      return await runtime.legacyHandover.handOverLegacyTitles(input);
    }),
};
