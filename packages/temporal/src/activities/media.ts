import { heartbeat, Context } from "@temporalio/activity";
import { CancelledFailure } from "@temporalio/common";
import { watchExecution } from "./media/watch-execution.ts";
import { mediaExecution } from "./media/execution.ts";
import { createCatalogCoverageWorkerActivities } from "./media/catalog-coverage.ts";
import {
  createPlexPublicationActivities,
  createPlexUpgradeVerificationActivity,
} from "./media/plex-publication.ts";
import { createPlexWatchActivities } from "./media/plex-watch.ts";
import { createSeriesPackFeedWorkerActivities } from "./media/series-pack-feed.ts";
import { createSeedingWorkerActivities } from "./media/seeding.ts";
import { createProviderFeedWorkerActivitiesV1 } from "./media/provider-feed.ts";
import { createPlaybackWorkerActivities } from "./media/playback/activities.ts";
import type { PlaybackActivities } from "@shepherdjerred/media/playback";
import { createQualityGuideWorkerActivities } from "./media/quality-guide/activities.ts";
import type { QualityGuideActivities } from "@shepherdjerred/media/quality-guide";
import type { PlexPresentationActivities } from "@shepherdjerred/media/plex-presentation";
import { createPresentationWorkerActivities } from "./media/plex-presentation/activities.ts";
import type { SubtitleMaintenanceActivitiesV1 } from "@shepherdjerred/media/subtitle-maintenance";
import { createSubtitleMaintenanceWorkerActivitiesV1 } from "./media/subtitle-maintenance/activities.ts";
import { mediaCall } from "./media/call.ts";
import {
  createAcquisitionNetworkWorkerActivities,
  createAcquisitionFileWorkerActivities,
} from "./media/acquisition.ts";
import { createPlexBoundConsumerActivities } from "./media/plex-consumers.ts";
import { createPlexCleanupActivities } from "./media/plex-cleanup.ts";
import type {
  MediaNetworkActivities,
  MediaFileActivities,
} from "@shepherdjerred/media/automation";
import {
  createMediaNetworkRuntime,
  createMediaFileRuntime,
} from "@shepherdjerred/media/automation/network";

let networkRuntime: ReturnType<typeof createMediaNetworkRuntime> | undefined;
let fileRuntime: ReturnType<typeof createMediaFileRuntime> | undefined;
type NetworkActivities = MediaNetworkActivities &
  PlaybackActivities &
  SubtitleMaintenanceActivitiesV1 &
  QualityGuideActivities &
  PlexPresentationActivities;
type CoreNetworkActivities = Omit<
  NetworkActivities,
  | keyof PlaybackActivities
  | keyof QualityGuideActivities
  | keyof PlexPresentationActivities
  | keyof SubtitleMaintenanceActivitiesV1
  | "publishMediaToPlex"
  | "publishRolledBackMedia"
  | "publishRestoredMedia"
  | "verifyMediaUpgradeInPlexV1"
  | "evaluateMediaRetention"
  | "sweepMediaWork"
  | "finalizeMediaAcquisition"
  | "deliverMediaNotification"
  | "observeMediaUpgradeCleanup"
  | "reconcileMediaIntent"
  | "submitMediaTorrent"
  | "observeMediaAcquisition"
  | "matchSeriesPackFeedSource"
  | "matchProviderFeedSource"
>;
type FileActivities = MediaFileActivities;
type CoreFileActivities = Omit<
  FileActivities,
  | "inspectAndStageMedia"
  | "promoteMediaFiles"
  | "exposeMediaUpgradeV1"
  | "abortMediaUpgradeV1"
  | "retireMediaUpgradeAliasV1"
  | "prepareSeriesPackPublication"
  | "stageSeriesPackMembersV1"
  | "sealSeriesPackStagingV1"
  | "prepareSeriesPackMembersPublicationV1"
  | "sealSeriesPackPublicationIntentV1"
  | "publishSeriesPackMembersV1"
  | "sealSeriesPackPublicationOutcomeV1"
  | "compensateSeriesPackMembersV1"
  | "sealSeriesPackCompensationV1"
  | "rollbackPublishedSeriesPackV1"
  | "cleanupSupersededMediaFile"
>;
export async function getMediaNetworkRuntime() {
  networkRuntime ??= createMediaNetworkRuntime(Bun.env, watchExecution, {
    plexBinding: watchExecution,
  });
  try {
    const runtime = await networkRuntime;
    return runtime;
  } catch (error) {
    networkRuntime = undefined;
    throw error;
  }
}
export async function getMediaFileRuntime() {
  fileRuntime ??= createMediaFileRuntime(
    Bun.env,
    (phase) => {
      assertNotCancelled();
      heartbeat({ phase });
      return Promise.resolve();
    },
    mediaExecution,
  );
  try {
    const runtime = await fileRuntime;
    return runtime;
  } catch (error) {
    fileRuntime = undefined;
    throw error;
  }
}

async function network(): Promise<CoreNetworkActivities> {
  const runtime = await getMediaNetworkRuntime();
  return runtime.activities;
}

async function files(): Promise<CoreFileActivities> {
  const runtime = await getMediaFileRuntime();
  return runtime.activities;
}

/** Do not serialize Prisma queries, provider URLs, or credentials into Workflow history. */
async function withNetwork<T>(
  work: (activities: CoreNetworkActivities) => Promise<T>,
): Promise<T> {
  return mediaCall(async () => work(await network()));
}
async function withFiles<T>(
  work: (activities: CoreFileActivities) => Promise<T>,
): Promise<T> {
  return mediaCall(async () => work(await files()));
}

function assertNotCancelled(): void {
  if (Context.current().cancellationSignal.aborted)
    throw new CancelledFailure("Media Activity cancelled");
}

export const mediaNetworkWorkerActivities: NetworkActivities = {
  ...createPlaybackWorkerActivities(getMediaNetworkRuntime),
  ...createSubtitleMaintenanceWorkerActivitiesV1(getMediaNetworkRuntime),
  ...createQualityGuideWorkerActivities(getMediaNetworkRuntime),
  ...createPresentationWorkerActivities(getMediaNetworkRuntime),
  ...createAcquisitionNetworkWorkerActivities(getMediaNetworkRuntime),
  ...createProviderFeedWorkerActivitiesV1(getMediaNetworkRuntime),
  observeMediaUpgradeCleanup: createPlexCleanupActivities(
    getMediaNetworkRuntime,
  ).observeMediaUpgradeCleanup,
  refreshMediaCatalog: (input) =>
    mediaCall(async () => {
      const activities = await network();
      return activities.refreshMediaCatalog(input);
    }, "refresh_catalog"),
  ...createCatalogCoverageWorkerActivities(getMediaNetworkRuntime),
  expandMediaRequest: (input) =>
    withNetwork((activities) => activities.expandMediaRequest(input)),
  dispatchMediaOutbox: () =>
    withNetwork((activities) => activities.dispatchMediaOutbox()),
  ...createSeriesPackFeedWorkerActivities(getMediaNetworkRuntime),
  sweepMediaWork: (input) =>
    createPlexWatchActivities(getMediaNetworkRuntime).sweepMediaWork(input),
  publishMediaToPlex: (input) =>
    createPlexPublicationActivities(getMediaNetworkRuntime).publishMediaToPlex(
      input,
    ),
  publishRolledBackMedia: (input) =>
    createPlexPublicationActivities(
      getMediaNetworkRuntime,
    ).publishRolledBackMedia(input),
  publishRestoredMedia: (input) =>
    createPlexPublicationActivities(
      getMediaNetworkRuntime,
    ).publishRestoredMedia(input),
  verifyMediaUpgradeInPlexV1: createPlexUpgradeVerificationActivity(
    getMediaNetworkRuntime,
  ),
  finalizeMediaAcquisition: (input) =>
    createPlexBoundConsumerActivities(
      getMediaNetworkRuntime,
    ).finalizeMediaAcquisition(input),
  findMediaSubtitles: (input) =>
    withNetwork((activities) => activities.findMediaSubtitles(input)),
  ...createSeedingWorkerActivities(getMediaNetworkRuntime),
  evaluateMediaRetention: (input) =>
    createPlexWatchActivities(getMediaNetworkRuntime).evaluateMediaRetention(
      input,
    ),
  deliverMediaNotification: (input) =>
    createPlexBoundConsumerActivities(
      getMediaNetworkRuntime,
    ).deliverMediaNotification(input),
  finishMediaOperation: (input) =>
    withNetwork((activities) => activities.finishMediaOperation(input)),
};
export const mediaFileWorkerActivities: FileActivities = {
  measureLegacyPlaybackV1: (input) =>
    withFiles((activities) => activities.measureLegacyPlaybackV1(input)),
  ...createAcquisitionFileWorkerActivities(getMediaFileRuntime),
  rollbackMediaPromotion: (input) =>
    withFiles((activities) => activities.rollbackMediaPromotion(input)),
  quarantineMediaFiles: (input) =>
    withFiles((activities) => activities.quarantineMediaFiles(input)),
  restoreMediaFiles: (input) =>
    withFiles((activities) => activities.restoreMediaFiles(input)),
  purgeMediaFiles: (input) =>
    withFiles((activities) => activities.purgeMediaFiles(input)),
  installMediaSubtitles: (input) =>
    withFiles((activities) => activities.installMediaSubtitles(input)),
  prepareSubtitleSpeechV1: (input) =>
    withFiles((activities) => activities.prepareSubtitleSpeechV1(input)),
};

export async function closeMediaActivityRuntimes(): Promise<void> {
  if (networkRuntime !== undefined) {
    const runtime = await networkRuntime;
    await runtime.close();
  }
  if (fileRuntime !== undefined) {
    const runtime = await fileRuntime;
    await runtime.close();
  }
}
