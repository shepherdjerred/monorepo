import type { MediaAutomationContext } from "#automation/context.ts";
import type { MediaNetworkActivities } from "#shared/automation.ts";
import type { PlexExecution } from "#shared/plex-events/contract.ts";
import { createSeedingActivities } from "#automation/seeding.ts";

export function createSeedingNetworkFacet(context: MediaAutomationContext) {
  const invocation = (execution: PlexExecution) => {
    execution.signal.throwIfAborted();
    return createSeedingActivities({
      ...context,
      plexBindingExecution: () => execution,
    });
  };
  return {
    evaluateMediaSeeding: (
      input: Parameters<MediaNetworkActivities["evaluateMediaSeeding"]>[0],
      execution: PlexExecution,
    ) => invocation(execution).evaluateMediaSeeding(input),
    removeMediaTorrent: (
      input: Parameters<MediaNetworkActivities["removeMediaTorrent"]>[0],
      execution: PlexExecution,
    ) => invocation(execution).removeMediaTorrent(input),
  };
}
