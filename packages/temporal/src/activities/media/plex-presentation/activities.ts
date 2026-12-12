import type { PlexPresentationActivities } from "@shepherdjerred/media/plex-presentation";
import type { createMediaNetworkRuntime } from "@shepherdjerred/media/automation/network";
import { Context } from "@temporalio/activity";
import { mediaCall } from "#activities/media/call.ts";

export function createPresentationWorkerActivities(
  load: () => Promise<
    Pick<
      Awaited<ReturnType<typeof createMediaNetworkRuntime>>,
      "plexPresentation"
    >
  >,
): PlexPresentationActivities {
  return {
    syncMediaPlexPresentation: () =>
      mediaCall(async () => {
        const runtime = await load();
        const context = Context.current();
        if (context.info.workflowExecution === undefined)
          throw new Error(
            "Presentation synchronization requires a workflow execution",
          );
        return runtime.plexPresentation.syncMediaPlexPresentation(
          context.cancellationSignal,
          () => {
            context.heartbeat();
          },
          context.info.workflowExecution,
        );
      }),
    compareMediaPlexPresentation: () =>
      mediaCall(async () => {
        const runtime = await load();
        const context = Context.current();
        return runtime.plexPresentation.compareMediaPlexPresentation(
          context.cancellationSignal,
          () => {
            context.heartbeat();
          },
        );
      }),
  };
}
