import type { MediaActor } from "#application/auth.ts";
import { MediaError, requireOwner } from "#application/errors.ts";
import type { Database } from "#infrastructure/database.ts";
import type { Prisma } from "#generated/prisma/client.ts";
import { snapshotHash } from "#shared/encoding/hash.ts";
import {
  PLEX_HISTORICAL_VIEW_PAGE_SIZE,
  PlexHistoricalViewsSchema,
  type PlexHistoricalViewImport,
  type PlexHistoricalViewQuery,
  type PlexHistoricalViews,
} from "#shared/household/plex-history.ts";
import { requireCurrentPlaybackOwner } from "./imports.ts";

export async function importPlexHistoricalViews(
  db: Database,
  actor: MediaActor,
  serverMachineId: string,
  input: PlexHistoricalViewImport,
) {
  requireOwner(actor);
  if (input.serverMachineId !== serverMachineId)
    throw new MediaError(
      "wrong_server",
      "History belongs to another Plex server",
      409,
    );
  const records = input.rows.map((row) => {
    const viewedAt = new Date(row.viewedAt);
    const originallyAvailableAt =
      row.originallyAvailableAt === null
        ? null
        : new Date(row.originallyAvailableAt);
    return {
      ...row,
      serverMachineId,
      sourceViewId: BigInt(row.sourceViewId),
      viewedAt,
      originallyAvailableAt,
      sourceSnapshotDigest: snapshotHash({
        ...row,
        viewedAt: viewedAt.toISOString(),
        originallyAvailableAt: originallyAvailableAt?.toISOString() ?? null,
      }),
    };
  });
  records.sort(
    (left, right) =>
      left.source.localeCompare(right.source) ||
      Number(left.sourceViewId - right.sourceViewId),
  );
  const candidateDigests = new Map(
    records.map((row) => [
      `${row.source}:${String(row.sourceViewId)}`,
      row.sourceSnapshotDigest,
    ]),
  );
  if (records.length !== candidateDigests.size)
    throw new MediaError(
      "duplicate_view",
      "The import contains repeated Plex view IDs",
      422,
    );

  return db.$transaction(async (tx) => {
    await requireCurrentPlaybackOwner(tx, actor);
    const identities = await tx.plexIdentityMapping.findMany({
      where: {
        serverMachineId,
        serverAccountId: {
          in: [...new Set(records.map((row) => row.serverAccountId))],
        },
        verifiedAt: { not: null },
      },
      select: {
        serverAccountId: true,
        user: { select: { plexAccountId: true } },
      },
    });
    const accounts = new Map(
      identities.map((identity) => [
        identity.serverAccountId,
        identity.user.plexAccountId,
      ]),
    );
    // Incremental upsert: replay of overlapping or updated Plex view rows
    // updates existing records idempotently instead of failing with 409.
    const existing = await tx.plexHistoricalView.findMany({
      where: {
        serverMachineId,
        OR: [
          {
            source: "view",
            sourceViewId: {
              in: records
                .filter((row) => row.source === "view")
                .map((row) => row.sourceViewId),
            },
          },
          {
            source: "last_watched",
            sourceViewId: {
              in: records
                .filter((row) => row.source === "last_watched")
                .map((row) => row.sourceViewId),
            },
          },
        ],
      },
      select: {
        source: true,
        sourceViewId: true,
        sourceSnapshotDigest: true,
        serverAccountId: true,
        boundPlexAccountId: true,
      },
    });
    const existingByKey = new Map(
      existing.map((row) => [`${row.source}:${String(row.sourceViewId)}`, row]),
    );
    const inserted = await tx.plexHistoricalView.createMany({
      data: records
        .filter(
          (row) =>
            !existingByKey.has(`${row.source}:${String(row.sourceViewId)}`),
        )
        .map((row) => ({
          ...row,
          boundPlexAccountId: accounts.get(row.serverAccountId) ?? null,
        })),
      skipDuplicates: true,
    });
    for (const row of records) {
      const prior = existingByKey.get(
        `${row.source}:${String(row.sourceViewId)}`,
      );
      if (prior === undefined) continue;
      const account = accounts.get(row.serverAccountId);
      const nextBound = prior.boundPlexAccountId ?? account ?? null;
      if (
        prior.sourceSnapshotDigest === row.sourceSnapshotDigest &&
        prior.boundPlexAccountId === nextBound
      )
        continue;
      await tx.plexHistoricalView.update({
        where: {
          serverMachineId_source_sourceViewId: {
            serverMachineId,
            source: row.source,
            sourceViewId: row.sourceViewId,
          },
        },
        data: {
          boundPlexAccountId: nextBound,
          sectionId: row.sectionId,
          guid: row.guid,
          kind: row.kind,
          title: row.title,
          seriesTitle: row.seriesTitle,
          seriesGuid: row.seriesGuid,
          seasonNumber: row.seasonNumber,
          episodeNumber: row.episodeNumber,
          viewedAt: row.viewedAt,
          originallyAvailableAt: row.originallyAvailableAt,
          viewType: row.viewType,
          viewCount: row.viewCount,
          sourceSnapshotDigest: row.sourceSnapshotDigest,
        },
      });
    }
    return {
      imported: inserted.count,
      unchanged: records.length - inserted.count,
    };
  });
}

export async function listPlexHistoricalViews(
  db: Database,
  actor: MediaActor,
  serverMachineId: string,
  query: PlexHistoricalViewQuery,
): Promise<PlexHistoricalViews> {
  return db.$transaction(
    async (tx) => {
      const user = await tx.mediaUser.findUnique({
        where: { id: actor.id },
        select: {
          plexAccountId: true,
          restricted: true,
          plexIdentity: {
            select: {
              serverMachineId: true,
              serverAccountId: true,
              plexRestricted: true,
              verifiedAt: true,
            },
          },
        },
      });
      if (user?.plexAccountId !== actor.plexAccountId)
        throw new MediaError(
          "unauthorized",
          "This account is no longer available",
          401,
        );
      const identity = user.plexIdentity;
      if (
        identity === null ||
        user.restricted ||
        identity.plexRestricted ||
        identity.verifiedAt === null ||
        identity.serverMachineId !== serverMachineId ||
        identity.serverAccountId === null
      )
        return { items: [], nextCursor: null };

      const scope = {
        serverMachineId,
        serverAccountId: identity.serverAccountId,
        boundPlexAccountId: user.plexAccountId,
      };
      let where: Prisma.PlexHistoricalViewWhereInput = scope;
      if (query.cursor !== undefined) {
        const anchor = await tx.plexHistoricalView.findFirst({
          where: {
            ...scope,
            source: query.cursor.source,
            sourceViewId: BigInt(query.cursor.sourceViewId),
          },
          select: { source: true, sourceViewId: true, viewedAt: true },
        });
        if (anchor === null)
          throw new MediaError(
            "invalid_cursor",
            "This history page has expired",
            400,
          );
        where = {
          ...scope,
          OR: [
            { viewedAt: { lt: anchor.viewedAt } },
            { viewedAt: anchor.viewedAt, source: { lt: anchor.source } },
            {
              viewedAt: anchor.viewedAt,
              source: anchor.source,
              sourceViewId: { lt: anchor.sourceViewId },
            },
          ],
        };
      }
      const rows = await tx.plexHistoricalView.findMany({
        where,
        select: {
          source: true,
          sourceViewId: true,
          kind: true,
          title: true,
          seriesTitle: true,
          seasonNumber: true,
          episodeNumber: true,
          viewedAt: true,
        },
        orderBy: [
          { viewedAt: "desc" },
          { source: "desc" },
          { sourceViewId: "desc" },
        ],
        take: PLEX_HISTORICAL_VIEW_PAGE_SIZE + 1,
      });
      const page = rows.slice(0, PLEX_HISTORICAL_VIEW_PAGE_SIZE);
      const last = page.at(-1);
      return PlexHistoricalViewsSchema.parse({
        items: page.map((row) => ({
          ...row,
          sourceViewId: Number(row.sourceViewId),
          viewedAt: row.viewedAt.toISOString(),
        })),
        nextCursor:
          last !== undefined && rows.length > page.length
            ? `${last.source}:${String(last.sourceViewId)}`
            : null,
      });
    },
    { isolationLevel: "RepeatableRead" },
  );
}
