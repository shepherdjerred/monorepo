import type { MediaNetworkActivities } from "@shepherdjerred/media/automation";
import type { PlexExecution } from "@shepherdjerred/media/plex-events";
import { CancelledFailure } from "@temporalio/common";
import { mediaNetworkCall } from "./watch-execution.ts";

type Publications = Pick<
  MediaNetworkActivities,
  "publishMediaToPlex" | "publishRestoredMedia" | "publishRolledBackMedia"
>;
type Runtime = {
  plexBinding: {
    [K in keyof Publications]: (
      input: Parameters<Publications[K]>[0],
      execution: PlexExecution,
    ) => ReturnType<Publications[K]>;
  };
};

/** Lazy runtime loader with per-invocation cancellation checks. */
export function createPlexPublicationActivities(
  load: () => Promise<Runtime>,
): Publications {
  return {
    publishMediaToPlex: (input) =>
      mediaNetworkCall(async (execution) => {
        const runtime = await load();
        if (execution.signal.aborted)
          throw new CancelledFailure("Media Activity cancelled");
        return runtime.plexBinding.publishMediaToPlex(input, execution);
      }),
    publishRestoredMedia: (input) =>
      mediaNetworkCall(async (execution) => {
        const runtime = await load();
        if (execution.signal.aborted)
          throw new CancelledFailure("Media Activity cancelled");
        return runtime.plexBinding.publishRestoredMedia(input, execution);
      }),
    publishRolledBackMedia: (input) =>
      mediaNetworkCall(async (execution) => {
        const runtime = await load();
        if (execution.signal.aborted)
          throw new CancelledFailure("Media Activity cancelled");
        return runtime.plexBinding.publishRolledBackMedia(input, execution);
      }),
  };
}

type VerifyUpgrade = MediaNetworkActivities["verifyMediaUpgradeInPlexV1"];
type UpgradeRuntime = {
  plexBinding: {
    verifyMediaUpgradeInPlexV1: (
      input: Parameters<VerifyUpgrade>[0],
      execution: PlexExecution,
    ) => ReturnType<VerifyUpgrade>;
  };
};

export function createPlexUpgradeVerificationActivity(
  load: () => Promise<UpgradeRuntime>,
): VerifyUpgrade {
  return (input) =>
    mediaNetworkCall(async (execution) => {
      const runtime = await load();
      if (execution.signal.aborted)
        throw new CancelledFailure("Media Activity cancelled");
      return runtime.plexBinding.verifyMediaUpgradeInPlexV1(input, execution);
    });
}
