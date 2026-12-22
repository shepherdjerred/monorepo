import type { MediaAutomationContext } from "#automation/context.ts";
import type { PlexExecution } from "#shared/plex-events/contract.ts";
import { createRetentionActivities } from "#automation/retention.ts";
import { createSweepActivities } from "#automation/sweeps.ts";
import { createPlexEventActivities } from "./activities.ts";

/** A fresh immutable view for one Activity; the cached runtime owns no invocation state. */
export function watchInvocation(
  context: MediaAutomationContext,
  execution: PlexExecution,
  hintsEnabled: () => Promise<boolean>,
) {
  const invocation = {
    ...context,
    plexBindingExecution: () => execution,
    watchExecution: () => execution,
  };
  return {
    ...createRetentionActivities(invocation),
    ...createSweepActivities(invocation),
    ...createPlexEventActivities(invocation, hintsEnabled),
  };
}
