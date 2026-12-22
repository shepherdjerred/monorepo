import path from "node:path";
import { rm, writeFile } from "node:fs/promises";
import { z } from "zod";
import type { Database } from "#infrastructure/database.ts";
import {
  fileFixture,
  stageAndPromoteFixtureAttempt,
} from "#automation/files/test-support.ts";
import { storedFilePath } from "#automation/files/paths/locations.ts";
import { lockDefaultScopes } from "#infrastructure/editions/locks.ts";
import { defaultScope } from "#shared/editions/scope.ts";

export function sharedTvDownloadName(attemptId: string) {
  return `Coastlines.S01E01E02.attempt-${attemptId}.mkv`;
}

/** Every A/B/C publication is produced by the actual inspection/promotion Activities. */
export async function sharedTvFileFixture(
  db: Database,
  fileFactory: typeof fileFixture = fileFixture,
) {
  const series = await db.mediaItem.create({
    data: {
      kind: "series",
      title: "Coastlines",
      year: 2026,
      tmdbId:
        1 +
        (z.int().parse(crypto.getRandomValues(new Uint32Array(1))[0]) %
          1_000_000_000),
    },
  });
  const f = await fileFactory(db, { seriesId: series.id });
  try {
    const second = await db.mediaItem.create({
      data: {
        kind: "episode",
        parentId: series.id,
        title: "Second Episode",
        seasonNumber: 1,
        episodeNumber: 2,
      },
    });
    await db.$transaction(async (tx) => {
      await lockDefaultScopes(tx, [defaultScope(second.id)], {
        createMissing: true,
      });
      await tx.mediaIntent.update({
        where: { mediaId_edition: defaultScope(second.id) },
        data: {
          profileId: f.profile.id,
          automationEpoch: 0,
          desiredPresence: true,
          monitoring: true,
        },
      });
      await tx.mediaRequest.create({
        data: {
          mediaId: second.id,
          userId: f.user.id,
          sponsorRequestId: f.request.id,
        },
      });
    });
    const mediaIds = [f.media.id, second.id].sort();
    async function acquisition(content?: string) {
      const acquired = await f.acquisition(content, mediaIds);
      const filename = sharedTvDownloadName(acquired.attempt.id);
      await writeFile(path.join(f.roots.downloads, filename), acquired.content);
      await db.releaseCandidate.update({
        where: { id: acquired.attempt.releaseId },
        data: {
          mediaIds,
          attributes: {
            mediaIds,
            identityConfidence: "exact",
            quality: "WEB-1080p",
            codec: "H264",
            audioLanguages: ["en"],
            sizeBytes: Buffer.byteLength(acquired.content),
            scoreTags: [],
          },
        },
      });
      await db.torrent.update({
        where: { id: z.uuid().parse(acquired.attempt.torrentId) },
        data: {
          observation: {
            torrent: {
              progress: 1,
              save_path: storedFilePath(f.context, "tv", "downloads", ""),
            },
            files: [
              {
                index: 0,
                name: filename,
                size: Buffer.byteLength(acquired.content),
                progress: 1,
              },
            ],
          },
        },
      });
      return acquired;
    }
    async function published() {
      const acquired = await acquisition();
      const { entry } = await stageAndPromoteFixtureAttempt(
        f.context,
        db,
        acquired,
        { deleteReservations: true, label: "Shared TV" },
      );
      if (entry.mediaIds.length !== 2)
        throw new Error("Actual shared TV publication is incomplete");
      return { ...acquired, entry };
    }
    return { ...f, acquisition, published };
  } catch (error) {
    await rm(f.directory, { recursive: true, force: true });
    throw error;
  }
}
