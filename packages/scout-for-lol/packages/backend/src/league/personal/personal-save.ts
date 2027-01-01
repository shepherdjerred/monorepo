import type { LeaguePuuid, RiotMatchId } from "@scout-for-lol/data";
import { z } from "zod";
import type { Db, ExtendedPrismaClient } from "#src/database/index.ts";
import { puuidHash } from "#src/league/crawl/crawl-config.ts";
import {
  cleanPersonalMatch,
  encodePersonalMatch,
  parsePersonalRiotMatch,
  participantHashesOf,
} from "./personal-match-document.ts";
import { PersonalRiotError } from "./personal-riot-error.ts";
import {
  newPersonalObject,
  type PersonalObject,
  type PersonalObjectStore,
} from "./personal-object-store.ts";

/**
 * How long an unfinished save keeps a game to itself. Twice the upload's own
 * deadline, so a save that takes the game over can't meet a late write.
 */
export const PERSONAL_SAVE_LEASE_MS = 2 * 60_000;

/** Each erasure during a save costs one more try. */
const MAX_SAVE_ATTEMPTS = 3;

/** One pass's hold on an account. Turning saving off or removing it ends it. */
export type PersonalClaim = { puuid: LeaguePuuid; claimId: string };

/**
 * `claim_lost`: saving is off, or the account is someone else's now.
 * `erased`: the account's own player asked to be erased.
 * `busy`: another save holds this game. Try again on the next pass.
 */
export type PersonalSaveResult = "saved" | "claim_lost" | "erased" | "busy";

export type PersonalSaveInput = {
  prisma: ExtendedPrismaClient;
  objects: Pick<PersonalObjectStore, "put">;
  claim: PersonalClaim;
  matchId: RiotMatchId;
  /** Riot's answer for `matchId`. It is never stored as it is. */
  raw: unknown;
  now?: (() => Date) | undefined;
};

/**
 * Save one game to one person's list.
 *
 * The file's row comes first, then the file, then the line on the list, so
 * every file is named by a row or by the deletion list at every step, and a
 * game on a list always has its file. The claim is checked with the tracking
 * row locked each time, so a pass can't save after the account was turned
 * off, removed or taken over.
 *
 * Locks are taken in one order: `ErasedPuuid`, the tracking row, the file's
 * row. Anything that locks the link as well takes it before the tracking row.
 */
export async function savePersonalMatch(
  input: PersonalSaveInput,
): Promise<PersonalSaveResult> {
  const { prisma, claim, matchId } = input;
  const now = input.now ?? (() => new Date());
  const original = parsePersonalRiotMatch(input.raw, matchId);
  // Riot lists a game only for someone who played it. Anything else is a mix-up.
  if (!original.info.participants.some(({ puuid }) => puuid === claim.puuid)) {
    throw new PersonalRiotError("riot_invalid");
  }
  let ownKey: string | undefined;
  for (let attempt = 1; attempt <= MAX_SAVE_ATTEMPTS; attempt += 1) {
    // The count is read before the names: an erasure between the two is then
    // caught by the count at the end.
    const erasureMark = await prisma.erasedPuuid.count();
    const erased = await erasedAmong(prisma, [
      puuidHash(claim.puuid),
      ...participantHashesOf(original),
    ]);
    if (erased.has(puuidHash(claim.puuid))) return "erased";
    const match = cleanPersonalMatch(original, erased);
    const object = newPersonalObject(encodePersonalMatch(match));

    const begun = await beginSave(prisma, {
      claim,
      matchId,
      object,
      participantHashes: participantHashesOf(match),
      ownKey,
      erasureMark,
      now: now(),
    });
    if (begun === "changed") continue;
    if (begun === "claim_lost" || begun === "busy") return begun;
    if (begun === "write") {
      ownKey = object.objectKey;
      await input.objects.put(object);
    }

    const finished = await finishSave(prisma, {
      claim,
      matchId,
      ownKey,
      gameEndAt: new Date(match.info.gameEndTimestamp),
      erasureMark,
      now: now(),
    });
    if (finished !== "changed") return finished;
  }
  return "busy";
}

async function erasedAmong(
  prisma: ExtendedPrismaClient,
  hashes: string[],
): Promise<Set<string>> {
  const rows = await prisma.erasedPuuid.findMany({
    where: { puuidHash: { in: hashes } },
    select: { puuidHash: true },
  });
  return new Set(rows.map((row) => row.puuidHash));
}

async function beginSave(
  prisma: ExtendedPrismaClient,
  save: {
    claim: PersonalClaim;
    matchId: RiotMatchId;
    object: PersonalObject;
    participantHashes: string[];
    /** The file this same save wrote before an erasure made it start again. */
    ownKey: string | undefined;
    erasureMark: number;
    now: Date;
  },
): Promise<"write" | "stored" | "claim_lost" | "busy" | "changed"> {
  const { matchId, object, now } = save;
  const row = {
    objectKey: object.objectKey,
    digest: object.digest,
    participantHashes: save.participantHashes,
    saveStartedAt: now,
  };
  return await prisma.$transaction(async (tx) => {
    // A row with an erased player's hash is then always committed before the
    // erasure, so the erasure's own search finds it.
    if (await erasedSince(tx, save.erasureMark)) return "changed";
    if (!(await lockClaim(tx, save.claim))) return "claim_lost";
    const created = await tx.personalMatchObject.createMany({
      data: [{ riotMatchId: matchId, ...row }],
      skipDuplicates: true,
    });
    if (created.count === 1) return "write";
    const existing = await lockObject(tx, matchId);
    // The sweep removed it between the two statements.
    if (existing === undefined) return "busy";
    if (existing.storedAt !== null) return "stored";
    const leaseEndsAt =
      existing.saveStartedAt.getTime() + PERSONAL_SAVE_LEASE_MS;
    if (existing.objectKey !== save.ownKey && leaseEndsAt > now.getTime()) {
      return "busy";
    }
    await tx.personalMatchObject.update({
      where: { riotMatchId: matchId },
      data: row,
    });
    await tx.personalObjectDeletion.create({
      data: { objectKey: existing.objectKey, createdAt: now },
    });
    return "write";
  });
}

async function finishSave(
  prisma: ExtendedPrismaClient,
  save: {
    claim: PersonalClaim;
    matchId: RiotMatchId;
    ownKey: string | undefined;
    gameEndAt: Date;
    erasureMark: number;
    now: Date;
  },
): Promise<"saved" | "claim_lost" | "busy" | "changed"> {
  const { claim, matchId } = save;
  return await prisma.$transaction(async (tx) => {
    if (await erasedSince(tx, save.erasureMark)) return "changed";
    if (!(await lockClaim(tx, claim))) return "claim_lost";
    const object = await lockObject(tx, matchId);
    if (object === undefined) return "busy";
    if (object.storedAt === null) {
      if (object.objectKey !== save.ownKey) return "busy";
      await tx.personalMatchObject.update({
        where: { riotMatchId: matchId },
        data: { storedAt: save.now },
      });
    }
    await tx.personalMatch.createMany({
      data: [
        {
          puuid: claim.puuid,
          riotMatchId: matchId,
          gameEndAt: save.gameEndAt,
          store: "personal",
        },
      ],
      skipDuplicates: true,
    });
    return "saved";
  });
}

/**
 * Whether anyone was erased since `mark` was counted. The SHARE lock holds back
 * a new erasure until this transaction ends, and sees every one that committed
 * before it, as the crawl's commit does.
 */
async function erasedSince(tx: Db, mark: number): Promise<boolean> {
  await tx.$executeRaw`LOCK TABLE "ErasedPuuid" IN SHARE MODE`;
  return (await tx.erasedPuuid.count()) !== mark;
}

const LockedClaimSchema = z.array(z.object({ puuid: z.string() })).max(1);

async function lockClaim(tx: Db, claim: PersonalClaim): Promise<boolean> {
  const rows = LockedClaimSchema.parse(
    await tx.$queryRaw`
      SELECT "puuid" FROM "RiotAccountTracking"
      WHERE "puuid" = ${claim.puuid} AND "claimId" = ${claim.claimId} AND "enabled"
      FOR UPDATE`,
  );
  return rows.length === 1;
}

const LockedObjectSchema = z
  .array(
    z.object({
      objectKey: z.string(),
      saveStartedAt: z.date(),
      storedAt: z.date().nullable(),
    }),
  )
  .max(1);

async function lockObject(tx: Db, matchId: RiotMatchId) {
  const rows = LockedObjectSchema.parse(
    await tx.$queryRaw`
      SELECT "objectKey", "saveStartedAt", "storedAt" FROM "PersonalMatchObject"
      WHERE "riotMatchId" = ${matchId}
      FOR UPDATE`,
  );
  return rows[0];
}
