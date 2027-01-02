import { z } from "zod";
import type { ExtendedPrismaClient } from "#src/database/index.ts";
import { PERSONAL_SAVE_LEASE_MS } from "./personal-save.ts";
import type { PersonalObjectStore } from "./personal-object-store.ts";

const HOUR_MS = 60 * 60_000;
/** Longer than any save takes, so a running save keeps its file. */
const UNLISTED_GRACE_MS = HOUR_MS;
/** How long a page's request, and the timeline file made for it, are kept. */
const REQUEST_KEEP_MS = 24 * HOUR_MS;
/** Deletes that fail in a row before the sweep takes the bucket to be down. */
const FAILURES_IN_A_ROW = 5;

type PersonalSweepInput = {
  prisma: ExtendedPrismaClient;
  objects: Pick<PersonalObjectStore, "delete">;
  now: Date;
  /** The most rows of each kind one sweep handles. */
  limit: number;
  abortSignal?: AbortSignal | undefined;
};

type PersonalSweepResult = {
  /** Games no list holds any more, and saves that never finished. */
  gamesDropped: number;
  requestsExpired: number;
  filesDeleted: number;
  /** A limit was reached, so more may be waiting. */
  more: boolean;
};

/**
 * Delete what nobody's list holds any more.
 *
 * Every file goes through the deletion list: the name is added in the
 * transaction that removes the row naming it, and taken off only after the
 * file is gone. So a sweep can stop anywhere and the next one carries on.
 *
 * A name waits on that list for as long as a save may take. The save it was
 * taken from may still be uploading, and a file that arrives after its name is
 * gone would never be found again. So a dropped game's file goes one sweep later.
 */
export async function sweepPersonalGames(
  input: PersonalSweepInput,
): Promise<PersonalSweepResult> {
  const { prisma, now, limit } = input;
  // The requests' files are queued by the database (`personal_request_file_goes_too`).
  const requestsExpired = await prisma.$executeRaw`
    DELETE FROM "PersonalRequest" WHERE "id" IN (
      SELECT "id" FROM "PersonalRequest"
      WHERE "createdAt" < ${new Date(now.getTime() - REQUEST_KEEP_MS)}
      ORDER BY "createdAt"
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED
    )`;
  const gamesDropped = await dropUnlistedGames(input);
  const filesDeleted = await deleteQueuedFiles(input);
  return {
    gamesDropped,
    requestsExpired,
    filesDeleted,
    more: [requestsExpired, gamesDropped, filesDeleted].includes(limit),
  };
}

const DroppedSchema = z.array(z.object({ count: z.number() })).length(1);

/**
 * A game listed from the main store doesn't need the file, so only 'personal'
 * lines count.
 *
 * A save locks the file's row before it adds the game to a list, and so does
 * this. So either the save is first, and the second look finds its line, or
 * the row goes first, and the save finds no row and starts again later.
 */
async function dropUnlistedGames(input: PersonalSweepInput): Promise<number> {
  const before = new Date(input.now.getTime() - UNLISTED_GRACE_MS);
  return await input.prisma.$transaction(async (tx) => {
    const locked = z.array(z.object({ riotMatchId: z.string() })).parse(
      await tx.$queryRaw`
        SELECT object."riotMatchId" FROM "PersonalMatchObject" AS object
        WHERE object."saveStartedAt" < ${before}
          AND NOT EXISTS (
            SELECT 1 FROM "PersonalMatch" AS listed
            WHERE listed."riotMatchId" = object."riotMatchId"
              AND listed."store" = 'personal'
          )
        ORDER BY object."saveStartedAt"
        LIMIT ${input.limit}
        FOR UPDATE OF object SKIP LOCKED`,
    );
    if (locked.length === 0) return 0;
    const [dropped] = DroppedSchema.parse(
      await tx.$queryRaw`
        WITH dropped AS (
          DELETE FROM "PersonalMatchObject" AS object
          WHERE object."riotMatchId" = ANY(${locked.map((row) => row.riotMatchId)})
            AND NOT EXISTS (
              SELECT 1 FROM "PersonalMatch" AS listed
              WHERE listed."riotMatchId" = object."riotMatchId"
                AND listed."store" = 'personal'
            )
          RETURNING object."objectKey"
        ), queued AS (
          INSERT INTO "PersonalObjectDeletion" ("objectKey", "createdAt")
          SELECT "objectKey", ${input.now} FROM dropped
          ON CONFLICT DO NOTHING
        )
        SELECT count(*)::int AS count FROM dropped`,
    );
    return dropped?.count ?? 0;
  });
}

/**
 * A name a row still holds is never deleted; the daily check reports it. A file
 * that can't be deleted keeps its name, goes to the end of the list so it never
 * stands in front of the others, and fails the sweep once the rest are done.
 */
async function deleteQueuedFiles(input: PersonalSweepInput): Promise<number> {
  const before = new Date(input.now.getTime() - PERSONAL_SAVE_LEASE_MS);
  const queued = z.array(z.object({ objectKey: z.string() })).parse(
    await input.prisma.$queryRaw`
      SELECT queued."objectKey" FROM "PersonalObjectDeletion" AS queued
      WHERE queued."createdAt" < ${before} AND NOT EXISTS (
        SELECT 1 FROM "PersonalMatchObject" AS object
        WHERE object."objectKey" = queued."objectKey"
      )
      ORDER BY queued."createdAt", queued."objectKey"
      LIMIT ${input.limit}`,
  );
  const failures: unknown[] = [];
  let inARow = 0;
  for (const { objectKey } of queued) {
    input.abortSignal?.throwIfAborted();
    try {
      await input.objects.delete(objectKey, input.abortSignal);
    } catch (error) {
      failures.push(error);
      await input.prisma.personalObjectDeletion.updateMany({
        where: { objectKey },
        data: { createdAt: input.now },
      });
      inARow += 1;
      if (inARow === FAILURES_IN_A_ROW) break;
      continue;
    }
    inARow = 0;
    await input.prisma.personalObjectDeletion.deleteMany({
      where: { objectKey },
    });
  }
  if (failures.length > 0) {
    throw new AggregateError(
      failures,
      `${failures.length.toString()} of ${queued.length.toString()} saved files couldn't be deleted`,
    );
  }
  return queued.length;
}
