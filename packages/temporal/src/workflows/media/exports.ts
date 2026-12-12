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
import * as movie from "#workflows/media/movie-editions/acquisition.ts";
import * as movieSubtitles from "#workflows/media/movie-editions/subtitles.ts";
import * as movieWatch from "#workflows/media/movie-editions/watch.ts";
import * as movieRetention from "#workflows/media/movie-editions/retention.ts";
import * as movieRestore from "#workflows/media/movie-editions/restore.ts";
import * as movieRollback from "#workflows/media/movie-editions/manual-rollback.ts";
export const rollbackMovieEditionV1Workflow =
  movieRollback.rollbackMovieEditionV1Workflow;
export const restoreMovieEditionV4Workflow =
  movieRestore.restoreMovieEditionV4Workflow;
export const retainMovieEditionV4Workflow =
  movieRetention.retainMovieEditionV4Workflow;
export const observeMoviePlexHintV4Workflow =
  movieWatch.observeMoviePlexHintV4Workflow;
export const acquireMovieSubtitlesV4Workflow =
  movieSubtitles.acquireMovieSubtitlesV4Workflow;
export const reconcileMovieEditionV4Workflow =
  movie.reconcileMovieEditionV4Workflow;
export const acquireMovieEditionV4Workflow =
  movie.acquireMovieEditionV4Workflow;
import * as providerFeed from "#workflows/media/provider-feed.ts";
export const matchProviderFeedSourceWorkflow =
  providerFeed.matchProviderFeedSourceWorkflow;
import * as seriesPackFeed from "#workflows/media/series-pack-feed.ts";
export const matchSeriesPackFeedSourceWorkflow =
  seriesPackFeed.matchSeriesPackFeedSourceWorkflow;
import * as h from "#workflows/media/handoff.ts";
export const prepareMediaHandoffWorkflow = h.prepareMediaHandoffWorkflow;
export const applyMediaHandoffWorkflow = h.applyMediaHandoffWorkflow;
import * as libraryHandoff from "#workflows/media/library-handoff-v3.ts";
export const applyLibraryHandoffV3Workflow =
  libraryHandoff.applyLibraryHandoffV3Workflow;
import * as n from "#workflows/media/native-recovery.ts";
import * as quarantine from "#workflows/media/native-quarantine.ts";
import * as archive from "#workflows/media/native-archive.ts";
export const prepareNativeArchiveWorkflow = archive.prepare;
export const applyNativeArchiveWorkflow = archive.apply;
export const cleanupNativeArchiveWorkflow = archive.cleanup;
export const prepareNativeQuarantineWorkflow = quarantine.prepare;
export const applyNativeQuarantineWorkflow = quarantine.apply;
export const restoreNativeQuarantineWorkflow = quarantine.restore;
export const prepareNativeRecoveryWorkflow = n.prepareNativeRecoveryWorkflow;
export const applyNativeRecoveryWorkflow = n.applyNativeRecoveryWorkflow;
import * as p from "#workflows/media/maintenance.ts";
export const preparePlexExclusionWorkflow = p.preparePlexExclusionWorkflow;
export const executePlexExclusionWorkflow = p.executePlexExclusionWorkflow;
export const recoverPlexExclusionWorkflow = p.recoverPlexExclusionWorkflow;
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
import * as replacement from "#workflows/media/subtitle-replacement.ts";
export const prepareSubtitleReplacementWorkflow = replacement.prepare;
export const applySubtitleReplacementWorkflow = replacement.apply;
export const reconcileSubtitleReplacementWorkflow = replacement.reconcile;
export const cleanupSubtitleReplacementWorkflow = replacement.cleanup;
import * as capacity from "#workflows/media/capacity.ts";
export const observeMediaCapacityWorkflow =
  capacity.observeMediaCapacityWorkflow;
import * as plexEvents from "#workflows/media/plex-events.ts";
import * as plexBinding from "#workflows/media/plex-binding.ts";
import * as libraryPlexBinding from "#workflows/media/library-plex-binding.ts";
export const verifyLibraryPlexBindingWorkflow =
  libraryPlexBinding.verifyLibraryPlexBindingWorkflow;
export const reverifyPlexBindingWorkflow =
  plexBinding.reverifyPlexBindingWorkflow;
export const observePlexEventHintWorkflow =
  plexEvents.observePlexEventHintWorkflow;
import * as compensation from "#workflows/media/native-compensation.ts";
import * as seriesPackCompensation from "#workflows/media/series-pack/native-compensation.ts";
export const prepareSeriesPackNativeCompensationV1Workflow =
  seriesPackCompensation.prepare;
export const applySeriesPackNativeCompensationV1Workflow =
  seriesPackCompensation.apply;
export const compensateSeriesPackNativePublicationV1Workflow =
  seriesPackCompensation.compensate;
export const publishSeriesPackNativeCompensationV1Workflow =
  seriesPackCompensation.publish;
export const prepareNativeCompensationWorkflow = compensation.prepare;
export const applyNativeCompensationWorkflow = compensation.apply;
export const compensateNativePublicationWorkflow = compensation.compensate;
export const publishCompensatedMediaWorkflow = compensation.publish;
