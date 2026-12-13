import { expect, test } from "vitest";
import { PrismaMediaApplication } from "#infrastructure/media-service.ts";
import { createMovieContinuationFixture } from "#testing/movie-workflow/retry-continuation-fixture.ts";
import { queryFixtureDatabase } from "#testing/query-client.ts";
import {
  importProgressKey,
  readMovieImportProgress,
} from "./import-progress.ts";

test("a held movie explains verified catalog drift in requests and detail without changing the attempt", async () => {
  const f = await createMovieContinuationFixture("default", {
    phase: "prepared",
  });
  try {
    const { db, input, actor } = f;
    const scope = { mediaId: input.mediaId, edition: input.scope.edition };
    const read = async (client = db, epoch?: number) => {
      const progress = await readMovieImportProgress(client, [scope], epoch);
      return progress.get(importProgressKey(scope));
    };
    const app = new PrismaMediaApplication(db, {
      keepDays: 30,
      serverMachineId: "fixture-server",
      movieSectionId: "1",
    });
    await f.finishMediaOperation({
      operationId: input.operationId,
      status: "reconciling",
      reason: "movie_file_operation_conflict",
    });
    const before = await f.evidence();
    if (before.attempt === null) throw new Error("Missing prepared movie");
    const conflict = { state: "blocked", reason: "staging_conflict" };
    expect(await read()).toEqual(conflict);
    await db.mediaItem.update({
      where: { id: input.mediaId },
      data: { version: { increment: 1 } },
    });
    expect(await read()).toEqual(conflict);
    await db.mediaItem.update({
      where: { id: input.mediaId },
      data: { title: "Workflow Fixture Revised" },
    });
    const changed = { state: "blocked", reason: "catalog_verification" };
    expect(await read()).toEqual(changed);
    expect(await read(db, before.attempt.recoveryEpoch + 1)).toBeUndefined();
    expect(await app.listRequests(actor)).toMatchObject([
      { importProgress: changed },
    ]);
    expect(await app.getMedia(actor, input.mediaId)).toMatchObject({
      importProgress: changed,
    });
    expect(await f.evidence()).toEqual(before);
    const missing = queryFixtureDatabase(db, {
      query: {
        movieReleaseAssessment: {
          async findMany({ args, query }) {
            expect(args.take).toBe(1);
            return query({ ...args, where: { id: { in: [] } } });
          },
        },
      },
    });
    expect(await read(missing)).toEqual(conflict);
    const corrupt = queryFixtureDatabase(db, {
      query: {
        movieReleaseAssessment: {
          async findMany({ args, query }) {
            const rows = await query(args);
            return rows.map((row) => ({ ...row, raw: "{}" }));
          },
        },
      },
    });
    await expect(read(corrupt)).rejects.toThrow(
      "assessment integrity mismatch",
    );
    const torrentId = before.attempt.torrentId;
    if (torrentId === null) throw new Error("Missing staged torrent");
    const where = { id: torrentId };
    await db.torrent.update({ where, data: { state: "downloading" } });
    expect(await read()).toEqual(conflict);
    await db.torrent.update({ where, data: { state: "seeding" } });
    for (const data of [
      { title: "Workflow Fixture", runtimeMinutes: 2 },
      { runtimeMinutes: 1, originalLanguage: "it" },
    ]) {
      await db.mediaItem.update({ where: { id: input.mediaId }, data });
      expect(await read()).toEqual(changed);
    }
    await db.operation.update({
      where: { id: input.operationId },
      data: { result: { reason: "movie_staging_checkpoint" } },
    });
    expect(await read()).toEqual({ state: "checking" });
    await db.operation.update({
      where: { id: input.operationId },
      data: {
        result: { reason: "movie_file_operation_conflict" },
        payload: {
          ...input,
          scope: { ...input.scope, edition: "directors_cut" },
          recoveryEpoch: before.attempt.recoveryEpoch,
          kind: before.operation.kind,
        },
      },
    });
    expect(await read()).toEqual(conflict);
  } finally {
    await f.close();
  }
});
