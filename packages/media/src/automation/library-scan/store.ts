import { z } from "zod";
import type { Prisma } from "#generated/prisma/client.ts";
import { snapshotHash } from "#shared/encoding/hash.ts";
import { nativeJson } from "#shared/encoding/json.ts";
import type { ProbedFileFacts } from "#shared/library-scan/contract.ts";
import { markAvailable, restoreRecordedCoverage } from "./available.ts";
import type {
  ParsedEpisodeFile,
  ParsedMovieFile,
  ResolvedCatalogTarget,
} from "./parse.ts";

export type LibraryScanTx = Pick<
  Prisma.TransactionClient,
  | "mediaItem"
  | "mediaIntent"
  | "libraryAsset"
  | "assetCoverage"
  | "acquisitionReservation"
>;

export type LibraryScanDatabase = {
  libraryAsset: {
    findMany: (args: {
      where: Prisma.LibraryAssetWhereInput;
      select: { path: true; editionRootId: true };
    }) => Promise<{ path: string; editionRootId: string | null }[]>;
  };
  mediaItem: {
    findMany: (args: {
      where: { id: { in: string[] } };
      select: { id: true; tmdbId: true; title: true; year: true };
    }) => Promise<
      {
        id: string;
        tmdbId: number | null;
        title: string;
        year: number | null;
      }[]
    >;
  };
  mediaRuntimeState: {
    findUnique: (args: {
      where: { id: string };
    }) => Promise<{ recoveryEpoch: number } | null>;
  };
  $transaction: <T>(fn: (tx: LibraryScanTx) => Promise<T>) => Promise<T>;
};

function assetProperties(
  relativePath: string,
  facts: ProbedFileFacts,
): Prisma.InputJsonObject {
  return {
    relativePath,
    mtimeMs: facts.mtimeMs,
    ...(facts.durationSeconds === undefined
      ? {}
      : { durationSeconds: facts.durationSeconds }),
    ...(facts.formatName === undefined ? {} : { formatName: facts.formatName }),
    ...(facts.videoCodec === undefined ? {} : { videoCodec: facts.videoCodec }),
    ...(facts.videoHeight === undefined
      ? {}
      : { videoHeight: facts.videoHeight }),
    ...(facts.audioLanguages === undefined
      ? {}
      : { audioLanguages: facts.audioLanguages }),
    ...(facts.subtitleLanguages === undefined
      ? {}
      : { subtitleLanguages: facts.subtitleLanguages }),
  };
}

async function ensureDefaultEditionAndIntent(
  tx: LibraryScanTx,
  input: { mediaId: string; rootMediaId: string; epoch: number },
): Promise<void> {
  await tx.mediaIntent.upsert({
    where: { mediaId_edition: { mediaId: input.mediaId, edition: "default" } },
    create: {
      mediaId: input.mediaId,
      edition: "default",
      editionRootId: input.rootMediaId,
      availability: "available",
      desiredPresence: true,
      monitoring: true,
      libraryKeep: true,
      libraryPolicyExplicit: true,
      automationEpoch: input.epoch,
    },
    update: {},
  });
}

function existingPropertiesObject(
  value: Prisma.JsonValue,
): Prisma.InputJsonObject {
  const parsed = z.record(z.string(), z.json()).safeParse(value);
  return parsed.success ? parsed.data : {};
}

async function upsertPublishedAsset(
  tx: LibraryScanTx,
  input: {
    absolutePath: string;
    relativePath: string;
    rootMediaId: string;
    epoch: number;
    facts: ProbedFileFacts;
  },
): Promise<{ assetId: string; created: boolean; updated: boolean }> {
  const scanProperties = assetProperties(input.relativePath, input.facts);
  const existing = await tx.libraryAsset.findUnique({
    where: { path: input.absolutePath },
  });
  if (existing === null) {
    const created = await tx.libraryAsset.create({
      data: {
        path: input.absolutePath,
        sizeBytes: input.facts.sizeBytes,
        properties: scanProperties,
        owned: true,
        ownershipEpoch: input.epoch,
        state: "published",
        edition: "default",
        editionRootId: input.rootMediaId,
      },
    });
    return { assetId: created.id, created: true, updated: false };
  }
  const properties: Prisma.InputJsonObject = {
    ...existingPropertiesObject(existing.properties),
    ...scanProperties,
  };
  const sameFile =
    existing.sizeBytes === input.facts.sizeBytes &&
    existing.state === "published" &&
    existing.owned &&
    existing.editionRootId === input.rootMediaId;
  const changed =
    !sameFile ||
    snapshotHash(nativeJson(existing.properties)) !==
      snapshotHash(nativeJson(properties));
  if (!changed) return { assetId: existing.id, created: false, updated: false };
  await tx.libraryAsset.update({
    where: { id: existing.id },
    data: {
      sizeBytes: input.facts.sizeBytes,
      properties,
      owned: true,
      ownershipEpoch: input.epoch,
      state: "published",
      editionRootId: input.rootMediaId,
      // Installed subtitles are bound to this version. Learning more about the
      // same file must not make Media distrust them.
      ...(sameFile ? {} : { version: { increment: 1 } }),
    },
  });
  return { assetId: existing.id, created: false, updated: true };
}

export async function adoptMovie(
  db: LibraryScanDatabase,
  input: {
    parsed: ParsedMovieFile;
    target: ResolvedCatalogTarget;
    facts: ProbedFileFacts;
    epoch: number;
  },
): Promise<{ adopted: boolean; updated: boolean }> {
  const { parsed, target, facts, epoch } = input;
  return db.$transaction(async (tx) => {
    const movie = await tx.mediaItem.upsert({
      where: { kind_tmdbId: { kind: "movie", tmdbId: target.tmdbId } },
      create: {
        kind: "movie",
        tmdbId: target.tmdbId,
        title: target.title,
        year: target.year,
        availability: "available",
      },
      update: { availability: "available" },
    });
    await ensureDefaultEditionAndIntent(tx, {
      mediaId: movie.id,
      rootMediaId: movie.id,
      epoch,
    });
    const asset = await upsertPublishedAsset(tx, {
      absolutePath: parsed.absolutePath,
      relativePath: parsed.relativePath,
      rootMediaId: movie.id,
      epoch,
      facts,
    });
    const existingCurrent = await tx.assetCoverage.findFirst({
      where: { mediaId: movie.id, edition: "default", current: true },
      select: { assetId: true },
    });
    const shouldBeCurrent =
      existingCurrent === null || existingCurrent.assetId === asset.assetId;
    await tx.assetCoverage.upsert({
      where: { assetId_mediaId: { assetId: asset.assetId, mediaId: movie.id } },
      create: {
        assetId: asset.assetId,
        mediaId: movie.id,
        edition: "default",
        current: shouldBeCurrent,
      },
      update: shouldBeCurrent ? { current: true } : {},
    });
    if (shouldBeCurrent) await markAvailable(tx, movie.id);
    return { adopted: asset.created, updated: asset.updated };
  });
}

async function ensureSeasonItem(
  tx: LibraryScanTx,
  input: { seriesId: string; seasonNumber: number; epoch: number },
) {
  let season = await tx.mediaItem.findFirst({
    where: {
      kind: "season",
      parentId: input.seriesId,
      seasonNumber: input.seasonNumber,
    },
    orderBy: [{ tmdbId: "asc" }, { createdAt: "asc" }],
  });
  season ??= await tx.mediaItem.create({
    data: {
      kind: "season",
      parentId: input.seriesId,
      seasonNumber: input.seasonNumber,
      title: `Season ${String(input.seasonNumber)}`,
      availability: "available",
    },
  });
  await ensureDefaultEditionAndIntent(tx, {
    mediaId: season.id,
    rootMediaId: input.seriesId,
    epoch: input.epoch,
  });
  return season;
}

async function ensureEpisodeCoverage(
  tx: LibraryScanTx,
  input: {
    seriesId: string;
    seriesTitle: string;
    seasonId: string;
    seasonNumber: number;
    episodeNumber: number;
    assetId: string;
    epoch: number;
  },
): Promise<boolean> {
  let episode = await tx.mediaItem.findFirst({
    where: {
      kind: "episode",
      parentId: input.seasonId,
      seasonNumber: input.seasonNumber,
      episodeNumber: input.episodeNumber,
    },
    orderBy: [{ tmdbId: "asc" }, { createdAt: "asc" }],
  });
  episode ??= await tx.mediaItem.create({
    data: {
      kind: "episode",
      parentId: input.seasonId,
      seasonNumber: input.seasonNumber,
      episodeNumber: input.episodeNumber,
      title: `${input.seriesTitle} S${String(input.seasonNumber).padStart(2, "0")}E${String(input.episodeNumber).padStart(2, "0")}`,
      availability: "available",
    },
  });
  await ensureDefaultEditionAndIntent(tx, {
    mediaId: episode.id,
    rootMediaId: input.seriesId,
    epoch: input.epoch,
  });
  const existing = await tx.assetCoverage.findUnique({
    where: {
      assetId_mediaId: { assetId: input.assetId, mediaId: episode.id },
    },
  });
  if (existing !== null) return false;
  const existingCurrent = await tx.assetCoverage.findFirst({
    where: { mediaId: episode.id, edition: "default", current: true },
    select: { assetId: true },
  });
  await tx.assetCoverage.create({
    data: {
      assetId: input.assetId,
      mediaId: episode.id,
      edition: "default",
      current: existingCurrent === null,
    },
  });
  if (existingCurrent === null) await markAvailable(tx, episode.id);
  return true;
}

export async function adoptEpisodes(
  db: LibraryScanDatabase,
  input: {
    parsed: ParsedEpisodeFile;
    target: ResolvedCatalogTarget;
    facts: ProbedFileFacts;
    epoch: number;
  },
): Promise<{ adoptedCount: number; updated: boolean }> {
  const { parsed, target, facts, epoch } = input;
  return db.$transaction(async (tx) => {
    const series = await tx.mediaItem.upsert({
      where: { kind_tmdbId: { kind: "series", tmdbId: target.tmdbId } },
      create: {
        kind: "series",
        tmdbId: target.tmdbId,
        title: target.title,
        year: target.year,
        availability: "available",
      },
      update: { availability: "available" },
    });
    await ensureDefaultEditionAndIntent(tx, {
      mediaId: series.id,
      rootMediaId: series.id,
      epoch,
    });
    const season = await ensureSeasonItem(tx, {
      seriesId: series.id,
      seasonNumber: parsed.seasonNumber,
      epoch,
    });
    const asset = await upsertPublishedAsset(tx, {
      absolutePath: parsed.absolutePath,
      relativePath: parsed.relativePath,
      rootMediaId: series.id,
      epoch,
      facts,
    });
    if (!asset.created && (await restoreRecordedCoverage(tx, asset.assetId)))
      return { adoptedCount: 0, updated: asset.updated };
    let adoptedCount = 0;
    for (const episodeNumber of parsed.episodeNumbers) {
      const created = await ensureEpisodeCoverage(tx, {
        seriesId: series.id,
        seriesTitle: target.title,
        seasonId: season.id,
        seasonNumber: parsed.seasonNumber,
        episodeNumber,
        assetId: asset.assetId,
        epoch,
      });
      if (created) adoptedCount++;
    }
    return { adoptedCount, updated: asset.updated };
  });
}
