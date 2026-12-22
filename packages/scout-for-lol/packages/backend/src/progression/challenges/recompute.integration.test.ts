import { DiscordGuildIdSchema } from "@scout-for-lol/domain/identity/discord.ts";
import { RiotMatchIdSchema } from "@scout-for-lol/domain/identity/brands.ts";
import { afterAll, beforeEach, describe, expect, test, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { ChallengeContractV1Schema } from "@scout-for-lol/data";
import { createAuthorizedGuildScope } from "#src/database/tenancy/scope.ts";
import { resetChallengeTestTables } from "#src/testing/progression/challenge-fixtures.ts";
import {
  createTestDatabase,
  dropTestDatabase,
  testDatabaseModule,
} from "#src/testing/test-database.ts";
import {
  testAccountId,
  testGuildId,
  testPuuid,
} from "#src/testing/test-ids.ts";

const lakeDir = await mkdtemp(
  path.join(tmpdir(), "scout-challenge-recompute-"),
);
const OWNER_ID = testAccountId("799");
const GUILD_ID = testGuildId("799");
const { prisma: db, dbPath } = createTestDatabase("challenge-recompute-duckdb");
vi.mock("#src/database/index.ts", async () => await testDatabaseModule(db));

const { resetTestLake, writeTestLake } =
  await import("#src/testing/report-lake/test-report-lake.ts");
const { publishChallengeDraft } =
  await import("#src/progression/challenges/catalog.ts");
const { getChallengeRun, startChallengeRun } =
  await import("#src/progression/challenges/run-store.ts");
const { recomputeChallengeRun, recomputeChallengeRunPage } =
  await import("#src/progression/challenges/recompute.ts");

async function setupRun(targetWins: number) {
  const player = await db.player.create({
    data: {
      alias: "Recompute Player",
      discordId: OWNER_ID,
      serverId: GUILD_ID,
      creatorDiscordId: OWNER_ID,
      createdTime: new Date(),
      updatedTime: new Date(),
      accounts: {
        create: [
          {
            alias: "Main",
            puuid: testPuuid("recompute-main"),
            region: "AMERICA_NORTH",
            serverId: GUILD_ID,
            creatorDiscordId: OWNER_ID,
            createdTime: new Date(),
            updatedTime: new Date(),
          },
        ],
      },
    },
    include: { accounts: true },
  });
  const account = player.accounts[0];
  if (account === undefined) throw new Error("Missing test account");

  const contract = ChallengeContractV1Schema.parse({
    version: 1,
    evaluatorVersion: "challenge-evaluator-1",
    title: "Two wins in DuckDB",
    summary: "Win two ranked games.",
    explanation: ["Count completed wins."],
    matchPredicate: { kind: "result", result: "win" },
    progressGoal: { kind: "count", target: targetWins },
  });
  const draft = await db.challengeDraft.create({
    data: {
      ownerDiscordId: OWNER_ID,
      contractJson: JSON.stringify(contract),
      previewJson: JSON.stringify({ previewed: true }),
      previewedAt: new Date(),
      expiresAt: new Date(Date.now() + 60_000),
    },
  });
  const template = await publishChallengeDraft(db, {
    ownerDiscordId: OWNER_ID,
    draftId: draft.id,
  });
  const started = await startChallengeRun(db, {
    scope: createAuthorizedGuildScope(OWNER_ID, [GUILD_ID]),
    templateId: template.templateId,
    templateVersionId: template.id,
    accountIds: [account.id],
    mode: { kind: "import", startAt: new Date("2026-08-01T00:00:00.000Z") },
    stage: "beta",
  });
  return { account, runId: started.runId, revision: started.revision };
}

beforeEach(async () => {
  await resetTestLake(lakeDir);
  await db.matchEvidenceAdmission.deleteMany();
  await resetChallengeTestTables(db, {
    discordId: OWNER_ID,
    discordUsername: "recompute-owner",
  });
});

afterAll(async () => {
  await dropTestDatabase(db, dbPath);
  await rm(lakeDir, { recursive: true, force: true });
});

describe("recomputeChallengeRun direct DuckDB evaluation", () => {
  test("evaluates a run directly in DuckDB and writes zero rows to dormant tables", async () => {
    const { account, runId, revision } = await setupRun(2);
    const m1 = RiotMatchIdSchema.parse("NA1_9910000001");
    const m2 = RiotMatchIdSchema.parse("NA1_9910000002");
    const m3 = RiotMatchIdSchema.parse("NA1_9910000003");

    await db.matchEvidenceAdmission.createMany({
      data: [m1, m2, m3].map((riotMatchId) => ({
        riotMatchId,
        policy: "FULL",
        reason: "legacy-live",
        firstDiscoveredAt: new Date("2026-08-20T12:00:00Z"),
        completedAt: new Date("2026-08-20T12:00:00Z"),
      })),
    });

    await writeTestLake(lakeDir, {
      serverId: DiscordGuildIdSchema.parse(GUILD_ID),
      matchFacts: [
        {
          playerId: 1,
          playerAlias: "Recompute Player",
          matchId: m1,
          puuid: account.puuid,
          queue: "solo",
          win: true,
          surrendered: false,
          kills: 7,
          deaths: 2,
          assists: 5,
          gameCreationAt: new Date("2026-08-20T10:00:00.000Z"),
        },
        {
          playerId: 1,
          playerAlias: "Recompute Player",
          matchId: m2,
          puuid: account.puuid,
          queue: "solo",
          win: false,
          surrendered: false,
          kills: 2,
          deaths: 6,
          assists: 3,
          gameCreationAt: new Date("2026-08-20T11:00:00.000Z"),
        },
        {
          playerId: 1,
          playerAlias: "Recompute Player",
          matchId: m3,
          puuid: account.puuid,
          queue: "solo",
          win: true,
          surrendered: false,
          kills: 11,
          deaths: 1,
          assists: 9,
          gameCreationAt: new Date("2026-08-20T12:00:00.000Z"),
        },
      ],
    });

    const result = await recomputeChallengeRun(
      { stage: "beta", runId, revision, pagesProcessed: 0 },
      { lakeDir },
    );

    expect(result).toEqual({ evaluatedMatches: 3 });

    const visible = await getChallengeRun(db, runId);
    expect(visible.status).toBe("completed");
    expect(visible.recomputing).toBe(false);
    expect(visible.currentSnapshot).toMatchObject({
      revision: 1,
      progress: {
        kind: "scalar",
        reducer: "count",
        current: 2,
        target: 2,
        completed: true,
      },
      coverage: {
        evaluatedMatchCount: 3,
        missingTimelineEvidence: 0,
      },
    });
    expect(visible.revisions[0]).toMatchObject({
      revision: 1,
      state: "ready",
    });

    // Active pointer cleared on completion; dormant tables remain untouched.
    expect(await db.challengeActiveRun.count({ where: { runId } })).toBe(0);
    expect(await db.challengeRunEvidence.count()).toBe(0);
    expect(await db.challengeRunCursor.count()).toBe(0);
    expect(await db.challengeRunMatchTrigger.count()).toBe(0);
  });

  test("marks a superseded revision stale without overwriting current state", async () => {
    const { runId } = await setupRun(5);
    await db.challengeRun.update({
      where: { id: runId },
      data: { evaluationRevision: 2 },
    });

    const result = await recomputeChallengeRun(
      { stage: "beta", runId, revision: 1, pagesProcessed: 0 },
      { lakeDir },
    );

    expect(result).toEqual({ evaluatedMatches: 0 });
    expect(
      await db.challengeRunRevision.findUniqueOrThrow({
        where: { runId_revision: { runId, revision: 1 } },
      }),
    ).toMatchObject({ revisionState: "stale" });
    expect(await db.challengeRunSnapshot.count({ where: { runId } })).toBe(0);
    expect(await db.challengeRunEvidence.count()).toBe(0);
    expect(await db.challengeRunCursor.count()).toBe(0);
  });

  test("legacy recomputeChallengeRunPage wrapper completes in one call without dormant writes", async () => {
    const { runId, revision } = await setupRun(3);
    await db.challengeRun.update({
      where: { id: runId },
      data: { evaluationRevision: 2 },
    });

    const page = await recomputeChallengeRunPage({
      stage: "beta",
      runId,
      revision,
      pagesProcessed: 0,
    });

    expect(page).toEqual({ complete: true, evaluatedMatches: 0 });
    expect(await db.challengeRunEvidence.count()).toBe(0);
    expect(await db.challengeRunCursor.count()).toBe(0);
    expect(await db.challengeRunMatchTrigger.count()).toBe(0);
  });
});
