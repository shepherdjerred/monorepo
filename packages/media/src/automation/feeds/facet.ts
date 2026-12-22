import type { MediaAutomationContext } from "#automation/context.ts";
import type { MediaNetworkActivities } from "#shared/automation.ts";
import type { PlexExecution } from "#shared/plex-events/contract.ts";
import { matchProviderFeedSourceV1 } from "./matching.ts";

/** One process-local SDK capability and allowance reach every selected feed target. */
export function createProviderFeedNetworkFacetV1(
  context: MediaAutomationContext,
) {
  return {
    matchProviderFeedSource: (
      input: Parameters<MediaNetworkActivities["matchProviderFeedSource"]>[0],
      execution: PlexExecution,
    ) => {
      execution.signal.throwIfAborted();
      return matchProviderFeedSourceV1(
        {
          ...context,
          plexBindingExecution: () => execution,
        },
        input,
      );
    },
  };
}
