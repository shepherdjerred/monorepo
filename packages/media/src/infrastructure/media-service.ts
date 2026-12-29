import type { z } from "zod";
import type { MediaActor } from "#application/auth.ts";
import type { Prisma } from "#generated/prisma/client.ts";
import { requireOwner } from "#application/errors.ts";
import { readOperationActivity } from "./visibility/operation-activity.ts";
import type { MediaApplication } from "#application/ports.ts";
import { PrismaMediaCommands } from "./commands.ts";
import type { MediaCommandSettings } from "./command-base.ts";
import type { Database } from "./database.ts";
import {
  RequestListSchema,
  UserListSchema,
  ReleaseListSchema,
} from "#shared/api.ts";
import {
  captureVisibilityPlexAccess,
  visibilityAncestry,
  type VisibilityPlexAccess,
  type VisibilitySections,
} from "./visibility/access.ts";
import { readMediaDetail } from "./visibility/media-detail.ts";
import { readStuckRequests } from "./stuck-requests/read.ts";
import { arrivingTitles } from "./legacy-handover/arriving.ts";
import { rootMedia, rootReference } from "./library/views/artwork.ts";
import { readRemovalList } from "./library/views/removal-list.ts";
import { readRequestDownloads } from "./visibility/request-downloads.ts";
import {
  readRequestAiring,
  readRequestDiskSizes,
} from "./visibility/request-enrichment.ts";
import {
  importProgressKey,
  readMovieImportProgress,
} from "./visibility/import-progress.ts";
import { readNotificationList } from "./notifications/list.ts";
import {
  readDefaultCommandContext,
  readDefaultCommandContexts,
} from "./editions/command-context.ts";
import { repeatableRead, retryConflicts } from "./locks.ts";
import type { LegacyActivityQuery } from "#shared/legacy-activity/contract.ts";
import { readLegacyActivity } from "./legacy-activity/persistence.ts";
import { setMediaUpgradeLock } from "./variants/upgrade-lock.ts";

/**
 * A series request fans out into one claim per episode, and the list holds 200
 * rows. What a person asked for comes first, so a long series' episode claims
 * can never push a direct request off the list; each group is newest first.
 */
const requestListOrder = [
  { direct: "desc" },
  { updatedAt: "desc" },
  { id: "desc" },
] satisfies Prisma.MediaRequestOrderByWithRelationInput[];

type RequestRow = Omit<z.input<typeof RequestListSchema>[number], "media"> & {
  media: { id: string };
};

export class PrismaMediaApplication
  extends PrismaMediaCommands
  implements MediaApplication
{
  constructor(
    private readonly db: Database,
    settings: MediaCommandSettings & {
      visibilitySections?: VisibilitySections;
      plexAccess?: VisibilityPlexAccess;
    },
  ) {
    super(db, {
      ...settings,
      sections: settings.visibilitySections ?? settings.sections,
      movieSectionId:
        settings.movieSectionId ??
        settings.visibilitySections?.movie ??
        settings.sections?.movie,
    });
    this.visibilitySections = settings.visibilitySections;
    this.visibilityPlexAccess = settings.plexAccess;
  }
  private readonly visibilitySections: VisibilitySections | undefined;
  private readonly visibilityPlexAccess: VisibilityPlexAccess | undefined;

  getDefaultCommandContext(actor: MediaActor, mediaId: string) {
    return repeatableRead(this.db, (tx) =>
      readDefaultCommandContext(tx, actor, mediaId, {
        serverMachineId: this.settings.serverMachineId,
        sections: this.visibilitySections,
      }),
    );
  }

  getDefaultCommandContexts(actor: MediaActor, mediaIds: readonly string[]) {
    return repeatableRead(this.db, (tx) =>
      readDefaultCommandContexts(tx, actor, mediaIds, {
        serverMachineId: this.settings.serverMachineId,
        sections: this.visibilitySections,
      }),
    );
  }

  async listRequests(actor: MediaActor) {
    return repeatableRead(this.db, async (tx) => {
      const requests = await tx.mediaRequest.findMany({
        where: {
          ...personalRequestWhere,
          ...(actor.role === "owner" ? {} : { userId: actor.id }),
        },
        include: { media: { include: visibilityAncestry } },
        orderBy: requestListOrder,
        take: 200,
      });
      const downloads = await readRequestDownloads(
        tx,
        actor.id,
        requests
          .filter(
            (request) =>
              request.userId === actor.id &&
              request.active &&
              request.media.availability === "downloading",
          )
          .map((request) => request.id),
      );
      const movieScopes = new Map(
        requests
          .filter(
            (request) =>
              request.userId === actor.id &&
              request.active &&
              request.direct &&
              !request.excluded &&
              request.interestState === "following" &&
              request.media.kind === "movie",
          )
          .map(({ id, mediaId, edition }) => [id, { mediaId, edition }]),
      );
      const movieImports = await readMovieImportProgress(tx, [
        ...movieScopes.values(),
      ]);
      const stuck = await readStuckRequests(
        tx,
        new Date(),
        requests.map((request) => request.mediaId),
      );
      const arrivingFrom = await arrivingTitles(
        tx,
        requests.map((request) => rootMedia(request.media)),
      );
      const [diskSizes, airingByRequest] = await Promise.all([
        readRequestDiskSizes(
          tx,
          requests.map((request) => rootMedia(request.media).id),
        ),
        readRequestAiring(tx, new Date(), requests),
      ]);
      return RequestListSchema.parse(
        // Typed, so a value the page cannot read fails here and not on Home.
        requests.map((request): RequestRow => {
          const download = downloads.get(request.id);
          const movieScope = movieScopes.get(request.id);
          const importProgress =
            movieScope === undefined
              ? undefined
              : movieImports.get(importProgressKey(movieScope));
          const stuckRequest = stuck.get(request.mediaId);
          const root = rootMedia(request.media);
          const app = arrivingFrom(root);
          const diskSizeBytes = diskSizes.get(root.id);
          const airing = airingByRequest.get(request.id);
          return {
            ...request,
            newEpisodesFrom: request.newEpisodesFrom?.toISOString() ?? null,
            ...rootReference(request.media),
            ...(app === undefined ? {} : { arrivingFrom: app }),
            ...(stuckRequest === undefined ? {} : { stuck: stuckRequest }),
            ...(diskSizeBytes === undefined ? {} : { diskSizeBytes }),
            ...(airing === undefined ? {} : { airing }),
            ...(download === undefined ? {} : { download }),
            ...(importProgress === undefined ? {} : { importProgress }),
          };
        }),
      );
    });
  }

  async getMedia(actor: MediaActor, mediaId: string) {
    const selected = await this.db.mediaItem.findUnique({
      where: { id: mediaId },
      select: { kind: true },
    });
    const plexAccess =
      selected === null
        ? null
        : await captureVisibilityPlexAccess(
            {
              serverMachineId: this.settings.serverMachineId,
              movieSectionId: this.settings.movieSectionId,
              sections: this.visibilitySections ?? this.settings.sections,
              plexAccess: this.visibilityPlexAccess,
            },
            selected.kind,
          );
    return readMediaDetail(this.db, {
      actor,
      mediaId,
      expectedKind: selected?.kind,
      plexAccess,
      sections: this.visibilitySections,
      serverMachineId: this.settings.serverMachineId,
      movieSectionId: this.settings.movieSectionId,
    });
  }

  importedActivity(actor: MediaActor, query: LegacyActivityQuery) {
    return readLegacyActivity(this.db, actor, query);
  }

  activity(actor: MediaActor) {
    return readOperationActivity(this.db, actor);
  }

  removals(actor: MediaActor) {
    return readRemovalList(this.db, actor, {
      serverMachineId: this.settings.serverMachineId,
      sections: this.visibilitySections ?? this.settings.sections,
    });
  }

  notifications(actor: MediaActor) {
    return readNotificationList(this.db, actor);
  }

  profiles(actor: MediaActor) {
    return readQualityProfiles(this.db, actor);
  }
  profileDefaults(actor: MediaActor) {
    return readProfileDefaults(this.db, actor);
  }

  async identityPreview(
    actor: MediaActor,
    mediaId: string,
    releaseId: string,
    input: IdentityPreviewInput,
  ) {
    return retryConflicts(() =>
      this.db.$transaction(
        async (tx) => {
          await lockCanonicalMedia(tx, input.mediaIds);
          await lockExistingDefaultTargets(tx, input.mediaIds);
          await lockEffectiveRequests(tx, input.mediaIds);
          return buildIdentityPreview(tx, actor, {
            ...input,
            mediaId,
            releaseId,
            ...this.settings,
          });
        },
        { isolationLevel: "Serializable", timeout: 30_000 },
      ),
    );
  }

  async releases(actor: MediaActor, mediaId: string) {
    const current = await this.db.$transaction(async (tx) => {
      await lockCanonicalMedia(tx, [mediaId]);
      await lockExistingDefaultTargets(tx, [mediaId]);
      await lockEffectiveRequests(tx, [mediaId]);
      return authorizeRenewal(tx, actor, {
        mediaId,
        action: "retry",
        ...this.settings,
      });
    });
    // Release titles, provider ids, evaluations and resolved evidence are
    // operator data. A requester keeps a successful, empty read rather than a
    // refusal, which an open member page would render as an error.
    if (current.role !== "owner") return [];
    return ReleaseListSchema.parse(
      await this.db.releaseCandidate.findMany({
        where: {
          OR: [
            { mediaIds: { has: mediaId } },
            { searchedForMediaIds: { has: mediaId } },
          ],
        },
        orderBy: { createdAt: "desc" },
        take: 100,
        select: {
          id: true,
          providerId: true,
          title: true,
          attributes: true,
          evaluation: true,
          createdAt: true,
        },
      }),
    );
  }

  async listUsers(actor: MediaActor) {
    requireOwner(actor);
    return UserListSchema.parse(
      await this.db.mediaUser.findMany({
        select: {
          id: true,
          displayName: true,
          plexAccountId: true,
          role: true,
          restricted: true,
          canKeepPermanent: true,
          version: true,
        },
        orderBy: { displayName: "asc" },
      }),
    );
  }

  setUpgradeLock(actor: MediaActor, mediaId: string, upgradeLocked: boolean) {
    return setMediaUpgradeLock(this.db, actor, mediaId, upgradeLocked);
  }
}
import {
  readProfileDefaults,
  readQualityProfiles,
} from "./quality-profiles/read.ts";
import type { IdentityPreviewInput } from "#shared/acquisition/preview.ts";
import { buildIdentityPreview } from "./acquisition-identity/preview.ts";
import {
  lockCanonicalMedia,
  lockExistingDefaultTargets,
} from "./editions/locks.ts";
import {
  lockEffectiveRequests,
  personalRequestWhere,
} from "./request-claims.ts";
import { authorizeRenewal } from "./action-guards.ts";
