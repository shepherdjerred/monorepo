import { describe, expect, test } from "vitest";
import { RawMatchSchema, type RawMatch } from "@scout-for-lol/data";
import { RiotMatchIdSchema } from "@scout-for-lol/domain/identity/brands.ts";
import type { LeaguePuuid } from "@scout-for-lol/domain/identity/league-account.ts";
import { createHallIntegrationHarness } from "#src/testing/progression/hall-fixtures.ts";
import { loadRawMatchFixture } from "#src/testing/report-lake/raw-capture-fixtures.ts";
import {
  testAccountId,
  testChannelId,
  testGuildId,
  testPuuid,
} from "#src/testing/test-ids.ts";

const GUILD = testGuildId("4800");
const CHANNEL = testChannelId("4801");
const ACTOR = testAccountId("4800");
const ALICE = testPuuid("hall-evaluate-alice");
const BOB = testPuuid("hall-evaluate-bob");
const TRACKING_STARTED = new Date("2026-09-01T00:00:00.000Z");
const GAME_END = Date.parse("2026-09-19T09:30:00.000Z");
const FIXTURE = await loadRawMatchFixture();

const {
  prisma,
  io,
  evaluateHallMatch,
  writeMatchStagingFile,
  recordObservation,
  rebuildHall,
} = await createHallIntegrationHarness({
  dbName: "scout-hall-evaluate-match",
  lakeDirPrefix: "scout-hall-lake-",
  guildId: GUILD,
  actorDiscordId: ACTOR,
  channelId: CHANNEL,
  enabledQueueFamilies: ["ranked_sr"],
  enabledRecords: ["kills", "assists"],
  players: [
    { alias: "Alice", puuid: ALICE, createdTime: TRACKING_STARTED },
    { alias: "Bob", puuid: BOB, createdTime: TRACKING_STARTED },
  ],
});

const { listIntentsForMatch } =
  await import("#src/database/durable/intent-repository.ts");
const { listStagingFiles } = await import("#src/report-lake/staging.ts");
const { planMatchFanOut } = await import("#src/temporal/match/match-reads.ts");
const { hallRecordBreakAnnouncementCodec } =
  await import("#src/temporal/notification/announcement-codecs.ts");

type Score = readonly [puuid: LeaguePuuid, kills: number, assists: number];

let seq = 0;

function rankedMatch(scores: readonly Score[], gameEndAt?: number): RawMatch {
  seq += 1;
  const gameId = 4_800_000_000 + seq;
  const matchId = RiotMatchIdSchema.parse(`NA1_${String(gameId)}`);
  const gameEndTimestamp = gameEndAt ?? GAME_END + seq * 60_000;
  const gameStartTimestamp = gameEndTimestamp - 1_800_000;
  const participants = FIXTURE.info.participants.map((participant, index) => {
    const score = scores[index];
    if (score === undefined) return participant;
    const [puuid, kills, assists] = score;
    return {
      ...participant,
      puuid,
      kills,
      assists,
      gameEndedInEarlySurrender: false,
      teamEarlySurrendered: false,
    };
  });
  return RawMatchSchema.parse({
    metadata: {
      ...FIXTURE.metadata,
      matchId,
      participants: participants.map((participant) => participant.puuid),
    },
    info: {
      ...FIXTURE.info,
      gameId,
      gameCreation: gameStartTimestamp,
      gameStartTimestamp,
      gameEndTimestamp,
      gameDuration: 1800,
      queueId: 420,
      gameMode: "CLASSIC",
      gameType: "MATCHED_GAME",
      endOfGameResult: "GameComplete",
      participants,
    },
  });
}

async function evaluateObserved(
  match: RawMatch,
  deliveryMode?: "live" | "silent-backfill",
): Promise<void> {
  await recordObservation(match, deliveryMode);
  await evaluateHallMatch(match);
}

async function stageHistory(match: RawMatch): Promise<void> {
  await recordObservation(match);
  expect(await writeMatchStagingFile(io.lakeDir, match)).toBe(true);
}

async function hallRecordsFor(match: RawMatch) {
  const [intent] = await listIntentsForMatch(prisma, {
    matchId: match.metadata.matchId,
  });
  const announcement = intent?.intent.announcement;
  if (announcement === undefined) throw new Error("Expected a Hall intent");
  expect(announcement.version).toBe(2);
  return hallRecordBreakAnnouncementCodec.parse(announcement).records;
}

function rank(value: number, ...players: string[]) {
  return {
    value,
    holders: players.map((playerAlias) =>
      expect.objectContaining({ playerAlias }),
    ),
  };
}

describe("Hall evaluation and announcement fan-out", () => {
  test("uses canonical stats before lake staging and groups every broken record", async () => {
    await evaluateObserved(rankedMatch([[ALICE, 20, 20]]));
    const live = rankedMatch([
      [ALICE, 30, 24],
      [BOB, 25, 36],
    ]);
    await evaluateObserved(live);
    const matchId = live.metadata.matchId;

    expect(await listStagingFiles(io.lakeDir, "matches")).toEqual([]);
    expect(await planMatchFanOut({ riotMatchId: matchId })).toMatchObject({
      notificationIntentKeys: [`hall-record-break:${matchId}:${GUILD}`],
    });
    expect(
      await prisma.matchNotificationIntent.findMany({
        where: { riotMatchId: matchId },
      }),
    ).toMatchObject([
      { kind: "hall-record-break", targetId: CHANNEL, state: "pending" },
    ]);

    const records = await hallRecordsFor(live);
    expect(records).toHaveLength(2);
    expect(records).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          recordId: "kills",
          previous: rank(20, "Alice"),
          standings: [rank(30, "Alice"), rank(25, "Bob"), rank(20, "Alice")],
        }),
        expect.objectContaining({
          recordId: "assists",
          previous: rank(20, "Alice"),
          standings: [rank(36, "Bob"), rank(24, "Alice"), rank(20, "Alice")],
        }),
      ]),
    );
  });

  test("updates first scores, ties, lower ranks and silent backfill without alerts", async () => {
    await evaluateObserved(rankedMatch([[ALICE, 20, 20]]));
    await evaluateObserved(rankedMatch([[BOB, 20, 20]]));
    await evaluateObserved(rankedMatch([[ALICE, 18, 18]]));
    expect(await prisma.matchNotificationIntent.count()).toBe(0);

    const kills = await prisma.hallRecordCell.findFirstOrThrow({
      where: { recordId: "kills" },
    });
    expect(kills.currentValue).toBe(20);
    expect(JSON.parse(kills.holdersJson)).toEqual(
      rank(20, "Alice", "Bob").holders,
    );

    await evaluateObserved(rankedMatch([[ALICE, 40, 40]]), "silent-backfill");
    expect(
      await prisma.hallRecordCell.findUniqueOrThrow({
        where: { id: kills.id },
      }),
    ).toMatchObject({ currentValue: 40 });
    expect(await prisma.matchNotificationIntent.count()).toBe(0);
  });

  test("serializes simultaneous matches and never mints a second intent on retry", async () => {
    await evaluateObserved(rankedMatch([[ALICE, 20, 20]]));
    const first = rankedMatch([[ALICE, 30, 30]]);
    const second = rankedMatch([[BOB, 30, 30]]);
    await Promise.all([recordObservation(first), recordObservation(second)]);
    await Promise.all([evaluateHallMatch(first), evaluateHallMatch(second)]);
    await evaluateHallMatch(first);
    await evaluateHallMatch(second);

    const intents = await prisma.matchNotificationIntent.findMany();
    expect(intents).toHaveLength(1);
    expect([first.metadata.matchId, second.metadata.matchId]).toContain(
      intents[0]?.riotMatchId,
    );
    const kills = await prisma.hallRecordCell.findFirstOrThrow({
      where: { recordId: "kills" },
    });
    expect(kills.currentValue).toBe(30);
    expect(JSON.parse(kills.holdersJson)).toEqual(
      expect.arrayContaining(rank(30, "Alice", "Bob").holders),
    );
  });

  test("seeds a legacy Hall from earlier history and agrees with a baseline rebuild", async () => {
    // A value from the old Hall is still authoritative even if its match rows
    // have not reached this lake. The historical best and runner-up are staged.
    const prior = rankedMatch([[ALICE, 20, 20]], GAME_END - 180_000);
    await evaluateObserved(prior);
    await prisma.hallRecordCell.updateMany({ data: { rankingsJson: null } });
    await stageHistory(rankedMatch([[ALICE, 23, 23]], GAME_END - 120_000));
    await stageHistory(rankedMatch([[BOB, 18, 18]], GAME_END - 60_000));

    const live = rankedMatch([[BOB, 30, 30]], GAME_END);
    // Even when the incoming match is in the lake, initialization must not
    // consume it. The future score must not become the previous record either.
    await stageHistory(live);
    await stageHistory(rankedMatch([[ALICE, 40, 40]], GAME_END + 60_000));
    await evaluateHallMatch(live);

    const records = await hallRecordsFor(live);
    expect(records.find((record) => record.recordId === "kills")).toMatchObject(
      {
        previous: rank(23, "Alice"),
        standings: [rank(30, "Bob"), rank(23, "Alice"), rank(20, "Alice")],
      },
    );

    await rebuildHall();
    const next = rankedMatch([[BOB, 45, 45]], GAME_END + 120_000);
    await evaluateObserved(next);
    const nextRecords = await hallRecordsFor(next);
    expect(
      nextRecords.find((record) => record.recordId === "kills"),
    ).toMatchObject({
      previous: rank(40, "Alice"),
      standings: [rank(45, "Bob"), rank(40, "Alice"), rank(30, "Bob")],
    });
  });
});
