import { z } from "zod";
import type { Prisma } from "#generated/prisma/client.ts";
import { MediaError } from "#application/errors.ts";
import { MediaKindSchema } from "#shared/contract.ts";
import type { IssueSnapshot } from "#shared/issues/contract.ts";

const SECRET_KEY_PATTERN =
  /token|secret|password|passwd|apikey|api_key|cookie|authorization|ciphertext|encrypted|credential|private_key/iu;

const MAX_JSON_DEPTH = 6;
const MAX_SNAPSHOT_ASSETS = 10;
const MAX_SNAPSHOT_SUBTITLES = 20;
const MAX_SNAPSHOT_ATTEMPTS = 10;
const MAX_SNAPSHOT_BINDINGS = 10;
const MAX_SNAPSHOT_OPERATIONS = 10;

const JsonPrimitiveSchema = z.union([z.string(), z.number(), z.boolean()]);

/** Recursively strips secret-like keys and bounds nesting depth for snapshot JSON. */
export function sanitizeSnapshotJson(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === "bigint") return Number(value);
  if (value instanceof Date) return value.toISOString();
  const primitive = JsonPrimitiveSchema.safeParse(value);
  if (primitive.success) return primitive.data;
  if (typeof value !== "object") return null;
  if (depth >= MAX_JSON_DEPTH) return "[truncated]";
  if (Array.isArray(value)) {
    return value
      .slice(0, 25)
      .map((item) => sanitizeSnapshotJson(item, depth + 1));
  }
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    out[key] = SECRET_KEY_PATTERN.test(key)
      ? "[redacted]"
      : sanitizeSnapshotJson(entry, depth + 1);
  }
  return out;
}

async function resolveSnapshotScopeIds(
  tx: Prisma.TransactionClient,
  media: { id: string; kind: string },
  seasonNumber: number | null,
  episodeNumber: number | null,
): Promise<string[]> {
  const scopeIds = [media.id];
  if (seasonNumber === null || media.kind !== "series") return scopeIds;

  const season = await tx.mediaItem.findFirst({
    where: { parentId: media.id, kind: "season", seasonNumber },
    select: { id: true },
  });
  if (season === null) return scopeIds;
  scopeIds.push(season.id);

  if (episodeNumber !== null) {
    const episode = await tx.mediaItem.findFirst({
      where: { parentId: season.id, kind: "episode", episodeNumber },
      select: { id: true },
    });
    if (episode !== null) scopeIds.push(episode.id);
  }
  return scopeIds;
}

function selectPrimaryIntent<T extends { edition: string }>(
  intents: readonly T[],
): T | null {
  return (
    intents.find((item) => item.edition === "default") ?? intents[0] ?? null
  );
}

async function fetchSnapshotEvidence(
  tx: Prisma.TransactionClient,
  primaryId: string,
  scopeIds: readonly string[],
) {
  const scope = [...scopeIds];
  return Promise.all([
    tx.mediaIntent.findMany({
      where: { mediaId: primaryId },
      include: { profile: { select: { name: true } } },
      take: 5,
    }),
    tx.assetCoverage.findMany({
      where: { mediaId: { in: scope } },
      orderBy: [{ current: "desc" }],
      take: MAX_SNAPSHOT_ASSETS,
      include: {
        asset: {
          select: {
            id: true,
            path: true,
            state: true,
            sizeBytes: true,
            variant: true,
            plexEditionLabel: true,
            upgradeLocked: true,
            plexPublishedAt: true,
            properties: true,
            subtitles: {
              take: MAX_SNAPSHOT_SUBTITLES,
              orderBy: { createdAt: "desc" },
              select: {
                id: true,
                assetId: true,
                language: true,
                providerId: true,
                state: true,
                qualityStatus: true,
                storageKind: true,
                path: true,
                forced: true,
                hearingImpaired: true,
                codec: true,
              },
            },
          },
        },
      },
    }),
    tx.acquisitionAttempt.findMany({
      where: { mediaIds: { hasSome: scope } },
      orderBy: { createdAt: "desc" },
      take: MAX_SNAPSHOT_ATTEMPTS,
      select: {
        id: true,
        state: true,
        edition: true,
        variant: true,
        failure: true,
        createdAt: true,
        updatedAt: true,
        release: { select: { title: true, providerId: true } },
        torrent: {
          select: {
            id: true,
            infoHash: true,
            state: true,
            providerId: true,
            observedAt: true,
            observation: true,
          },
        },
      },
    }),
    tx.plexBinding.findMany({
      where: { mediaId: { in: scope } },
      orderBy: { verifiedAt: "desc" },
      take: MAX_SNAPSHOT_BINDINGS,
      select: {
        id: true,
        serverMachineId: true,
        sectionKey: true,
        ratingKey: true,
        partKey: true,
        filePath: true,
        assetId: true,
        verifiedAt: true,
      },
    }),
    tx.operation.findMany({
      where: { targetId: { in: scope } },
      orderBy: { createdAt: "desc" },
      take: MAX_SNAPSHOT_OPERATIONS,
      select: {
        id: true,
        kind: true,
        status: true,
        createdAt: true,
        updatedAt: true,
        result: true,
      },
    }),
  ]);
}

type SnapshotEvidence = Awaited<ReturnType<typeof fetchSnapshotEvidence>>;

function collectAssetsAndSubtitles(coverages: SnapshotEvidence[1]) {
  const seenAssetIds = new Set<string>();
  const assets: IssueSnapshot["assets"] = [];
  const subtitles: IssueSnapshot["subtitles"] = [];
  for (const coverage of coverages) {
    if (seenAssetIds.has(coverage.asset.id)) continue;
    seenAssetIds.add(coverage.asset.id);
    assets.push({
      id: coverage.asset.id,
      path: coverage.asset.path,
      state: coverage.asset.state,
      sizeBytes: Number(coverage.asset.sizeBytes),
      variant: coverage.asset.variant,
      plexEditionLabel: coverage.asset.plexEditionLabel,
      upgradeLocked: coverage.asset.upgradeLocked,
      plexPublishedAt: coverage.asset.plexPublishedAt?.toISOString() ?? null,
      properties: sanitizeSnapshotJson(coverage.asset.properties),
    });
    for (const sub of coverage.asset.subtitles) {
      if (subtitles.length >= MAX_SNAPSHOT_SUBTITLES) break;
      subtitles.push(sub);
    }
  }
  return { assets, subtitles };
}

function mapSnapshotAttempt(
  attempt: SnapshotEvidence[2][number],
): IssueSnapshot["attempts"][number] {
  return {
    id: attempt.id,
    state: attempt.state,
    edition: attempt.edition,
    variant: attempt.variant,
    releaseTitle: attempt.release.title,
    providerId: attempt.release.providerId,
    failure:
      attempt.failure === null ? null : sanitizeSnapshotJson(attempt.failure),
    createdAt: attempt.createdAt.toISOString(),
    updatedAt: attempt.updatedAt.toISOString(),
    torrent:
      attempt.torrent === null
        ? null
        : {
            id: attempt.torrent.id,
            infoHash: attempt.torrent.infoHash,
            state: attempt.torrent.state,
            providerId: attempt.torrent.providerId,
            observedAt: attempt.torrent.observedAt?.toISOString() ?? null,
            observation:
              attempt.torrent.observation === null
                ? null
                : sanitizeSnapshotJson(attempt.torrent.observation),
          },
  };
}

/**
 * Captures a transactional, bounded, secret-free diagnostic snapshot of a
 * media title at issue-report time for human triage and future AI remediation.
 */
export async function captureIssueSnapshot(
  tx: Prisma.TransactionClient,
  input: {
    mediaId: string;
    seasonNumber?: number | null | undefined;
    episodeNumber?: number | null | undefined;
  },
): Promise<IssueSnapshot> {
  const media = await tx.mediaItem.findUnique({
    where: { id: input.mediaId },
    select: {
      id: true,
      kind: true,
      title: true,
      year: true,
      tmdbId: true,
      availability: true,
      parentId: true,
      seasonNumber: true,
      episodeNumber: true,
    },
  });
  if (media === null) {
    throw new MediaError("media_not_found", "Media item not found", 404);
  }

  const reportedSeason = input.seasonNumber ?? media.seasonNumber ?? null;
  const reportedEpisode = input.episodeNumber ?? media.episodeNumber ?? null;
  const scopeIds = await resolveSnapshotScopeIds(
    tx,
    media,
    reportedSeason,
    reportedEpisode,
  );
  const primaryId = scopeIds.at(-1) ?? media.id;
  const [intents, coverages, attempts, plexBindings, operations] =
    await fetchSnapshotEvidence(tx, primaryId, scopeIds);

  const { assets, subtitles } = collectAssetsAndSubtitles(coverages);
  const intent = selectPrimaryIntent(intents);

  return {
    schemaVersion: 1,
    capturedAt: new Date().toISOString(),
    target: {
      mediaId: media.id,
      kind: MediaKindSchema.parse(media.kind),
      title: media.title,
      year: media.year,
      tmdbId: media.tmdbId,
      availability: media.availability,
      parentId: media.parentId,
      seasonNumber: media.seasonNumber,
      episodeNumber: media.episodeNumber,
      reportedSeasonNumber: reportedSeason,
      reportedEpisodeNumber: reportedEpisode,
    },
    intent:
      intent === null
        ? null
        : {
            edition: intent.edition,
            variant: intent.variant,
            plexEditionLabel: intent.plexEditionLabel,
            upgradeLocked: intent.upgradeLocked,
            availability: intent.availability,
            monitoring: intent.monitoring,
            desiredPresence: intent.desiredPresence,
            profileName: intent.profile?.name ?? null,
          },
    assets,
    subtitles,
    attempts: attempts.map((attempt) => mapSnapshotAttempt(attempt)),
    plexBindings: plexBindings.map((binding) => ({
      id: binding.id,
      serverMachineId: binding.serverMachineId,
      sectionKey: binding.sectionKey,
      ratingKey: binding.ratingKey,
      partKey: binding.partKey,
      filePath: binding.filePath,
      assetId: binding.assetId,
      verifiedAt: binding.verifiedAt.toISOString(),
    })),
    recentOperations: operations.map((op) => ({
      id: op.id,
      kind: op.kind,
      status: op.status,
      createdAt: op.createdAt.toISOString(),
      updatedAt: op.updatedAt.toISOString(),
      result: op.result === null ? null : sanitizeSnapshotJson(op.result),
    })),
  };
}
