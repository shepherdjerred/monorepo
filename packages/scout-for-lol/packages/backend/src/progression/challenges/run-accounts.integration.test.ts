import { afterAll, beforeEach, expect, test } from "vitest";
import {
  AccountIdSchema,
  ChallengeContractV1Schema,
  OwnAccountRefSchema,
  type LeaguePuuid,
  type SelectableAccountId,
} from "@scout-for-lol/data";
import {
  challengeMatchNeedsTimeline,
  challengeRunIdsForMatch,
} from "#src/progression/challenges/postmatch.ts";
import { getChallengeRun } from "#src/progression/challenges/run-store.ts";
import { resetChallengeTestTables } from "#src/testing/progression/challenge-fixtures.ts";
import {
  createTestDatabase,
  dropTestDatabase,
} from "#src/testing/test-database.ts";
import {
  testAccountId,
  testPuuid,
  testScoutUserId,
} from "#src/testing/test-ids.ts";

const { prisma: db, dbPath } = createTestDatabase("challenge-run-accounts");
const OWNER_DISCORD_ID = testAccountId("722");
const OWNER_ID = testScoutUserId(OWNER_DISCORD_ID);
const SERVER_PUUID = testPuuid("run-accounts-server");
const OWN_PUUID = testPuuid("run-accounts-own");

const CONTRACT = JSON.stringify(
  ChallengeContractV1Schema.parse({
    version: 1,
    evaluatorVersion: "challenge-evaluator-1",
    title: "Two wins",
    summary: "Win twice",
    explanation: ["Count completed wins."],
    matchPredicate: { kind: "result", result: "win" },
    progressGoal: { kind: "count", target: 2 },
  }),
);

async function storeActiveRun(
  accountId: SelectableAccountId,
  puuid: LeaguePuuid,
): Promise<string> {
  const template = await db.challengeTemplate.create({
    data: {
      authorDiscordId: OWNER_ID,
      versions: {
        create: {
          version: 1,
          title: "Two wins",
          summary: "Win twice",
          contractJson: CONTRACT,
          authorDiscordId: OWNER_ID,
        },
      },
    },
    include: { versions: true },
  });
  const [version] = template.versions;
  if (version === undefined) throw new Error("The template has a version");
  const run = await db.challengeRun.create({
    data: {
      ownerId: OWNER_ID,
      templateId: template.id,
      templateVersionId: version.id,
      originalStartAt: new Date(),
      frozenContractJson: CONTRACT,
      runState: "active",
      revisions: {
        create: {
          revision: 1,
          selectedAccountsJson: JSON.stringify([
            { accountId, puuid, alias: "Main" },
          ]),
          workflowId: `run-accounts-${puuid}`,
        },
      },
    },
  });
  await db.challengeActiveRun.create({
    data: { ownerId: OWNER_ID, templateId: template.id, runId: run.id },
  });
  return run.id;
}

beforeEach(async () => {
  await resetChallengeTestTables(db, {
    discordId: OWNER_DISCORD_ID,
    discordUsername: "owner",
  });
});
afterAll(async () => {
  await dropTestDatabase(db, dbPath);
});

test("a finished match finds runs on a server's account and on a person's own", async () => {
  const ownId = OwnAccountRefSchema.parse(`own_${"a1".repeat(16)}`);
  const serverRun = await storeActiveRun(
    AccountIdSchema.parse(41),
    SERVER_PUUID,
  );
  const ownRun = await storeActiveRun(ownId, OWN_PUUID);

  // Each lookup reads both runs, so one it could not parse would fail both.
  expect(await challengeRunIdsForMatch([SERVER_PUUID], db)).toEqual(
    new Set([serverRun]),
  );
  expect(await challengeRunIdsForMatch([OWN_PUUID], db)).toEqual(
    new Set([ownRun]),
  );
  expect(await challengeMatchNeedsTimeline([SERVER_PUUID, OWN_PUUID], db)).toBe(
    false,
  );
  const run = await getChallengeRun(db, ownRun);
  expect(run.revisions[0]?.accounts[0]?.accountId).toBe(ownId);
});

test("any other id is still refused", async () => {
  await storeActiveRun(AccountIdSchema.parse(41), SERVER_PUUID);
  await db.challengeRunRevision.updateMany({
    data: {
      selectedAccountsJson: JSON.stringify([
        { accountId: "41", puuid: SERVER_PUUID, alias: "Main" },
      ]),
    },
  });
  await expect(challengeRunIdsForMatch([SERVER_PUUID], db)).rejects.toThrow();
});
