import { afterAll, beforeEach, describe, expect, test, vi } from "vitest";
import {
  RiotMatchIdSchema,
  RawMatchSchema,
  type RiotMatchId,
  type RawMatch,
} from "@scout-for-lol/data";
import {
  createTestDatabase,
  deleteIfExists,
} from "#src/testing/test-database.ts";
import {
  testAccountId,
  testGuildId,
  testPuuid,
} from "#src/testing/test-ids.ts";
import type { Db } from "#src/database/index.ts";
import { RiotHttpError } from "#src/league/api/client/errors.ts";
import { filterNewMatches } from "#src/league/api/match-history.ts";

const { prisma } = createTestDatabase("initial-history-worker");
const importedPuuid = testPuuid("initial-worker");
const matchIds = Array.from({ length: 20 }, (_, index) =>
  RiotMatchIdSchema.parse(`NA1_${(20 - index).toString()}`),
);
const rawFixture = RawMatchSchema.parse(
  await Bun.file(
    new URL(
      "../model/__tests__/testdata/matches_2025_09_19_NA1_5370986469.json",
      import.meta.url,
    ),
  ).json(),
);

function matchForId(matchId: RiotMatchId) {
  return RawMatchSchema.parse({
    ...rawFixture,
    metadata: { ...rawFixture.metadata, matchId },
  });
}

const fetchInitialMatchIds = vi.fn(() => Promise.resolve(matchIds));
const fetchInitialMatch = vi.fn(
  (input: { matchId: RiotMatchId }): Promise<RawMatch | null> =>
    Promise.resolve(matchForId(input.matchId)),
);
const fetchCurrentRanks = vi.fn(() =>
  Promise.resolve({
    solo: {
      tier: "gold",
      division: 2,
      lp: 61,
      wins: 12,
      losses: 9,
    },
    flex: undefined,
    ranked5s: {
      tier: "platinum",
      division: 3,
      lp: 44,
      wins: 8,
      losses: 5,
    },
  }),
);
const recordMatchForReportStore = vi.fn(() =>
  Promise.resolve({ staged: true, stored: true }),
);

vi.doMock("#src/league/initial-history/riot.ts", () => ({
  INITIAL_HISTORY_MATCH_COUNT: 20,
  fetchInitialMatchIds,
  fetchInitialMatch,
  fetchCurrentRanks,
}));
vi.doMock("#src/report-store/live-ingest.ts", () => ({
  recordMatchForReportStore,
}));

const { getPuuidsBlockedFromLivePolling } =
  await import("#src/league/initial-history/live-polling.ts");
const {
  enqueueInitialMatchHistoryImport,
  initialMatchHistoryImportLockWaiters,
} = await import("#src/league/initial-history/enqueue.ts");
const { processInitialHistoryWorkflowPage } =
  await import("#src/league/initial-history/workflow-page.ts");

const NOW = new Date("2026-08-23T12:00:00.000Z");

/** Run one Workflow page, which spends at most one Riot call before its rank read. */
async function runPage(now = NOW, cursor?: string) {
  return await processInitialHistoryWorkflowPage(
    {
      stage: "dev",
      puuid: importedPuuid,
      pagesProcessed: 0,
      pagesInCurrentRun: 0,
      ...(cursor === undefined ? {} : { cursor }),
    },
    prisma,
    now,
  );
}

/** Page until the import completes, as the Workflow does. */
async function runToCompletion() {
  let cursor: string | undefined;
  let folds = 0;
  for (let page = 0; page < 30; page += 1) {
    const result = await runPage(NOW, cursor);
    if (result.complete) return { folds };
    if (result.nextAction === "fold-lake") folds += 1;
    cursor = result.nextCursor;
  }
  throw new Error("The import did not complete within its page budget");
}

beforeEach(async () => {
  vi.clearAllMocks();
  await deleteIfExists(() => prisma.initialMatchHistoryImport.deleteMany());
  await deleteIfExists(() => prisma.currentRankSnapshot.deleteMany());
  await deleteIfExists(() => prisma.matchRankHistory.deleteMany());
  await deleteIfExists(() => prisma.account.deleteMany());
  await deleteIfExists(() => prisma.player.deleteMany());
});

afterAll(async () => {
  await prisma.$disconnect();
});

/** Another server starts tracking the same Riot account. */
async function trackOnSecondServer(
  requestedAt: Date,
  db: Db = prisma,
): Promise<void> {
  const serverId = testGuildId("4200");
  const creatorDiscordId = testAccountId("5200");
  const times = { createdTime: requestedAt, updatedTime: requestedAt };
  const player = await db.player.create({
    data: {
      alias: "Second server",
      serverId,
      creatorDiscordId,
      ...times,
    },
  });
  await db.account.create({
    data: {
      alias: "Second server",
      puuid: importedPuuid,
      region: "AMERICA_NORTH",
      playerId: player.id,
      serverId,
      creatorDiscordId,
      ...times,
    },
  });
  await enqueueInitialMatchHistoryImport({
    puuid: importedPuuid,
    region: "AMERICA_NORTH",
    db,
    requestedAt,
  });
}

async function createTrackedJob(puuid = importedPuuid): Promise<void> {
  const now = new Date("2026-08-23T12:00:00.000Z");
  const player = await prisma.player.create({
    data: {
      alias: `Player-${puuid}`,
      serverId: testGuildId("4100"),
      creatorDiscordId: testAccountId("5100"),
      createdTime: now,
      updatedTime: now,
    },
  });
  await prisma.account.create({
    data: {
      alias: `Account-${puuid}`,
      puuid,
      region: "AMERICA_NORTH",
      playerId: player.id,
      serverId: testGuildId("4100"),
      creatorDiscordId: testAccountId("5100"),
      createdTime: now,
      updatedTime: now,
    },
  });
  await prisma.initialMatchHistoryImport.create({
    data: {
      puuid,
      region: "AMERICA_NORTH",
      phase: "queued",
      nextAttemptAt: now,
      requestedAt: now,
    },
  });
}

async function verifyConcurrentReenqueueWins(): Promise<void> {
  const initialRequestAt = new Date("2026-08-23T12:00:00.000Z");
  const newRequestAt = new Date("2026-08-23T12:01:00.000Z");
  await prisma.initialMatchHistoryImport.create({
    data: {
      puuid: importedPuuid,
      region: "AMERICA_NORTH",
      phase: "queued",
      nextAttemptAt: initialRequestAt,
      requestedAt: initialRequestAt,
    },
  });
  const transactionReady = Promise.withResolvers<undefined>();
  const releaseTransaction = Promise.withResolvers<undefined>();
  const accountCreation = prisma.$transaction(async (tx) => {
    const player = await tx.player.create({
      data: {
        alias: "Re-added Player",
        serverId: testGuildId("4100"),
        creatorDiscordId: testAccountId("5100"),
        createdTime: newRequestAt,
        updatedTime: newRequestAt,
      },
    });
    await tx.account.create({
      data: {
        alias: "Re-added Account",
        puuid: importedPuuid,
        region: "AMERICA_NORTH",
        playerId: player.id,
        serverId: testGuildId("4100"),
        creatorDiscordId: testAccountId("5100"),
        createdTime: newRequestAt,
        updatedTime: newRequestAt,
      },
    });
    await enqueueInitialMatchHistoryImport({
      puuid: importedPuuid,
      region: "AMERICA_NORTH",
      db: tx,
      requestedAt: newRequestAt,
    });
    transactionReady.resolve(undefined);
    await releaseTransaction.promise;
  });
  await transactionReady.promise;

  const workerPage = runPage(initialRequestAt);
  // The worker must already be blocked on THIS puuid's advisory lock before we
  // commit. A fixed sleep lets a slow claim start after the re-enqueue, so the
  // page legitimately advances the new job to `matches`. So does any wait that
  // can be satisfied by someone else's lock: `pg_locks` is cluster-wide and the
  // suites of this package share one Postgres server, so a count of all
  // contended advisory locks is answered by a neighbouring suite — or another
  // worktree — and this test then races exactly as the sleep did.
  await vi.waitFor(async () => {
    expect(
      await initialMatchHistoryImportLockWaiters(prisma, importedPuuid),
    ).toBeGreaterThan(0);
  }, 10_000);
  releaseTransaction.resolve(undefined);
  await Promise.all([accountCreation, workerPage]);

  await expect(
    prisma.initialMatchHistoryImport.findUniqueOrThrow({
      where: { puuid: importedPuuid },
    }),
  ).resolves.toMatchObject({
    phase: "queued",
    requestedAt: newRequestAt,
    completedAt: null,
    errorCode: null,
  });
  expect(fetchInitialMatchIds).not.toHaveBeenCalled();
  expect(await getPuuidsBlockedFromLivePolling(prisma)).toContain(
    importedPuuid,
  );
}

describe("initial history worker", () => {
  test("imports exactly 20 games and publishes quietly", async () => {
    await createTrackedJob();

    expect(await getPuuidsBlockedFromLivePolling(prisma)).toContain(
      importedPuuid,
    );
    expect(await runToCompletion()).toEqual({ folds: 1 });

    const job = await prisma.initialMatchHistoryImport.findUniqueOrThrow({
      where: { puuid: importedPuuid },
    });
    const account = await prisma.account.findFirstOrThrow({
      where: { puuid: importedPuuid },
    });
    const rank = await prisma.currentRankSnapshot.findUniqueOrThrow({
      where: { puuid: importedPuuid },
    });
    expect(job).toMatchObject({
      phase: "complete",
      nextMatchIndex: 20,
      newestMatchId: matchIds[0],
      cursorHandedOffAt: NOW,
      errorCode: null,
    });
    expect(account.lastProcessedMatchId).toBe(matchIds[0]);
    const completedDuringImport = RiotMatchIdSchema.parse("NA1_21");
    expect(
      filterNewMatches(
        [completedDuringImport, ...matchIds],
        account.lastProcessedMatchId,
      ),
    ).toEqual({ matchIds: [completedDuringImport], gapDetected: false });
    expect(rank.soloRank).toContain('"tier":"gold"');
    expect(rank.flexRank).toBeNull();
    expect(rank.ranked5sRank).toContain('"tier":"platinum"');
    expect(fetchInitialMatchIds).toHaveBeenCalledTimes(1);
    expect(fetchInitialMatch).toHaveBeenCalledTimes(20);
    expect(fetchCurrentRanks).toHaveBeenCalledTimes(1);
    expect(recordMatchForReportStore).toHaveBeenCalledTimes(20);
    expect(await getPuuidsBlockedFromLivePolling(prisma)).not.toContain(
      importedPuuid,
    );

    expect(await prisma.matchRankHistory.count()).toBe(0);
  });

  test("cancels without Riot traffic when no account remains", async () => {
    const now = new Date("2026-08-23T12:00:00.000Z");
    await prisma.initialMatchHistoryImport.create({
      data: {
        puuid: importedPuuid,
        region: "AMERICA_NORTH",
        phase: "queued",
        nextAttemptAt: now,
        requestedAt: now,
      },
    });

    await runPage(now);

    expect(fetchInitialMatchIds).not.toHaveBeenCalled();
    expect(
      await prisma.initialMatchHistoryImport.findUniqueOrThrow({
        where: { puuid: importedPuuid },
      }),
    ).toMatchObject({ phase: "complete", errorCode: "untracked" });
  });

  test("does not overwrite an account creation that re-enqueues the job", async () => {
    await verifyConcurrentReenqueueWins();
  });

  test("completes an empty history and establishes the present as the cursor boundary", async () => {
    fetchInitialMatchIds.mockResolvedValueOnce([]);
    const now = new Date("2026-08-23T12:00:00.000Z");
    await createTrackedJob();

    await runToCompletion();

    const job = await prisma.initialMatchHistoryImport.findUniqueOrThrow({
      where: { puuid: importedPuuid },
    });
    const account = await prisma.account.findFirstOrThrow({
      where: { puuid: importedPuuid },
    });
    expect(job.phase).toBe("complete");
    expect(account.lastProcessedMatchId).toBeNull();
    expect(account.lastCheckedAt).toEqual(now);
    expect(fetchInitialMatch).not.toHaveBeenCalled();
    expect(fetchCurrentRanks).toHaveBeenCalledTimes(1);
  });

  test("imports fewer than 20 available games without padding the snapshot", async () => {
    const shortHistory = matchIds.slice(0, 3);
    fetchInitialMatchIds.mockResolvedValueOnce(shortHistory);
    await createTrackedJob();

    await runToCompletion();

    const job = await prisma.initialMatchHistoryImport.findUniqueOrThrow({
      where: { puuid: importedPuuid },
    });
    expect(job).toMatchObject({
      phase: "complete",
      matchIdsJson: JSON.stringify(shortHistory),
      nextMatchIndex: 3,
    });
    expect(fetchInitialMatch).toHaveBeenCalledTimes(3);
    expect(fetchCurrentRanks).toHaveBeenCalledTimes(1);
  });

  test("checkpoints a permanently missing individual match and continues", async () => {
    fetchInitialMatch.mockResolvedValueOnce(null);
    await createTrackedJob();

    for (let page = 0; page < 5; page += 1) await runPage();

    const job = await prisma.initialMatchHistoryImport.findUniqueOrThrow({
      where: { puuid: importedPuuid },
    });
    expect(job).toMatchObject({ phase: "matches", nextMatchIndex: 4 });
    expect(fetchInitialMatch).toHaveBeenCalledTimes(4);
    expect(recordMatchForReportStore).toHaveBeenCalledTimes(3);
  });
});

describe("initial history worker failure handling", () => {
  test("retries Riot 429s after one minute without consuming another job checkpoint", async () => {
    fetchInitialMatchIds.mockRejectedValueOnce(
      new RiotHttpError({
        status: 429,
        statusText: "Too Many Requests",
        body: null,
        url: "https://riot.test/matches",
        headers: new Headers({ "retry-after": "60" }),
      }),
    );
    const now = new Date("2026-08-23T12:00:00.000Z");
    await createTrackedJob();

    await expect(runPage(now)).rejects.toThrow();

    expect(
      await prisma.initialMatchHistoryImport.findUniqueOrThrow({
        where: { puuid: importedPuuid },
      }),
    ).toMatchObject({
      phase: "queued",
      attemptCount: 1,
      errorCode: "rate_limit",
      nextAttemptAt: new Date("2026-08-23T12:01:00.000Z"),
    });
  });

  test("backs repeated retryable failures off by 1, 5, 15, then 60 minutes", async () => {
    const rateLimitError = new RiotHttpError({
      status: 429,
      statusText: "Too Many Requests",
      body: null,
      url: "https://riot.test/matches",
      headers: new Headers(),
    });
    fetchInitialMatchIds
      .mockRejectedValueOnce(rateLimitError)
      .mockRejectedValueOnce(rateLimitError)
      .mockRejectedValueOnce(rateLimitError)
      .mockRejectedValueOnce(rateLimitError);
    await createTrackedJob();

    const attempts = [
      ["2026-08-23T12:00:00.000Z", "2026-08-23T12:01:00.000Z"],
      ["2026-08-23T12:01:00.000Z", "2026-08-23T12:06:00.000Z"],
      ["2026-08-23T12:06:00.000Z", "2026-08-23T12:21:00.000Z"],
      ["2026-08-23T12:21:00.000Z", "2026-08-23T13:21:00.000Z"],
    ];
    for (const [attemptAt, expectedNextAttemptAt] of attempts) {
      if (attemptAt === undefined || expectedNextAttemptAt === undefined) {
        throw new Error("missing retry schedule fixture");
      }
      await expect(runPage(new Date(attemptAt))).rejects.toThrow();
      const job = await prisma.initialMatchHistoryImport.findUniqueOrThrow({
        where: { puuid: importedPuuid },
      });
      expect(job.nextAttemptAt).toEqual(new Date(expectedNextAttemptAt));
    }
  });

  test("restarts backoff after progress on an earlier page", async () => {
    const upstreamError = new RiotHttpError({
      status: 503,
      statusText: "Service Unavailable",
      body: null,
      url: "https://riot.test/match",
      headers: new Headers(),
    });
    fetchInitialMatch.mockRejectedValueOnce(upstreamError);
    const now = new Date("2026-08-23T12:00:00.000Z");
    await createTrackedJob();
    await prisma.initialMatchHistoryImport.update({
      where: { puuid: importedPuuid },
      data: { attemptCount: 4 },
    });

    await runPage(now);
    await expect(runPage(now)).rejects.toThrow();

    expect(
      await prisma.initialMatchHistoryImport.findUniqueOrThrow({
        where: { puuid: importedPuuid },
      }),
    ).toMatchObject({
      phase: "matches",
      nextMatchIndex: 0,
      attemptCount: 1,
      nextAttemptAt: new Date("2026-08-23T12:01:00.000Z"),
    });
  });

  test("fails loudly on Riot authentication errors", async () => {
    fetchInitialMatchIds.mockRejectedValueOnce(
      new RiotHttpError({
        status: 403,
        statusText: "Forbidden",
        body: null,
        url: "https://riot.test/matches",
        headers: new Headers(),
      }),
    );
    const now = new Date("2026-08-23T12:00:00.000Z");
    await createTrackedJob();

    await expect(runPage(now)).rejects.toThrow();

    expect(
      await prisma.initialMatchHistoryImport.findUniqueOrThrow({
        where: { puuid: importedPuuid },
      }),
    ).toMatchObject({
      phase: "failed",
      errorCode: "authentication",
      completedAt: now,
    });
    expect(await getPuuidsBlockedFromLivePolling(prisma)).toContain(
      importedPuuid,
    );
  });

  test("does not block live polling after a post-handoff terminal failure", async () => {
    const now = new Date("2026-08-23T12:00:00.000Z");
    await createTrackedJob();
    await prisma.initialMatchHistoryImport.update({
      where: { puuid: importedPuuid },
      data: {
        phase: "failed",
        cursorHandedOffAt: now,
        errorCode: "contract",
        completedAt: now,
      },
    });

    expect(await getPuuidsBlockedFromLivePolling(prisma)).not.toContain(
      importedPuuid,
    );
  });
});

describe("initial history lake publish", () => {
  test("an import waiting to publish asks for a fold and stays open", async () => {
    await createTrackedJob();
    await prisma.initialMatchHistoryImport.update({
      where: { puuid: importedPuuid },
      data: { phase: "publish" },
    });

    // No cursor: a new workflow run, after one whose fold failed.
    expect(await runPage()).toMatchObject({
      complete: false,
      nextAction: "fold-lake",
      nextCursor: `lake-folded:${NOW.toISOString()}`,
    });
    expect(
      await prisma.initialMatchHistoryImport.findUniqueOrThrow({
        where: { puuid: importedPuuid },
      }),
    ).toMatchObject({ phase: "publish", completedAt: null });
  });

  test("a second server that adds the account during the fold gets a fold of its own", async () => {
    await createTrackedJob();
    await prisma.initialMatchHistoryImport.update({
      where: { puuid: importedPuuid },
      data: { phase: "publish", lastImportedAt: NOW },
    });
    const first = await runPage();

    // The fold has already copied the tracked accounts when this one commits.
    await trackOnSecondServer(new Date("2026-08-23T12:01:00.000Z"));

    const afterFirstFold = await runPage(NOW, first.nextCursor);
    expect(afterFirstFold).toMatchObject({
      complete: false,
      nextAction: "fold-lake",
    });
    expect(
      await prisma.initialMatchHistoryImport.findUniqueOrThrow({
        where: { puuid: importedPuuid },
      }),
    ).toMatchObject({ phase: "publish", completedAt: null });

    expect(await runPage(NOW, afterFirstFold.nextCursor)).toMatchObject({
      complete: true,
    });
  });

  test("a request that has read the phase as the import completes keeps it open", async () => {
    await createTrackedJob();
    await prisma.initialMatchHistoryImport.update({
      where: { puuid: importedPuuid },
      data: { phase: "publish", lastImportedAt: NOW },
    });
    const fold = await runPage();

    // Hold the request between reading the open import and updating it.
    const requestHasRead = Promise.withResolvers<undefined>();
    const releaseRequest = Promise.withResolvers<undefined>();
    const pausing = prisma.$extends({
      query: {
        initialMatchHistoryImport: {
          async findUnique({ args, query }) {
            const found = await query(args);
            requestHasRead.resolve(undefined);
            await releaseRequest.promise;
            return found;
          },
        },
      },
    });
    const requestedAt = new Date("2026-08-23T12:01:00.000Z");
    const request = pausing.$transaction(async (tx) => {
      await trackOnSecondServer(requestedAt, tx);
    });
    await requestHasRead.promise;

    // Completion either waits for the request's lock or, without it, finishes.
    const completion = runPage(NOW, fold.nextCursor);
    await Promise.race([
      completion,
      vi.waitFor(async () => {
        expect(
          await initialMatchHistoryImportLockWaiters(prisma, importedPuuid),
        ).toBeGreaterThan(0);
      }, 10_000),
    ]);
    releaseRequest.resolve(undefined);
    const [page] = await Promise.all([completion, request]);

    expect(
      await prisma.initialMatchHistoryImport.findUniqueOrThrow({
        where: { puuid: importedPuuid },
      }),
    ).toMatchObject({ phase: "publish", requestedAt, completedAt: null });
    expect(page).toMatchObject({ complete: false });
    expect(await runPage(NOW, page.nextCursor)).toMatchObject({
      nextAction: "fold-lake",
    });
  });

  test("a workflow that was running before the release can still finish", async () => {
    await createTrackedJob();
    await prisma.initialMatchHistoryImport.update({
      where: { puuid: importedPuuid },
      data: { phase: "publish", lastImportedAt: NOW },
    });
    expect(await runPage(NOW, "lake-folded")).toMatchObject({ complete: true });
  });
});

describe("initial history worker storage failures", () => {
  test.each([
    {
      failure: "canonical S3 storage is unavailable",
      result: { staged: true, stored: false },
      errorCode: "storage",
    },
    {
      failure: "immediate lake staging fails",
      result: { staged: false, stored: true },
      errorCode: "staging",
    },
  ])("does not checkpoint when $failure", async ({ result, errorCode }) => {
    recordMatchForReportStore.mockResolvedValueOnce(result);
    await createTrackedJob();

    await runPage();
    await expect(runPage()).rejects.toThrow();

    expect(
      await prisma.initialMatchHistoryImport.findUniqueOrThrow({
        where: { puuid: importedPuuid },
      }),
    ).toMatchObject({
      phase: "matches",
      nextMatchIndex: 0,
      attemptCount: 1,
      errorCode,
    });
  });
});
