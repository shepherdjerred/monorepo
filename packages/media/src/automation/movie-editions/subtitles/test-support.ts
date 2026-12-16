import { expect } from "vitest";
import { z } from "zod";
import { inspectAndStageMovieV4 } from "#automation/files/movie-editions/inspection.ts";
import { promoteMovieV4 } from "#automation/files/movie-editions/publication.ts";
import { PublicationAuthorityReadBudget } from "#infrastructure/publication-proof/read-budget.ts";
import type { MovieEditionKey } from "#shared/movie-editions/registry.ts";
import {
  MovieSubtitleOperationV4Schema,
  type MovieSubtitleOperationV4,
} from "#shared/movie-editions/subtitles-v4.ts";
import type { automationTestHarness } from "#testing/automation.ts";
import { movieFilesV4Fixture } from "#testing/movie-files-v4.ts";
import { currentMovieSubtitleWorkV4 } from "./authority.ts";
import { findMovieSubtitlesV4 } from "./network.ts";
import { queueMovieSubtitleTargetsV4 } from "./queue.ts";

const access = { serverMachineId: "fixture-server", movieSectionId: "1" };

export async function createMovieSubtitlesFixture(
  h: ReturnType<typeof automationTestHarness>,
  trackDirectory: (directory: string) => void,
  options: {
    bytes: Uint8Array;
    edition?: MovieEditionKey;
    releaseGroup?: string;
    beforeInspection?: (
      f: Awaited<ReturnType<typeof movieFilesV4Fixture>>,
    ) => Promise<void>;
  },
) {
  const db = h.database();
  const f = await movieFilesV4Fixture(db, h.context(), await h.fixture(), {
    bytes: options.bytes,
    ...(options.edition === undefined ? {} : { edition: options.edition }),
    ...(options.releaseGroup === undefined
      ? {}
      : { releaseGroup: options.releaseGroup }),
  });
  trackDirectory(f.files.directory);
  await options.beforeInspection?.(f);
  await inspectAndStageMovieV4(f.files.context, f.input);
  await promoteMovieV4(f.files.context, f.input);
  const coverage = await db.assetCoverage.findFirstOrThrow({
    where: {
      mediaId: f.media.id,
      edition: f.input.scope.edition,
      current: true,
    },
  });
  const assetId = coverage.assetId;
  const queue = () =>
    db.$transaction((tx) =>
      queueMovieSubtitleTargetsV4(tx, {
        scope: f.input.scope,
        assetId,
        epoch: 0,
        access,
      }),
    );
  const work = () =>
    currentMovieSubtitleWorkV4(
      db,
      { scope: f.input.scope, assetId, epoch: 0, access },
      new PublicationAuthorityReadBudget(),
    );
  const inputs = async () => {
    const operations = await db.operation.findMany({
      where: { kind: "acquire_movie_subtitles_v4", targetId: assetId },
      orderBy: { id: "asc" },
    });
    return operations.map((row) =>
      MovieSubtitleOperationV4Schema.parse(
        z.object(MovieSubtitleOperationV4Schema.shape).parse(row.payload),
      ),
    );
  };
  return { ...f, db, assetId, queue, work, inputs };
}

export async function findMovieSubtitleInstallInput(
  f: Pick<
    Awaited<ReturnType<typeof createMovieSubtitlesFixture>>,
    "context" | "assetId"
  >,
  target: MovieSubtitleOperationV4,
  sources: Parameters<typeof findMovieSubtitlesV4>[2] = {},
) {
  const found = await findMovieSubtitlesV4(f.context, target, sources);
  expect(found.status).toBe("found");
  return {
    found,
    input: {
      schemaVersion: 4 as const,
      operationId: target.operationId,
      scope: target.scope,
      assetId: f.assetId,
      subtitleId: z.uuid().parse(found.subtitleId),
    },
  };
}
