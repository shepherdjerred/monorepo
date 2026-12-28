import type { MediaActor } from "#application/auth.ts";
import { MediaError } from "#application/errors.ts";
import type { Database } from "#infrastructure/database.ts";
import type {
  MediaItem,
  MediaRequest,
  Prisma,
} from "#generated/prisma/client.ts";
import type { PlexAccess } from "#shared/plex-events/contract.ts";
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
import {
  rootArtwork,
  rootMedia,
} from "#infrastructure/library/views/artwork.ts";
import { arrivingTitles } from "#infrastructure/legacy-handover/arriving.ts";
import {
  libraryKeepingView,
  libraryPolicyInclude,
  titleFollowers,
} from "#infrastructure/library/views/policy.ts";
import { readTitleHousehold } from "#infrastructure/library/views/title-household.ts";
import { knownRuntimeMinutes } from "#shared/catalog/contract.ts";
import { requestOwnInterest } from "#infrastructure/request-interest/read.ts";
import type { MediaVisibility } from "#shared/visibility/detail.ts";
import {
  hasPendingSeriesPackPublicationV1,
  SERIES_PACK_PUBLICATION_PENDING,
} from "#infrastructure/acquisition-identity/series-pack/publication/fence.ts";
import { readViewerWatchForTitle } from "#infrastructure/watch-history/summary.ts";

const DETAIL_REQUEST_SELECT = {
  id: true,
  userId: true,
  variant: true,
  subtitleLanguages: true,
  version: true,
  user: { select: { displayName: true } },
  direct: true,
  interestRevision: true,
  interestState: true,
  keepingPolicy: true,
} as const;

const DETAIL_ASSET_SELECT = {
  current: true,
  edition: true,
  asset: {
    select: {
      id: true,
      variant: true,
      plexEditionLabel: true,
      upgradeLocked: true,
      checksum: true,
      version: true,
      owned: true,
      properties: true,
      state: true,
      createdAt: true,
      subtitles: true,
    },
  },
} as const;

/** Existing detail transaction; configuration was captured before entering PG. */
export function readMediaDetail(
  db: Database,
  input: {
    actor: MediaActor;
    mediaId: string;
    expectedKind: MediaItem["kind"] | undefined;
    plexAccess: PlexAccess | null;
    sections: VisibilitySections | undefined;
    serverMachineId: string | undefined;
    movieSectionId: string | undefined;
  },
) {
  const { actor, mediaId, plexAccess } = input;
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
          select: DETAIL_REQUEST_SELECT,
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
          select: DETAIL_ASSET_SELECT,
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
    const visibility = await mediaVisibility(tx, {
      media: item,
      userId: actor.id,
      owner: reader.owner,
      serverMachineId: input.serverMachineId,
      movieSectionId: input.movieSectionId,
      plexAccess,
      visible: reader.visible,
    });
    const progress = await detailImportProgress(
      tx,
      item,
      { owner: reader.owner },
      scopedExternalVisibility(visibility, externalPermitted),
    );
    const household = await defaultHouseholdCaptionRequirements(tx, item);
    const titleHousehold = await resolveTitleHousehold(tx, item, root, {
      actorId: actor.id,
      owner: reader.owner,
      restricted: reader.user.restricted,
      visible: reader.visible,
    });
    const detail = MediaDetailSchema.parse({
      ...item,
      intent: defaultIntent(item.intents),
      children,
      ...progress,
      subtitlePolicies: policies,
      rootMediaId: root.id,
      rootTitle: root.title,
      artwork: rootArtwork(item),
      overview: root.overview,
      catalog: catalogPage(root),
      viewerWatch: await readRootViewerWatch(tx, actor.id, root),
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
              household,
            }),
            publicationPending,
          ),
          subtitles: coverage.asset.subtitles.map((subtitle) => ({
            ...subtitle,
            accepted: subtitleAccepted({ subtitle, asset: coverage.asset }),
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
  { owner }: { owner: boolean },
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
  const movieImports = await readMovieImportProgress(tx, [scope]);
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

function readRootViewerWatch(
  tx: Prisma.TransactionClient,
  userId: string,
  root: Pick<MediaItem, "kind" | "tmdbId">,
) {
  if ((root.kind !== "movie" && root.kind !== "series") || root.tmdbId === null)
    return Promise.resolve(null);
  return readViewerWatchForTitle(tx, userId, root.kind, root.tmdbId);
}

/** Reuse already-loaded root MediaItem and default intent when `item.id === root.id`. */
async function resolveTitleHousehold(
  tx: Prisma.TransactionClient,
  item: Pick<MediaItem, "id" | "kind" | "tmdbId" | "version"> & {
    intents: Parameters<typeof libraryKeepingView>[0]["intents"];
  },
  root: Parameters<typeof readTitleHousehold>[1],
  reader: Parameters<typeof readTitleHousehold>[2],
) {
  if (item.id !== root.id) return readTitleHousehold(tx, root, reader);
  const requests = await tx.mediaRequest.findMany({
    where: { mediaId: item.id, active: true, excluded: false },
    select: {
      ...libraryPolicyInclude.requests.select,
      user: { select: { displayName: true } },
    },
  });
  const app = (await arrivingTitles(tx, [item]))(item);
  const title = { ...item, requests };
  const { policy, libraryKeeping } = libraryKeepingView(title, reader);
  return {
    policy,
    libraryKeeping,
    ...(app === undefined ? {} : { arrivingFrom: app }),
    followers: reader.restricted ? null : titleFollowers(title, reader.actorId),
  };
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
