import { defaultScope } from "#shared/editions/scope.ts";
import { targetWhere } from "#infrastructure/editions/targets.ts";
import type { QualityProfile } from "#shared/contract.ts";
import { MediaError } from "#application/errors.ts";
import { z } from "zod";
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
import { requireActiveRuntime } from "./runtime.ts";
import {
  loadProfile,
  currentRelease,
  searchCandidates,
} from "./acquisition-candidates.ts";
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
import { seriesPackIdentityV1 } from "#shared/acquisition/library-management.ts";
import { assertNoExternalLibrary } from "#infrastructure/external-library/protection.ts";
import { EpisodeSearchDeferred } from "./provider-search/episode-search.ts";
import { FilePlanSchema } from "./files/types.ts";
import { hasUpgradeOverlap } from "./files/paths/upgrade-overlap.ts";
import type { AcquisitionAttempt } from "#generated/prisma/client.ts";
import {
  PLEX_EXCLUSION_PROOF_REQUIRED,
  hasLibraryPlexExclusionDatabaseProof,
} from "./plex-exclusion/proof.ts";
type AcquisitionActivities = Pick<
  MediaNetworkActivities,
  "reconcileMediaIntent" | "submitMediaTorrent" | "observeMediaAcquisition"
>;

async function inactiveRuntimeHold(
  context: MediaAutomationContext,
  runtime: { active: boolean; epoch: number },
  target: {
    automationEpoch: number;
    libraryKind: "movies" | "tv";
    skipExclusionProof: boolean;
  },
): Promise<
  | { status: "waiting"; attemptId: null; reason: "runtime_observe" }
  | { status: "blocked"; attemptId: null; reason: "acquisition_disabled" }
  | {
      status: "blocked";
      attemptId: null;
      reason: "intent_ownership_unconfirmed";
    }
  | {
      status: "blocked";
      attemptId: null;
      reason: typeof PLEX_EXCLUSION_PROOF_REQUIRED;
    }
  | null
> {
  // Observe mode has not started an external write. Defer so the due sweep
  // can try again after activation, instead of leaving a reconciling command.
  if (!runtime.active)
    return { status: "waiting", attemptId: null, reason: "runtime_observe" };
  if (!(await context.gates.acquisition()))
    return {
      status: "blocked",
      attemptId: null,
      reason: "acquisition_disabled",
    };
  if (target.automationEpoch !== runtime.epoch)
    return {
      status: "blocked",
      attemptId: null,
      reason: "intent_ownership_unconfirmed",
    };
  if (
    !target.skipExclusionProof &&
    !(await hasLibraryPlexExclusionDatabaseProof(
      context.db,
      target.libraryKind,
    ))
  )
    return {
      status: "blocked",
      attemptId: null,
      reason: PLEX_EXCLUSION_PROOF_REQUIRED,
    };
  return null;
}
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
  const existingReservation =
    await context.db.acquisitionReservation.findUnique({
      where: targetWhere(defaultScope(input.mediaId)),
      select: { attempt: { select: { state: true } } },
    });
  const runtime = await requireActiveRuntime(context.db);
  const hold = await inactiveRuntimeHold(context, runtime, {
    automationEpoch: intent.automationEpoch,
    libraryKind: intent.media.kind === "movie" ? "movies" : "tv",
    skipExclusionProof: existingReservation?.attempt.state === "imported",
  });
  if (hold !== null) return hold;
  await assertNoExternalLibrary(context.db, [input.mediaId]);
  const profile = await loadProfile(context.db, input.mediaId);
  if (profile === null)
    return {
      status: "blocked",
      attemptId: null,
      reason: "quality_profile_required",
    };
  const adopted = await adoptReservation(context, input, profile);
  if (adopted !== null) return adopted;
  return reconcileSelection(context, input, {
    profile,
    epoch: runtime.epoch,
    media: intent.media,
  });
}

async function reconcileSelection(
  context: MediaAutomationContext,
  input: MediaReconcileOperation,
  {
    profile,
    epoch,
    media,
  }: {
    profile: QualityProfile;
    epoch: number;
    media: { kind: string; availability: string };
  },
): ReturnType<AcquisitionActivities["reconcileMediaIntent"]> {
  const operation = await context.db.operation.findUniqueOrThrow({
    where: { id: input.operationId },
  });
  const selection = z
    .object({
      releaseId: z.string().optional(),
      feedSourceId: z.uuid().optional(),
      identityDecision: z.unknown().optional(),
    })
    .parse(operation.payload);
  const rankedEpisode =
    selection.releaseId === undefined &&
    selection.identityDecision === undefined &&
    media.kind === "episode" &&
    isProgressiveQualityProfile(profile);
  // Older coordinators may already have durably selected a pack. Its
  // interpretation cannot be replaced after the fact.
  const pinnedPack = rankedEpisode
    ? readSeriesPackSelectionV1(operation)
    : null;
  const selected = selection.releaseId ?? pinnedPack?.releaseId;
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
    return reserveRankedEpisode(context, input, {
      candidates,
      profile,
      epoch,
      availability: media.availability,
    });
  const blocker = await selectionBlocker(context, {
    releaseId,
    profile,
    mediaId: input.mediaId,
    reviewed: selection.identityDecision !== undefined,
    operationId: input.operationId,
    generation: input.generation,
    mediaKind: media.kind,
  });
  if (blocker !== null)
    return { status: "blocked", attemptId: null, reason: blocker };
  return reservationResult(
    await reserveCandidate(context, input, {
      releaseId,
      profile,
      epoch,
    }),
  );
}

function noReleaseResult(availability: string) {
  return {
    status:
      availability === "available"
        ? ("available" as const)
        : ("waiting" as const),
    attemptId: null,
    reason: "no_acceptable_release",
  };
}

function reservationResult(attemptId: string | null) {
  return {
    status: attemptId === null ? ("waiting" as const) : ("acquire" as const),
    attemptId,
    reason: null,
  };
}

async function reserveRankedEpisode(
  context: MediaAutomationContext,
  input: MediaReconcileOperation,
  options: {
    candidates: string[];
    profile: QualityProfile;
    epoch: number;
    availability: string;
  },
) {
  const { candidates, profile, epoch } = options;
  for (const releaseId of candidates) {
    try {
      const rankedPack = await previewRankedPack(context, input, releaseId);
      return reservationResult(
        await reserveCandidate(context, input, {
          releaseId,
          profile,
          epoch,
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

function observationStatus(
  attempt: AcquisitionAttempt,
  ready: boolean,
  recorded: boolean | "stale",
) {
  if (recorded === false)
    return { status: "obsolete" as const, reason: "intent_changed" };
  if (recorded === "stale" || !ready)
    return { status: "downloading" as const, reason: null };
  return {
    status: "ready" as const,
    reason:
      seriesPackIdentityV1(attempt.identityEvidence) === null
        ? null
        : "series_pack_publication_v1",
  };
}

function committedAcquisition(attempt: AcquisitionAttempt) {
  const upgradeOverlap =
    attempt.state === "imported" &&
    attempt.filePlan !== null &&
    hasUpgradeOverlap(FilePlanSchema.parse(attempt.filePlan));
  return {
    status: "ready" as const,
    reason: "resume_committed_publication",
    ...(upgradeOverlap
      ? {
          upgradeOverlap: true as const,
          ...(seriesPackIdentityV1(attempt.identityEvidence) === null
            ? {}
            : { boundedSeriesPack: true as const }),
        }
      : {}),
  };
}

async function selectionBlocker(
  context: MediaAutomationContext,
  input: {
    releaseId: string;
    profile: QualityProfile;
    mediaId: string;
    reviewed: boolean;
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
  if (input.reviewed) return null;
  const evaluated = chooseUpgrade({
    phase: "listing",
    candidate: {
      id: release.id,
      providerId: release.providerId,
      title: release.title,
      ...(selected?.selected.attributes ??
        PublicReleaseAttributesSchema.parse(release.attributes)),
    },
    current: await currentRelease(context, input.mediaId),
    profile: input.profile,
    mediaIds: [input.mediaId],
  });
  return evaluated.upgrade ? null : evaluated.reason;
}
