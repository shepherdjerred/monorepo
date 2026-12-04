import type { MediaActor } from "#application/auth.ts";
import { MediaError } from "#application/errors.ts";
import type { Database } from "#infrastructure/database.ts";
import type {
  MediaItem,
  MediaRequest,
  Prisma,
} from "#generated/prisma/client.ts";
import type { PlexAccess } from "#shared/plex-binding/contract.ts";
import type { MovieChoiceAccess } from "#infrastructure/movie-editions/access.ts";
import { MediaDetailSchema, type MediaDetail } from "#shared/api.ts";
import { LEGACY_ACTIVITY_EVENT_KIND } from "#shared/legacy-activity/contract.ts";
import { effectiveRequestWhere } from "#infrastructure/request-claims.ts";
import { defaultIntent } from "#shared/editions/scope.ts";
import { subtitleAccepted } from "#domain/subtitle-quality.ts";
import {
  currentSubtitlePolicies,
  policyStatus,
} from "#infrastructure/subtitle-policy.ts";
import { defaultHouseholdCaptionRequirements } from "#infrastructure/quality-guide/captions.ts";
import {
  visibilityReader,
  visibilityAncestry,
  publicAssetProperties,
  scopedRemovalConfirmation,
  type VisibilitySections,
} from "./access.ts";
import { mediaVisibility } from "./detail.ts";
import {
  importProgressKey,
  readMovieImportProgress,
} from "./import-progress.ts";
import { memberDetail } from "./member-detail.ts";
import { externalAvailableMediaIds } from "#infrastructure/external-library/availability.ts";
import {
  rootArtwork,
  rootMedia,
} from "#infrastructure/library/views/artwork.ts";
import { readTitleHousehold } from "#infrastructure/library/views/title-household.ts";
import { knownRuntimeMinutes } from "#shared/catalog/contract.ts";
import { requestOwnInterest } from "#infrastructure/request-interest/read.ts";
import type { MediaVisibility } from "#shared/visibility/detail.ts";
import {
  hasPendingSeriesPackPublicationV1,
  SERIES_PACK_PUBLICATION_PENDING,
} from "#infrastructure/acquisition-identity/series-pack/publication/fence.ts";

/** Existing detail transaction; configuration was captured before entering PG. */
export function readMediaDetail(
  db: Database,
  input: {
    actor: MediaActor;
    mediaId: string;
    expectedKind: MediaItem["kind"] | undefined;
    plexAccess: PlexAccess | null;
    sections: VisibilitySections | undefined;
    movieChoiceAccess: MovieChoiceAccess | undefined;
    serverMachineId: string | undefined;
    movieSectionId: string | undefined;
  },
) {
  const { actor, mediaId, plexAccess, movieChoiceAccess } = input;
  return db.$transaction(async (tx) => {
    const reader = await visibilityReader(tx, actor, {
      serverMachineId: input.serverMachineId,
      sections:
        plexAccess === null
          ? input.sections
          : {
              ...input.sections,
              [plexAccess.sectionType === "movie" ? "movie" : "series"]:
                plexAccess.sectionId,
            },
    });
    const item = await tx.mediaItem.findUnique({
      where: { id: mediaId },
      include: {
        ...visibilityAncestry,
        children: {
          include: visibilityAncestry,
          orderBy: [{ seasonNumber: "asc" }, { episodeNumber: "asc" }],
          take: 1000,
        },
        intents: { where: { edition: "default" }, include: { profile: true } },
        requests: {
          where: {
            ...effectiveRequestWhere,
            ...(reader.owner ? {} : { userId: actor.id }),
          },
          select: {
            id: true,
            userId: true,
            subtitleLanguages: true,
            version: true,
            user: { select: { displayName: true } },
            direct: true,
            interestRevision: true,
            interestState: true,
            keepingPolicy: true,
          },
        },
        holds: {
          where: {
            edition: "default",
            ...(reader.owner ? {} : { userId: actor.id }),
          },
          select: { id: true, userId: true, until: true, isPin: true },
        },
        retention: {
          where: {
            edition: "default",
            state: { notIn: ["cancelled", "purged"] },
          },
          orderBy: { createdAt: "desc" },
          take: 1,
          select: {
            id: true,
            state: true,
            graceUntil: true,
            purgeAfter: true,
            version: true,
          },
        },
        watchStates: {
          where: {
            edition: "default",
            ...(reader.owner ? {} : { userId: actor.id }),
          },
          select: { userId: true, watched: true, observedAt: true },
        },
        assets: {
          where: { edition: "default", asset: { edition: "default" } },
          select: {
            current: true,
            edition: true,
            asset: {
              select: {
                id: true,
                checksum: true,
                version: true,
                owned: true,
                ownershipEpoch: true,
                properties: true,
                state: true,
                createdAt: true,
                subtitles: true,
              },
            },
          },
        },
      },
    });
    if (!item)
      throw new MediaError("media_not_found", "Media item does not exist", 404);
    if (plexAccess === null || item.kind !== input.expectedKind)
      throw new MediaError(
        "version_conflict",
        "The title changed; refresh its details",
        409,
      );
    if (!reader.visible(item))
      throw new MediaError(
        "plex_library_access_required",
        "This title is outside your current library access",
        403,
      );
    const events = await tx.applicationEvent.findMany({
      where: {
        mediaId,
        ...(reader.owner
          ? {}
          : {
              kind: { not: LEGACY_ACTIVITY_EVENT_KIND },
              OR: [{ actorId: actor.id }, { actorId: null }],
            }),
      },
      orderBy: { createdAt: "desc" },
      take: 100,
      select: { id: true, kind: true, createdAt: true },
    });
    const runtime = await tx.mediaRuntimeState.findUniqueOrThrow({
      where: { id: "singleton" },
    });
    const policies = await currentSubtitlePolicies(tx, [mediaId]);
    const publicationPending = await hasPendingSeriesPackPublicationV1(tx, {
      mediaIds: [mediaId],
      assetIds: item.assets.map((coverage) => coverage.asset.id),
    });
    const children = item.children.filter((child) => reader.visible(child));
    const root = rootMedia(item);
    const externalPermitted =
      reader.user.plexIdentity?.permittedSectionIds.includes(
        plexAccess.sectionId,
      ) === true;
    const external = await externalAvailableMediaIds(
      tx,
      [item, ...children]
        .filter((row) => row.kind === "movie" || row.kind === "episode")
        .map((row) => row.id),
      externalPermitted ? [plexAccess] : [],
    );
    const visibility = await mediaVisibility(tx, {
      media: item,
      userId: actor.id,
      owner: reader.owner,
      epoch: runtime.recoveryEpoch,
      serverMachineId: input.serverMachineId,
      movieSectionId: input.movieSectionId,
      movieChoiceAccess,
      plexAccess,
      visible: reader.visible,
    });
    const progress = await detailImportProgress(
      tx,
      item,
      { owner: reader.owner, epoch: runtime.recoveryEpoch },
      scopedExternalVisibility(visibility, externalPermitted),
    );
    const household = await defaultHouseholdCaptionRequirements(tx, item);
    const titleHousehold = await readTitleHousehold(tx, root, {
      actorId: actor.id,
      owner: reader.owner,
      restricted: reader.user.restricted,
      visible: reader.visible,
    });
    const detail = MediaDetailSchema.parse({
      ...item,
      availability: external.has(item.id) ? "available" : item.availability,
      intent: defaultIntent(item.intents),
      children: children.map((child) => ({
        ...child,
        availability: external.has(child.id) ? "available" : child.availability,
      })),
      ...progress,
      subtitlePolicies: policies,
      rootMediaId: root.id,
      artwork: rootArtwork(item),
      overview: root.overview,
      catalog: catalogPage(root),
      runtimeMinutes: knownRuntimeMinutes(item.runtimeMinutes),
      ...titleHousehold,
      requests: item.requests.map(
        ({
          direct,
          interestRevision,
          interestState,
          keepingPolicy,
          ...request
        }) => ({
          ...request,
          ...requestOwnInterest({
            direct,
            interestRevision,
            interestState,
            keepingPolicy,
          }),
        }),
      ),
      assets: item.assets.map((coverage) => ({
        ...coverage,
        asset: {
          ...coverage.asset,
          properties: publicAssetProperties(coverage.asset.properties),
          subtitleStatus: pendingSubtitleStatus(
            policyStatus({
              policy: policies[0],
              asset: coverage.asset,
              epoch: runtime.recoveryEpoch,
              household,
            }),
            publicationPending,
          ),
          subtitles: coverage.asset.subtitles.map((subtitle) => ({
            ...subtitle,
            accepted: subtitleAccepted({
              subtitle,
              asset: coverage.asset,
              epoch: runtime.recoveryEpoch,
            }),
          })),
        },
      })),
      events,
      ...(reader.owner
        ? await scopedRemovalConfirmation(tx, mediaId, reader.visible)
        : {}),
    });
    return reader.owner ? detail : memberDetail(detail);
  });
}

async function detailImportProgress(
  tx: Prisma.TransactionClient,
  item: Pick<MediaItem, "id" | "kind"> & {
    requests: Pick<MediaRequest, "direct" | "interestState">[];
  },
  { owner, epoch }: { owner: boolean; epoch: number },
  visibility: MediaVisibility,
): Promise<Pick<MediaDetail, "visibility" | "importProgress">> {
  // The detail query selects effective requests for the default edition,
  // restricted to the reader for household accounts.
  if (
    item.kind !== "movie" ||
    (!owner &&
      !item.requests.some(
        (request) => request.direct && request.interestState === "following",
      ))
  )
    return { visibility };
  const scope = { mediaId: item.id, edition: "default" };
  const movieImports = await readMovieImportProgress(tx, [scope], epoch);
  const importProgress = movieImports.get(importProgressKey(scope));
  if (importProgress === undefined) return { visibility };
  return {
    importProgress,
    visibility:
      importProgress.state === "blocked"
        ? {
            ...visibility,
            playback: { ...visibility.playback, upgradeInProgress: false },
          }
        : visibility,
  };
}

function scopedExternalVisibility(
  visibility: MediaVisibility,
  permitted: boolean,
): MediaVisibility {
  const external = visibility.playback.externalAvailableItems ?? 0;
  if (permitted || external === 0) return visibility;
  return {
    ...visibility,
    playback: {
      ...visibility.playback,
      externalAvailableItems: 0,
      association: {
        ...visibility.playback.association,
        reconciliationRequiredItems:
          visibility.playback.association.reconciliationRequiredItems +
          external,
      },
    },
  };
}

/** The TMDB page of a movie or series. A season or episode stored without its series has none. */
function catalogPage(root: Pick<MediaItem, "kind" | "tmdbId">) {
  return (root.kind === "movie" || root.kind === "series") &&
    root.tmdbId !== null
    ? { kind: root.kind, externalId: root.tmdbId }
    : null;
}

function pendingSubtitleStatus(
  status: ReturnType<typeof policyStatus>,
  pending: boolean,
) {
  if (!pending) return status;
  return {
    satisfied: false,
    missing: status?.missing ?? [],
    householdMissing: status?.householdMissing ?? [],
    protectedReasons: [
      ...new Set([
        ...(status?.protectedReasons ?? []),
        SERIES_PACK_PUBLICATION_PENDING,
      ]),
    ],
  };
}
