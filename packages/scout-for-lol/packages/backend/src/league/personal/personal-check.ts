import { z } from "zod";
import type { ExtendedPrismaClient } from "#src/database/index.ts";
import {
  PERSONAL_GAMES_PREFIX,
  PERSONAL_TIMELINES_PREFIX,
  type PersonalObjectStore,
} from "./personal-object-store.ts";

/** A day, and an hour for the sweep to come round. */
const TIMELINE_MAX_AGE_MS = 25 * 60 * 60_000;
/** Names looked up at once: one page of a bucket listing. */
const PAGE = 1000;

/** What should never exist. Each count is 0 when all is well. */
type PersonalStoreProblems = {
  trackingWithoutOwner: number;
  /** Files no row and no deletion names, so no erasure would find them. */
  filesWithoutName: number;
  /** Games on a list whose file is gone, so their owner can't see them. */
  gamesWithoutFile: number;
  /** Queued for deletion while a row still needs it. */
  neededFilesQueued: number;
  timelinesKeptTooLong: number;
};

type Stores = {
  prisma: ExtendedPrismaClient;
  objects: Pick<PersonalObjectStore, "list">;
  /** Stops the check between two pages, and a listing at once. */
  abortSignal?: AbortSignal | undefined;
};

/** Counts only: this reports problems for a person to look at, and repairs nothing. */
export async function checkPersonalStore(
  input: Stores & { now: Date },
): Promise<PersonalStoreProblems> {
  const { prisma, objects, now, abortSignal } = input;
  const trackingWithoutOwner = await prisma.riotAccountTracking.count({
    where: { link: { ownerId: null } },
  });
  const neededFilesQueued = z
    .array(z.object({ count: z.number() }))
    .length(1)
    .parse(
      await prisma.$queryRaw`
        SELECT count(*)::int AS count FROM "PersonalObjectDeletion" AS queued
        JOIN "PersonalMatchObject" AS object USING ("objectKey")`,
    )[0]?.count;

  let timelinesKeptTooLong = 0;
  for await (const file of objects.list(
    PERSONAL_TIMELINES_PREFIX,
    abortSignal,
  )) {
    const age = now.getTime() - file.lastModified.getTime();
    if (age > TIMELINE_MAX_AGE_MS) timelinesKeptTooLong += 1;
  }
  return {
    trackingWithoutOwner,
    ...(await compareFiles(input)),
    neededFilesQueued: neededFilesQueued ?? 0,
    timelinesKeptTooLong,
  };
}

type FileProblems = Pick<
  PersonalStoreProblems,
  "filesWithoutName" | "gamesWithoutFile"
>;

/**
 * Games are saved and dropped while this runs, so only what two comparisons in
 * a row find counts.
 */
async function compareFiles(stores: Stores): Promise<FileProblems> {
  const first = await unmatchedFiles(stores);
  if (first.unnamed.size === 0 && first.missing.size === 0) {
    return { filesWithoutName: 0, gamesWithoutFile: 0 };
  }
  const second = await unmatchedFiles(stores);
  return {
    filesWithoutName: first.unnamed.intersection(second.unnamed).size,
    gamesWithoutFile: first.missing.intersection(second.missing).size,
  };
}

/** Files with no name in the database, and finished games with no file. */
async function unmatchedFiles(
  stores: Stores,
): Promise<{ unnamed: Set<string>; missing: Set<string> }> {
  const { prisma, objects, abortSignal } = stores;
  const missing = new Set<string>();
  for await (const keys of storedKeys(stores)) {
    for (const key of keys) missing.add(key);
  }
  const unnamed = new Set<string>();
  const check = async (keys: string[]): Promise<void> => {
    abortSignal?.throwIfAborted();
    const where = { where: { objectKey: { in: keys } } };
    const named = new Set(
      [
        ...(await prisma.personalMatchObject.findMany(where)),
        ...(await prisma.personalObjectDeletion.findMany(where)),
      ].map((row) => row.objectKey),
    );
    for (const key of keys) if (!named.has(key)) unnamed.add(key);
  };
  let page: string[] = [];
  for await (const file of objects.list(PERSONAL_GAMES_PREFIX, abortSignal)) {
    missing.delete(file.key);
    page.push(file.key);
    if (page.length === PAGE) {
      await check(page);
      page = [];
    }
  }
  if (page.length > 0) await check(page);
  return { unnamed, missing };
}

/** The file of every finished game, a page at a time. */
async function* storedKeys({
  prisma,
  abortSignal,
}: Stores): AsyncGenerator<string[]> {
  let after = "";
  for (;;) {
    abortSignal?.throwIfAborted();
    const rows = await prisma.personalMatchObject.findMany({
      where: { storedAt: { not: null }, riotMatchId: { gt: after } },
      select: { riotMatchId: true, objectKey: true },
      orderBy: { riotMatchId: "asc" },
      take: PAGE,
    });
    yield rows.map((row) => row.objectKey);
    const last = rows.at(-1);
    if (last === undefined || rows.length < PAGE) return;
    after = last.riotMatchId;
  }
}
