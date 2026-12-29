import { defaultScope } from "#shared/editions/scope.ts";
import { targetWhere } from "#infrastructure/editions/targets.ts";
import type { QualityProfile, ReleaseAttributes } from "#shared/contract.ts";
import { MediaError } from "#application/errors.ts";
import type { MediaAutomationContext } from "./context.ts";
import { PublicReleaseAttributesSchema } from "#shared/api.ts";
import type {
  MediaNetworkActivities,
  MediaReconcileOperation,
} from "#shared/automation.ts";
import { chooseUpgrade } from "#domain/quality.ts";
import { isProgressiveQualityProfile } from "#domain/progressive-quality.ts";
import { previewDefaultEdition } from "#infrastructure/editions/acquisition.ts";
import { operationCoverage } from "#infrastructure/acquisition-identity/acquisition.ts";
import { readSeriesPackSelectionV1 } from "#infrastructure/acquisition-identity/series-pack/selection.ts";
import { arrivesElsewhere } from "./legacy-handover/library.ts";
import {
  committedAcquisition,
  observationStatus,
} from "./acquisition-management/observation-result.ts";
import { loadProfile, searchCandidates } from "./acquisition-candidates.ts";
import { currentRelease } from "./acquisition-management/current-quality.ts";
import {
  reserveCandidate,
  adoptReservation,
} from "./acquisition-reservation.ts";
import { validAttempt, submit } from "./acquisition-submission.ts";
import { recordOrdinaryObservation } from "./transfer-recovery/ordinary.ts";
import { ownedTorrent } from "./acquisition-management/ownership.ts";
import { transferReady } from "#domain/transfer-health.ts";
import { acquisitionInvocation } from "./acquisition-management/invocation.ts";
import { acknowledgeManagedAcquisition } from "./acquisition-management/acknowledgement.ts";
import { selectSeriesPackV1 } from "./acquisition-management/series-pack/select.ts";
import {
  previewRankedPack,
  RankedCandidateUnavailable,
} from "./acquisition-management/series-pack/ranked-selection.ts";
import { EpisodeSearchDeferred } from "./provider-search/episode-search.ts";
import { isUpgradeLocked } from "./variants/acquisition-filter.ts";
import {
  manualOverrideFor,
  noReleaseResult,
  parseSelectionPayload,
  reservationResult,
} from "./acquisition-management/selection-payload.ts";
import { handleCapacityReservation } from "./capacity/admission.ts";
type AcquisitionActivities = Pick<
  MediaNetworkActivities,
  "reconcileMediaIntent" | "submitMediaTorrent" | "observeMediaAcquisition"
>;

async function reconcile(
  context: MediaAutomationContext,
  input: MediaReconcileOperation,
): ReturnType<AcquisitionActivities["reconcileMediaIntent"]> {
  const intent = await context.db.mediaIntent.findUniqueOrThrow({
    where: targetWhere(defaultScope(input.mediaId)),
    include: { media: true },
  });
  if (
    intent.generation !== input.generation ||
    !intent.desiredPresence ||
    !intent.monitoring ||
    intent.intentionallyRemovedAt !== null
  )
    return { status: "obsolete", attemptId: null, reason: "intent_changed" };
  const removal = await context.db.retentionDecision.findFirst({
    where: {
      edition: "default",
      mediaId: input.mediaId,
      state: { in: ["warning_pending", "grace_period", "quarantined"] },
    },
  });
  if (removal !== null)
    return {
      status: "waiting",
      attemptId: null,
      reason: "retention_in_progress",
    };
  if (intent.media.kind === "series" || intent.media.kind === "season")
    return {
      status: "waiting",
      attemptId: null,
      reason: "episodes_reconcile_independently",
    };
  if (
    intent.media.airDate !== null &&
    intent.media.airDate.getTime() > Date.now()
  )
    return { status: "waiting", attemptId: null, reason: "not_yet_aired" };
  // Nothing has been sent yet. Wait, so the due sweep asks again once
  // downloads are switched back on, instead of leaving a blocked command.
  if (!(await context.gates.acquisition()))
    return {
      status: "waiting",
      attemptId: null,
      reason: "acquisition_disabled",
    };
  const profile = await loadProfile(context.db, input.mediaId);
  if (profile === null) return withoutProfile(context, input, intent);
  const adopted = await adoptReservation(context, input, profile);
  if (adopted !== null) return adopted;
  if (await arrivesElsewhere(context, intent.media))
    return {
      status: "waiting",
      attemptId: null,
      reason: "legacy_app_arriving",
    };
  return reconcileSelection(context, input, {
    profile,
    media: intent.media,
  });
}

/** A file from elsewhere is complete as it is; only a wanted title needs a profile. */
async function withoutProfile(
  context: MediaAutomationContext,
  input: MediaReconcileOperation,
  intent: { availability: string },
): ReturnType<AcquisitionActivities["reconcileMediaIntent"]> {
  const operation = await context.db.operation.findUniqueOrThrow({
    where: { id: input.operationId },
  });
  return intent.availability === "available" &&
    parseSelectionPayload(operation.payload).releaseId === undefined
    ? { status: "available", attemptId: null, reason: "no_quality_profile" }
    : {
        status: "blocked",
        attemptId: null,
        reason: "quality_profile_required",
      };
}

async function reconcileSelection(
  context: MediaAutomationContext,
  input: MediaReconcileOperation,
  {
    profile,
    media,
  }: {
    profile: QualityProfile;
    media: { kind: string; availability: string };
  },
): ReturnType<AcquisitionActivities["reconcileMediaIntent"]> {
  const operation = await context.db.operation.findUniqueOrThrow({
    where: { id: input.operationId },
  });
  const selection = parseSelectionPayload(operation.payload);
  const manualOverride = manualOverrideFor(operation.kind, selection);
  const rankedEpisode =
    selection.releaseId === undefined &&
    selection.identityDecision === undefined &&
    media.kind === "episode" &&
    isProgressiveQualityProfile(profile);
  const pinnedPack = rankedEpisode
    ? readSeriesPackSelectionV1(operation)
    : null;
  const selected = selection.releaseId ?? pinnedPack?.releaseId;
  if (
    manualOverride.selectedReleaseId === undefined &&
    (await isUpgradeLocked(context.db, input.mediaId))
  )
    return { status: "available", attemptId: null, reason: "upgrade_locked" };
  const candidates =
    selected === undefined
      ? await searchCandidates(context, input.mediaId, profile, {
          operation: input,
          feedSourceId: selection.feedSourceId,
        })
      : [selected];
  const releaseId = candidates[0];
  if (releaseId === undefined) return noReleaseResult(media.availability);
  if (rankedEpisode && pinnedPack === null)
    return handleCapacityReservation(false, () =>
      reserveRankedEpisode(context, input, {
        candidates,
        profile,
        availability: media.availability,
      }),
    );
  const blocker = await selectionBlocker(context, {
    releaseId,
    profile,
    mediaId: input.mediaId,
    reviewed:
      selection.identityDecision !== undefined || selection.force === true,
    manualSelection: manualOverride.selectedReleaseId === releaseId,
    operationId: input.operationId,
    generation: input.generation,
    mediaKind: media.kind,
  });
  if (blocker !== null)
    return { status: "blocked", attemptId: null, reason: blocker };
  return handleCapacityReservation(
    manualOverride.selectedReleaseId !== undefined,
    async () =>
      reservationResult(
        await reserveCandidate(context, input, {
          releaseId,
          profile,
          manualOverride,
        }),
      ),
  );
}

async function reserveRankedEpisode(
  context: MediaAutomationContext,
  input: MediaReconcileOperation,
  options: {
    candidates: string[];
    profile: QualityProfile;
    availability: string;
  },
) {
  const { candidates, profile } = options;
  for (const releaseId of candidates) {
    try {
      const rankedPack = await previewRankedPack(context, input, releaseId);
      return reservationResult(
        await reserveCandidate(context, input, {
          releaseId,
          profile,
          rankedPack,
        }),
      );
    } catch (error) {
      if (!(error instanceof RankedCandidateUnavailable)) throw error;
    }
  }
  return noReleaseResult(options.availability);
}

export function createAcquisitionActivities(
  initialContext: MediaAutomationContext,
): AcquisitionActivities {
  return {
    async reconcileMediaIntent(input) {
      try {
        const context = await acquisitionInvocation(initialContext, input);
        return await reconcile(context, input);
      } catch (error) {
        if (error instanceof EpisodeSearchDeferred)
          return {
            status: "waiting",
            attemptId: null,
            reason: "provider_deferred",
            retryAfterSeconds: Math.max(
              1,
              Math.ceil((error.retryAt - Date.now()) / 1000),
            ),
            providerSearchProgress: error.progress,
          };
        if (error instanceof MediaError)
          return { status: "blocked", attemptId: null, reason: error.code };
        throw error;
      }
    },
    async submitMediaTorrent(input) {
      try {
        const context = await acquisitionInvocation(initialContext, input);
        return await submit(context, input);
      } catch (error) {
        if (error instanceof MediaError)
          return { status: "blocked", reason: error.code };
        throw error;
      }
    },
    async observeMediaAcquisition(input) {
      try {
        const context = await acquisitionInvocation(initialContext, input);
        const attempt = await context.db.acquisitionAttempt.findUniqueOrThrow({
          where: { id: input.attemptId },
          include: { torrent: true },
        });
        if (await acknowledgeManagedAcquisition(context, input, attempt))
          return committedAcquisition(attempt);
        if (attempt.state === "obsolete")
          return { status: "obsolete", reason: "intent_changed" };
        if (!(await validAttempt(context, attempt.id)))
          return { status: "obsolete", reason: "intent_changed" };
        if (attempt.state === "imported") return committedAcquisition(attempt);
        if (attempt.torrent === null)
          return { status: "blocked", reason: "torrent_missing" };
        await context.qbittorrent.login();
        const at = context.now?.().getTime() ?? Date.now();
        const torrent = await context.qbittorrent.observe(
          attempt.torrent.infoHash,
        );
        if (torrent === null)
          return { status: "blocked", reason: "torrent_missing" };
        if (!ownedTorrent(context, torrent, attempt))
          return { status: "blocked", reason: "torrent_ownership_conflict" };
        const ready = transferReady(torrent);
        const files = ready
          ? await context.qbittorrent.files(torrent.hash)
          : [];
        const recorded = await recordOrdinaryObservation(
          context,
          attempt,
          input.operationId,
          { torrent, files, at },
        );
        return observationStatus(attempt, ready, recorded);
      } catch (error) {
        if (error instanceof MediaError)
          return { status: "blocked", reason: error.code };
        throw error;
      }
    },
  };
}

export async function evaluateSelectionBlocker(
  deps: {
    readCurrent: (
      mediaId: string,
      options?: { allowMissingProvenance?: boolean },
    ) => Promise<ReleaseAttributes | null>;
  },
  input: {
    candidate: ReleaseAttributes;
    profile: QualityProfile;
    mediaId: string;
    reviewed: boolean;
    manualSelection: boolean;
  },
): Promise<string | null> {
  if (input.reviewed) return null;
  const evaluated = chooseUpgrade({
    phase: "listing",
    candidate: input.candidate,
    current: await deps.readCurrent(input.mediaId, {
      allowMissingProvenance: input.manualSelection,
    }),
    profile: input.profile,
    mediaIds: [input.mediaId],
  });
  return evaluated.upgrade ? null : evaluated.reason;
}

async function selectionBlocker(
  context: MediaAutomationContext,
  input: {
    releaseId: string;
    profile: QualityProfile;
    mediaId: string;
    reviewed: boolean;
    manualSelection: boolean;
    operationId: string;
    generation: number;
    mediaKind: string;
  },
) {
  const release = await context.db.releaseCandidate.findUniqueOrThrow({
    where: { id: input.releaseId },
  });
  const selected =
    input.mediaKind === "episode"
      ? await selectSeriesPackV1(context, {
          command: {
            operationId: input.operationId,
            mediaId: input.mediaId,
            generation: input.generation,
          },
          release,
        })
      : null;
  const ids = await operationCoverage(
    context.db,
    input.operationId,
    release,
    context.libraryManagement,
  );
  const edition = await previewDefaultEdition(context.db, {
    releaseId: input.releaseId,
    mediaIds: ids.length === 0 ? [input.mediaId] : ids,
  });
  if (!edition.accepted)
    return edition.reasons[0] ?? "edition_evidence_ambiguous";
  return evaluateSelectionBlocker(
    {
      readCurrent: (mediaId, options) =>
        currentRelease(context, mediaId, options),
    },
    {
      candidate: {
        id: release.id,
        providerId: release.providerId,
        title: release.title,
        ...(selected?.selected.attributes ??
          PublicReleaseAttributesSchema.parse(release.attributes)),
      },
      profile: input.profile,
      mediaId: input.mediaId,
      reviewed: input.reviewed,
      manualSelection: input.manualSelection,
    },
  );
}
