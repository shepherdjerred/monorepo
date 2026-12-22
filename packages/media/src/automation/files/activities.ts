import { MediaError } from "#application/errors.ts";
import type { MediaFileActivities } from "#shared/automation.ts";
import { FileGuardError, type FileContext } from "./types.ts";
import { inspectAndStage } from "./inspection.ts";
import { measureLegacyPlaybackV1 } from "./quality-guide/legacy-probe.ts";
import { inspectAndStageBatch } from "./editions/ordinary-staging.ts";
import { changeMediaUpgradeExposureV1 } from "./upgrade-overlap/exposure.ts";
import { promote } from "./publication.ts";
import { prepareSeriesPackPublicationV1 } from "./series-pack/publication.ts";
import { createSeriesPackStagingFileFacetV1 } from "./series-pack/staging/facet.ts";
import { createSeriesPackBoundedPublicationActivitiesV1 } from "./series-pack/publication/activities.ts";
import { requirePublicationExecution } from "#automation/publication-proof/invocation.ts";
import { removeFiles } from "./removal.ts";
import { restoreFiles } from "./restoration.ts";
import { PlexBindingProtection } from "#infrastructure/plex-binding/errors.ts";
import { installSubtitle } from "./subtitles.ts";
import { prepareSubtitleSpeechV1 } from "./subtitle-lifecycle/speech.ts";
import { MediaToolError } from "#filesystem/media-tools.ts";
import { FileOperationConflict } from "#filesystem/operations-types.ts";
import { rollbackPromotion } from "./rollback.ts";
import { cleanupUpgrade } from "./upgrade-cleanup.ts";
import { compensateRejectedCut } from "./editions/recovery.ts";

/** Callbacks heartbeat and throw on Activity cancellation; only IDs leave the worker. */
export function createMediaFileActivities(
  context: FileContext,
): MediaFileActivities {
  const staging = createSeriesPackStagingFileFacetV1(context);
  return {
    measureLegacyPlaybackV1: (input) => measureLegacyPlaybackV1(context, input),
    exposeMediaUpgradeV1: (input) =>
      changeMediaUpgradeExposureV1(context, input, "exposed"),
    abortMediaUpgradeV1: (input) =>
      changeMediaUpgradeExposureV1(context, input, "aborted"),
    retireMediaUpgradeAliasV1: (input) =>
      changeMediaUpgradeExposureV1(context, input, "retired"),
    prepareSubtitleSpeechV1: async (input) => {
      try {
        await prepareSubtitleSpeechV1(context, input);
        return { status: "prepared" };
      } catch (error) {
        if (error instanceof FileGuardError)
          return { status: "blocked", reason: error.reason };
        if (error instanceof MediaToolError)
          return {
            status: "blocked",
            reason: `subtitle_analysis_${error.reason}`,
          };
        if (error instanceof FileOperationConflict)
          return {
            status: "blocked",
            reason: "subtitle_analysis_file_changed",
          };
        throw error;
      }
    },
    ...createSeriesPackBoundedPublicationActivitiesV1(context),
    stageSeriesPackMembersV1: (input) => {
      const execution = requirePublicationExecution(
        context.publicationExecution?.(),
      );
      return staging.stageSeriesPackMembersV1(input, execution);
    },
    sealSeriesPackStagingV1: (input) => {
      const execution = requirePublicationExecution(
        context.publicationExecution?.(),
      );
      return staging.sealSeriesPackStagingV1(input, execution);
    },
    prepareSeriesPackPublication: async (input) => {
      try {
        await prepareSeriesPackPublicationV1(context, input);
        return { status: "prepared" };
      } catch (error_) {
        const error = physicalError(error_);
        if (error instanceof FileGuardError)
          return {
            status: error.reason.includes("obsolete") ? "obsolete" : "blocked",
            reason: error.reason,
          };
        throw error;
      }
    },
    cleanupSupersededMediaFile: async ({ cleanupId, operationId }) => {
      try {
        await cleanupUpgrade(context, cleanupId, operationId);
        return { status: "purged" };
      } catch (error_) {
        const error = physicalError(error_);
        if (
          error instanceof FileGuardError &&
          error.reason === "cleanup_cancelled"
        )
          return { status: "obsolete", reason: error.reason };
        if (error instanceof FileGuardError)
          return { status: "protected", reason: error.reason };
        throw error;
      }
    },
    rollbackMediaPromotion: async ({ attemptId, operationId }) => {
      try {
        await rollbackPromotion(context, attemptId, operationId);
        return { status: "rolled_back" };
      } catch (error_) {
        const error = physicalError(error_);
        if (error instanceof FileGuardError)
          return { status: "protected", reason: error.reason };
        throw error;
      }
    },
    inspectAndStageMedia: async (input) => {
      const { attemptId } = input;
      try {
        return input.stagingBatch === undefined
          ? await inspectAndStage(context, attemptId, input)
          : await inspectAndStageBatch(context, input);
      } catch (error_) {
        const error = physicalError(error_);
        await compensateRejectedCut(context, attemptId, error);
        if (error instanceof FileGuardError)
          return { status: "blocked", reason: error.reason };
        throw error;
      }
    },
    promoteMediaFiles: async ({ attemptId, operationId }) => {
      try {
        await promote(context, attemptId, { operationId });
        return { status: "published" };
      } catch (error_) {
        const error = physicalError(error_);
        await compensateRejectedCut(context, attemptId, error);
        if (error instanceof FileGuardError)
          return {
            status: error.reason.includes("obsolete") ? "obsolete" : "blocked",
            reason: error.reason,
          };
        throw error;
      }
    },
    quarantineMediaFiles: async ({ decisionId, operationId }) => {
      try {
        await removeFiles(context, decisionId, operationId, {
          purge: false,
        });
        return { status: "quarantined" };
      } catch (error_) {
        return protectedRemovalResult(physicalError(error_));
      }
    },
    purgeMediaFiles: async ({ decisionId, operationId }) => {
      try {
        await removeFiles(context, decisionId, operationId, {
          purge: true,
        });
        return { status: "purged" };
      } catch (error_) {
        return protectedRemovalResult(physicalError(error_));
      }
    },
    restoreMediaFiles: async ({ mediaId, operationId }) => {
      try {
        return {
          status: (await restoreFiles(context, mediaId, operationId))
            ? "restored"
            : "missing",
        };
      } catch (error_) {
        const error = physicalError(error_);
        if (error instanceof FileGuardError)
          return { status: "protected", reason: error.reason };
        throw error;
      }
    },
    installMediaSubtitles: async ({ subtitleId, operationId }) => {
      try {
        await installSubtitle(context, subtitleId, operationId);
        return { status: "installed" };
      } catch (error_) {
        const error = physicalError(error_);
        if (error instanceof FileOperationConflict)
          return {
            status: "blocked",
            reason: "subtitle_path_requires_owner_review",
          };
        if (error instanceof FileGuardError) return { status: "obsolete" };
        throw error;
      }
    },
  };
}

function physicalError(error: unknown): unknown {
  if (
    error instanceof FileOperationConflict &&
    error.message.startsWith("Plex control exclusion")
  )
    return new FileGuardError("plex_exclusion_proof_required");
  if (error instanceof PlexBindingProtection)
    return new FileGuardError(error.reason);
  return error instanceof MediaError &&
    ["lineage_unresolved", "edition_not_available"].includes(error.code)
    ? new FileGuardError(error.code)
    : error;
}

function protectedRemovalResult(error: unknown): {
  status: "protected";
  reason: string;
} {
  if (error instanceof FileGuardError)
    return { status: "protected", reason: error.reason };
  throw error;
}
