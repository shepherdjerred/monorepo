import type { MediaAutomationContext } from "#automation/context.ts";
import type { MatchFeedSourceV1 } from "#shared/feeds/contract.ts";
import type { PlexExecution } from "#shared/plex-events/contract.ts";
import { matchSeriesPackFeedSourceV1 } from "./matching.ts";

/** The worker supplies both original capabilities before its first lazy/configuration await. */
export function createSeriesPackFeedFacetV1(context: MediaAutomationContext) {
  return async (input: MatchFeedSourceV1, execution: PlexExecution) => {
    execution.signal.throwIfAborted();
    const access = await context.plexAccess("show");
    execution.signal.throwIfAborted();
    const invocation = context.libraryManagement ?? {
      access,
    };
    return matchSeriesPackFeedSourceV1(
      {
        ...context,
        plexBindingExecution: () => execution,
        libraryManagement: invocation,
      },
      input,
    );
  };
}
