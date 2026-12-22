import type { MediaNetworkActivities } from "#shared/automation.ts";
import type {
  ObservePlexHintInput,
  PlexExecution,
} from "#shared/plex-events/contract.ts";
import type { MediaAutomationContext } from "#automation/context.ts";
import { observeMediaUpgradeCleanup } from "#automation/reconciliation/upgrade-cleanup-observe.ts";
import { createPublicationActivities } from "#automation/publication.ts";
import { createNotificationActivities } from "#automation/notifications.ts";
import { watchInvocation } from "#automation/plex-events/runtime.ts";
import { verifyMediaUpgradeInPlexV1 } from "#automation/publication/upgrade-overlap/network.ts";
import type { MediaUpgradeVerificationInputV1 } from "#shared/acquisition/upgrade-overlap.ts";

export function createPlexRuntimeFacets(
  context: MediaAutomationContext,
  hintsEnabled: () => Promise<boolean>,
) {
  return {
    plexWatch: {
      evaluateMediaRetention: (
        input: Parameters<MediaNetworkActivities["evaluateMediaRetention"]>[0],
        execution: PlexExecution,
      ) =>
        watchInvocation(
          context,
          execution,
          hintsEnabled,
        ).evaluateMediaRetention(input),
      sweepMediaWork: (
        input: Parameters<MediaNetworkActivities["sweepMediaWork"]>[0],
        execution: PlexExecution,
      ) =>
        watchInvocation(context, execution, hintsEnabled).sweepMediaWork(input),
      observePlexEventHint: (
        input: ObservePlexHintInput,
        execution: PlexExecution,
      ) =>
        watchInvocation(context, execution, hintsEnabled).observePlexEventHint(
          input,
        ),
    },
    plexBinding: {
      verifyMediaUpgradeInPlexV1: (
        input: MediaUpgradeVerificationInputV1,
        execution: PlexExecution,
      ) => verifyMediaUpgradeInPlexV1(context, input, execution),
      observeMediaUpgradeCleanup: (
        input: Parameters<
          MediaNetworkActivities["observeMediaUpgradeCleanup"]
        >[0],
        execution: PlexExecution,
      ) => observeMediaUpgradeCleanup(context, input, execution),
      publishMediaToPlex: (
        input: Parameters<MediaNetworkActivities["publishMediaToPlex"]>[0],
        execution: PlexExecution,
      ) =>
        createPublicationActivities(
          context,
          () => execution,
        ).publishMediaToPlex(input),
      publishRestoredMedia: (
        input: Parameters<MediaNetworkActivities["publishRestoredMedia"]>[0],
        execution: PlexExecution,
      ) =>
        createPublicationActivities(
          context,
          () => execution,
        ).publishRestoredMedia(input),
      publishRolledBackMedia: (
        input: Parameters<MediaNetworkActivities["publishRolledBackMedia"]>[0],
        execution: PlexExecution,
      ) =>
        createPublicationActivities(
          context,
          () => execution,
        ).publishRolledBackMedia(input),
      finalizeMediaAcquisition: (
        input: Parameters<
          MediaNetworkActivities["finalizeMediaAcquisition"]
        >[0],
        execution: PlexExecution,
      ) =>
        createPublicationActivities({
          ...context,
          plexBindingExecution: () => execution,
        }).finalizeMediaAcquisition(input),
      deliverMediaNotification: (
        input: Parameters<
          MediaNetworkActivities["deliverMediaNotification"]
        >[0],
        execution: PlexExecution,
      ) =>
        createNotificationActivities({
          ...context,
          plexBindingExecution: () => execution,
        }).deliverMediaNotification(input),
    },
  };
}
