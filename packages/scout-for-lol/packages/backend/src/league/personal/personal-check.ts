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
export type PersonalStoreProblems = {
  trackingWithoutOwner: number;
  /** Files no row and no deletion names, so no erasure would find them. */
  filesWithoutName: number;
  /** Queued for deletion while a row still needs it. */
  neededFilesQueued: number;
  timelinesKeptTooLong: number;
};

/** Counts only: this reports problems for a person to look at, and repairs nothing. */
export async function checkPersonalStore(input: {
  prisma: ExtendedPrismaClient;
  objects: Pick<PersonalObjectStore, "list">;
  now: Date;
}): Promise<PersonalStoreProblems> {
  const { prisma, objects, now } = input;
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
  for await (const file of objects.list(PERSONAL_TIMELINES_PREFIX)) {
    const age = now.getTime() - file.lastModified.getTime();
    if (age > TIMELINE_MAX_AGE_MS) timelinesKeptTooLong += 1;
  }
  return {
    trackingWithoutOwner,
    filesWithoutName: await countFilesWithoutName(prisma, objects),
    neededFilesQueued: neededFilesQueued ?? 0,
    timelinesKeptTooLong,
  };
}

/**
 * A file deleted between the listing and the lookup has no name either, so
 * only a name missing from two listings in a row counts.
 */
async function countFilesWithoutName(
  prisma: ExtendedPrismaClient,
  objects: Pick<PersonalObjectStore, "list">,
): Promise<number> {
  const first = await filesWithoutName(prisma, objects);
  if (first.size === 0) return 0;
  const second = await filesWithoutName(prisma, objects);
  return [...first].filter((key) => second.has(key)).length;
}

async function filesWithoutName(
  prisma: ExtendedPrismaClient,
  objects: Pick<PersonalObjectStore, "list">,
): Promise<Set<string>> {
  const unnamed = new Set<string>();
  const check = async (keys: string[]): Promise<void> => {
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
  for await (const file of objects.list(PERSONAL_GAMES_PREFIX)) {
    page.push(file.key);
    if (page.length === PAGE) {
      await check(page);
      page = [];
    }
  }
  if (page.length > 0) await check(page);
  return unnamed;
}
