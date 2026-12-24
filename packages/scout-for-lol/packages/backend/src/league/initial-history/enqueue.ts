import {
  RiotMatchIdSchema,
  type LeaguePuuid,
  type Region,
} from "@scout-for-lol/data";
import { z } from "zod";
import type { InitialMatchHistoryImport } from "#generated/prisma/client/index.js";
import type { Db } from "#src/database/index.ts";

export const INITIAL_HISTORY_REFETCH_COOLDOWN_MS = 24 * 60 * 60 * 1000;
const StoredMatchIdsSchema = z.array(RiotMatchIdSchema).max(20);

/**
 * The namespace half of the initial-history advisory lock key.
 *
 * Named once and shared by the lock and by
 * {@link initialMatchHistoryImportLockWaiters}, so a predicate about the lock
 * can never come to describe a different lock than the one taken. A literal
 * repeated in both places would drift silently, and a predicate that drifted
 * would answer about a lock nobody holds.
 */
const INITIAL_HISTORY_LOCK_NAMESPACE = "scout-initial-history";

export async function lockInitialMatchHistoryImport(
  db: Pick<Db, "$executeRaw">,
  puuid: LeaguePuuid,
): Promise<void> {
  await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${INITIAL_HISTORY_LOCK_NAMESPACE}), hashtext(${puuid}))`;
}

const LockWaiterRowsSchema = z
  .array(z.object({ waiters: z.coerce.bigint() }))
  .length(1);

/**
 * How many sessions are BLOCKED waiting for this puuid's initial-history lock.
 *
 * Every clause narrows the question to the one fact a caller wants to assert,
 * because `pg_locks` is cluster-wide and the tests of this repository share a
 * single Postgres server. An unqualified "is any advisory lock contended"
 * counts waiters belonging to other suites, to other worktrees running their
 * own suites against the same server, and to any `psql` session that happens
 * to be waiting — so it reports "the worker is blocked" while the worker has
 * not even started, and the caller proceeds into a race it meant to wait out.
 *
 * `database` excludes every other test database on the server; `objsubid = 2`
 * selects the two-key form this lock uses; `classid` and `objid` pin the exact
 * key. The keys are masked into unsigned 32 bits because `hashtext` returns a
 * signed integer while `pg_locks` exposes the same bits as an OID: the raw
 * values compare unequal whenever the hash is negative.
 */
export async function initialMatchHistoryImportLockWaiters(
  db: Pick<Db, "$queryRaw">,
  puuid: LeaguePuuid,
): Promise<number> {
  const rows = LockWaiterRowsSchema.parse(
    await db.$queryRaw`
      SELECT count(*)::bigint AS waiters
      FROM pg_locks
      WHERE locktype = 'advisory'
        AND NOT granted
        AND database = (
          SELECT oid FROM pg_database WHERE datname = current_database()
        )
        AND objsubid = 2
        AND classid::bigint
          = (hashtext(${INITIAL_HISTORY_LOCK_NAMESPACE})::bigint & 4294967295)
        AND objid::bigint = (hashtext(${puuid})::bigint & 4294967295)
    `,
  );
  const waiters = rows[0]?.waiters;
  if (waiters === undefined) {
    throw new Error("pg_locks did not return an initial-history waiter count");
  }
  return Number(waiters);
}

const SharedCursorRowsSchema = z.array(
  z.object({
    lastProcessedMatchId: RiotMatchIdSchema,
    lastMatchTime: z.date().nullable(),
    lastCheckedAt: z.date().nullable(),
  }),
);

async function installSharedCursor(input: {
  db: Db;
  puuid: LeaguePuuid;
  newestMatchId: string | null;
  newestMatchTime: Date | null;
  handedOffAt: Date;
  requestedAt: Date;
}): Promise<void> {
  // PUUID cursors are shared across guilds so a second guild adding an
  // already-tracked Riot account inherits its live cursor inside the same
  // account-creation transaction without re-polling historical matches.
  const latestRows = SharedCursorRowsSchema.parse(
    await input.db.$queryRaw`
      SELECT "lastProcessedMatchId", "lastMatchTime", "lastCheckedAt"
      FROM "Account"
      WHERE "puuid" = ${input.puuid}
        AND "lastProcessedMatchId" IS NOT NULL
      ORDER BY "lastCheckedAt" DESC NULLS LAST
      LIMIT 1
    `,
  );
  const latestAccount = latestRows[0];
  const cursor =
    latestAccount?.lastProcessedMatchId ??
    (input.newestMatchId === null
      ? null
      : RiotMatchIdSchema.parse(input.newestMatchId));
  const lastMatchTime = latestAccount?.lastMatchTime ?? input.newestMatchTime;
  const lastCheckedAt = latestAccount?.lastCheckedAt ?? input.handedOffAt;
  await input.db.$executeRaw`
    UPDATE "Account"
    SET "lastProcessedMatchId" = ${cursor},
        "lastMatchTime" = ${lastMatchTime},
        "lastCheckedAt" = ${lastCheckedAt},
        "updatedTime" = ${input.requestedAt}
    WHERE "puuid" = ${input.puuid}
      AND "lastProcessedMatchId" IS NULL
  `;
}

async function installSharedCursorIfHandedOff(input: {
  db: Db;
  puuid: LeaguePuuid;
  job: InitialMatchHistoryImport;
  requestedAt: Date;
}): Promise<void> {
  if (input.job.cursorHandedOffAt === null) return;
  await installSharedCursor({
    db: input.db,
    puuid: input.puuid,
    newestMatchId: input.job.newestMatchId,
    newestMatchTime: input.job.newestMatchTime,
    handedOffAt: input.job.cursorHandedOffAt,
    requestedAt: input.requestedAt,
  });
}

function resolveFailedResumePhase(
  existing: InitialMatchHistoryImport,
): "queued" | "matches" | "rank" {
  if (existing.cursorHandedOffAt !== null) return "rank";
  return existing.matchIdsJson === null ? "queued" : "matches";
}

function resolveRecentCompleteResumePhase(
  existing: InitialMatchHistoryImport,
): "publish" | "matches" | "rank" {
  if (existing.lastImportedAt !== null) return "publish";
  StoredMatchIdsSchema.parse(JSON.parse(existing.matchIdsJson ?? "null"));
  return existing.cursorHandedOffAt === null ? "matches" : "rank";
}

function wasImportedRecently(
  existing: InitialMatchHistoryImport,
  requestedAt: Date,
): boolean {
  const lastFetchAt = existing.lastImportedAt ?? existing.snapshotAt;
  return (
    lastFetchAt !== null &&
    requestedAt.getTime() - lastFetchAt.getTime() <
      INITIAL_HISTORY_REFETCH_COOLDOWN_MS
  );
}

export async function enqueueInitialMatchHistoryImport(input: {
  puuid: LeaguePuuid;
  region: Region;
  db: Db;
  requestedAt?: Date;
}): Promise<void> {
  const requestedAt = input.requestedAt ?? new Date();

  await lockInitialMatchHistoryImport(input.db, input.puuid);

  const existing = await input.db.initialMatchHistoryImport.findUnique({
    where: { puuid: input.puuid },
  });
  if (existing === null) {
    await input.db.initialMatchHistoryImport.create({
      data: {
        puuid: input.puuid,
        region: input.region,
        phase: "queued",
        nextAttemptAt: requestedAt,
        requestedAt,
      },
    });
    return;
  }

  if (["queued", "matches", "rank", "publish"].includes(existing.phase)) {
    await installSharedCursorIfHandedOff({
      db: input.db,
      puuid: input.puuid,
      job: existing,
      requestedAt,
    });
    await input.db.initialMatchHistoryImport.update({
      where: { puuid: input.puuid },
      data: { requestedAt },
    });
    return;
  }

  if (existing.phase === "failed") {
    await installSharedCursorIfHandedOff({
      db: input.db,
      puuid: input.puuid,
      job: existing,
      requestedAt,
    });
    await input.db.initialMatchHistoryImport.update({
      where: { puuid: input.puuid },
      data: {
        region: input.region,
        phase: resolveFailedResumePhase(existing),
        requestedAt,
        nextAttemptAt: requestedAt,
        completedAt: null,
        attemptCount: 0,
        errorCode: null,
      },
    });
    return;
  }

  if (
    existing.phase === "complete" &&
    wasImportedRecently(existing, requestedAt)
  ) {
    const resumedPhase = resolveRecentCompleteResumePhase(existing);
    await installSharedCursorIfHandedOff({
      db: input.db,
      puuid: input.puuid,
      job: existing,
      requestedAt,
    });
    await input.db.initialMatchHistoryImport.update({
      where: { puuid: input.puuid },
      data: {
        phase: resumedPhase,
        requestedAt,
        nextAttemptAt: requestedAt,
        completedAt: null,
        attemptCount: 0,
        errorCode: null,
      },
    });
    return;
  }

  await input.db.initialMatchHistoryImport.update({
    where: { puuid: input.puuid },
    data: {
      region: input.region,
      phase: "queued",
      matchIdsJson: null,
      snapshotAt: null,
      nextMatchIndex: 0,
      newestMatchId: null,
      newestMatchTime: null,
      cursorHandedOffAt: null,
      attemptCount: 0,
      nextAttemptAt: requestedAt,
      errorCode: null,
      requestedAt,
      completedAt: null,
      lastImportedAt: null,
    },
  });
}
