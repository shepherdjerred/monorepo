import * as m from "#workflows/media/core.ts";
import * as playback from "#workflows/media/playback.ts";
export const reconcileMediaPlaybackWorkflow =
  playback.reconcileMediaPlaybackWorkflow;
import * as qualityGuide from "#workflows/media/quality-guide/workflow.ts";
import * as presentation from "#workflows/media/plex-presentation/workflow.ts";
export const compareMediaPlexPresentationWorkflow =
  presentation.compareMediaPlexPresentationWorkflow;
export const syncMediaPlexPresentationWorkflow =
  presentation.syncMediaPlexPresentationWorkflow;
import * as subtitleMaintenance from "#workflows/media/subtitle-maintenance/workflow.ts";
export const maintainMediaSubtitlesV1Workflow =
  subtitleMaintenance.maintainMediaSubtitlesV1Workflow;
export const maintainMediaSubtitleJobV1Workflow =
  subtitleMaintenance.maintainMediaSubtitleJobV1Workflow;
export const refreshMediaQualityGuidesWorkflow =
  qualityGuide.refreshMediaQualityGuidesWorkflow;
import * as providerFeed from "#workflows/media/provider-feed.ts";
export const matchProviderFeedSourceWorkflow =
  providerFeed.matchProviderFeedSourceWorkflow;
import * as seriesPackFeed from "#workflows/media/series-pack-feed.ts";
export const matchSeriesPackFeedSourceWorkflow =
  seriesPackFeed.matchSeriesPackFeedSourceWorkflow;
export const reconcileMediaWorkflow = m.reconcileMediaWorkflow;
export const acquireMediaReleaseWorkflow = m.acquireMediaReleaseWorkflow;
export const acquireMediaSubtitlesWorkflow = m.acquireMediaSubtitlesWorkflow;
export const installMediaSubtitleWorkflow = m.installMediaSubtitleWorkflow;
export const cleanupMediaUpgradeWorkflow = m.cleanupMediaUpgradeWorkflow;
export const maintainMediaTorrentWorkflow = m.maintainMediaTorrentWorkflow;
export const retainMediaWorkflow = m.retainMediaWorkflow;
export const restoreMediaWorkflow = m.restoreMediaWorkflow;
export const deliverMediaNotificationWorkflow =
  m.deliverMediaNotificationWorkflow;
export const dispatchMediaOutboxWorkflow = m.dispatchMediaOutboxWorkflow;
export const sweepMediaWorkflow = m.sweepMediaWorkflow;
export const expandMediaRequestWorkflow = m.expandMediaRequestWorkflow;
export const refreshMediaCatalogWorkflow = m.refreshMediaCatalogWorkflow;
export const expandCatalogRequestsWorkflow = m.expandCatalogRequestsWorkflow;
import * as capacity from "#workflows/media/capacity.ts";
export const observeMediaCapacityWorkflow =
  capacity.observeMediaCapacityWorkflow;
import * as libraryScan from "#workflows/media/library-scan.ts";
export const collectMediaLibraryDiskFilesWorkflow =
  libraryScan.collectMediaLibraryDiskFilesWorkflow;
export const scanMediaLibraryWorkflow = libraryScan.scanMediaLibraryWorkflow;
import * as legacyHandover from "#workflows/media/legacy-handover.ts";
export const handOverLegacyTitlesWorkflow =
  legacyHandover.handOverLegacyTitlesWorkflow;
import * as linkCheck from "#workflows/media/link-check.ts";
export const checkMediaLinksWorkflow = linkCheck.checkMediaLinksWorkflow;
import * as plexEvents from "#workflows/media/plex-events.ts";
export const observePlexEventHintWorkflow =
  plexEvents.observePlexEventHintWorkflow;
