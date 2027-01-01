import { DiscordGuildIdSchema } from "@scout-for-lol/domain/identity/discord.ts";
import type { LeaguePuuid } from "@scout-for-lol/domain/identity/league-account.ts";
import {
  RiotMatchIdSchema,
  type RiotMatchId,
} from "@scout-for-lol/domain/identity/brands.ts";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type {
  TimelineCoverageLakeRow,
  TimelineEventParticipantLakeRow,
  TimelineEventLakeRow,
  TimelineParticipantFrameLakeRow,
} from "@scout-for-lol/data";
import {
  fetchFullMatch,
  fetchTimelineCoverage,
  fetchTimelineEventPage,
  fetchTimelineFramePage,
  fetchTimelineCheckpointFrames,
} from "#src/reports/duckdb/consumer/profile-lake-reads.ts";
import { fetchChampionComparisons } from "#src/reports/duckdb/consumer/profile-champion-comparison.ts";
import { fetchMatchLoadoutRows } from "#src/reports/duckdb/consumer/match-loadout-lake-reads.ts";
import { fetchMatchSupport } from "#src/reports/duckdb/community/match-support.ts";
import {
  resetTestLake,
  writeTestLake,
} from "#src/testing/report-lake/test-report-lake.ts";
import { testPuuid } from "#src/testing/test-ids.ts";

const lakeDir = await mkdtemp(path.join(tmpdir(), "scout-consumer-lake-"));
const playerOne = testPuuid("comparison-one");
const playerTwo = testPuuid("comparison-two");
const matchId = RiotMatchIdSchema.parse("NA1_9100000010");

function event(options: {
  id: string;
  timestamp: number;
  type: string;
  participantId?: number;
  goldGain?: number;
}): TimelineEventLakeRow {
  return {
    event_id: options.id,
    match_id: matchId,
    month: "2026-08",
    observed_at: "2026-08-20 12:30:00.000",
    frame_index: Math.floor(options.timestamp / 60_000),
    event_index: options.timestamp,
    frame_timestamp_ms: options.timestamp,
    event_timestamp_ms: options.timestamp,
    event_type: options.type,
    participant_id: options.participantId ?? null,
    killer_id: null,
    victim_id: null,
    creator_id: null,
    team_id: null,
    killer_team_id: null,
    item_id: null,
    after_id: null,
    before_id: null,
    skill_slot: null,
    level: null,
    bounty: null,
    shutdown_bounty: null,
    kill_streak_length: null,
    gold_gain: options.goldGain ?? null,
    position_x: null,
    position_y: null,
    ward_type: null,
    building_type: null,
    lane_type: null,
    tower_type: null,
    monster_type: null,
    monster_sub_type: null,
    level_up_type: null,
    winning_team_id: null,
    real_timestamp_ms: null,
  };
}

function frame(options: {
  index: number;
  timestamp: number;
  participantId: number;
  puuid: LeaguePuuid;
  matchId?: RiotMatchId;
}): TimelineParticipantFrameLakeRow {
  return {
    match_id: options.matchId ?? matchId,
    month: "2026-08",
    observed_at: "2026-08-20 12:30:00.000",
    frame_index: options.index,
    frame_timestamp_ms: options.timestamp,
    participant_id: options.participantId,
    puuid: options.puuid,
    position_x: 100,
    position_y: 200,
    current_gold: 300,
    total_gold: 1000 + options.timestamp,
    gold_per_second: 20,
    minions_killed: 10,
    jungle_minions_killed: 2,
    level: 3,
    xp: 500 + options.timestamp,
    time_enemy_spent_controlled: 1.5,
    ability_haste: 0,
    ability_power: 0,
    armor: 30,
    attack_damage: 60,
    attack_speed: 0.7,
    health: 700,
    health_max: 800,
    magic_resist: 30,
    movement_speed: 340,
    power: 300,
    power_max: 400,
    total_damage_done: 2000,
    total_damage_done_to_champions: 300,
    total_damage_taken: 250,
  };
}

function eventParticipant(options: {
  eventId: string;
  participantId: number;
  role: TimelineEventParticipantLakeRow["role"];
}): TimelineEventParticipantLakeRow {
  return {
    event_id: options.eventId,
    match_id: matchId,
    month: "2026-08",
    observed_at: "2026-08-20 12:30:00.000",
    participant_id: options.participantId,
    puuid: options.participantId === 1 ? playerOne : playerTwo,
    role: options.role,
    role_index: 0,
  };
}

async function checkpointStamps(id: string): Promise<number[]> {
  const frames = await fetchTimelineCheckpointFrames({
    matchId: RiotMatchIdSchema.parse(id),
    checkpointMs: 900_000,
    lakeDir,
  });
  return frames.map((row) => row.frame_timestamp_ms);
}

/** Frame stamps for the 15:00 checkpoint cases; Riot stamps frames just after the minute. */
const checkpointMatchFrames: Record<string, number[]> = {
  NA1_9100000021: [840_217, 900_000, 960_100],
  NA1_9100000022: [840_217, 900_303, 960_411],
  NA1_9100000023: [840_217, 960_411, 1_020_500],
  NA1_9100000024: [780_190, 840_217, 870_000],
};

const coverage: TimelineCoverageLakeRow = {
  match_id: matchId,
  month: "2026-08",
  observed_at: "2026-08-20 12:30:00.000",
  coverage_state: "complete",
  data_version: "2",
  frame_interval_ms: 60_000,
  frame_count: 2,
  event_count: 3,
  participant_count: 2,
  first_frame_timestamp_ms: 60_000,
  last_frame_timestamp_ms: 900_023,
};

beforeAll(async () => {
  await resetTestLake(lakeDir);
  const created = new Date("2026-08-20T12:00:00.000Z");
  await writeTestLake(lakeDir, {
    serverId: DiscordGuildIdSchema.parse("100000000000000041"),
    matchFacts: Array.from({ length: 22 }, (_, index) => ({
      playerId: 1,
      playerAlias: "One",
      matchId:
        index === 0
          ? matchId
          : RiotMatchIdSchema.parse(`NA1_81001${index.toString()}`),
      puuid: playerOne,
      queue: index === 21 ? null : index % 2 === 0 ? "solo" : "flex",
      win: index % 2 === 0,
      surrendered: false,
      kills: 4,
      deaths: 2,
      assists: 6,
      championId: 22,
      championName: "Ashe",
      ...(index === 0
        ? {
            items: [1056, 3006, 3047, 6653, 3157, 3364, 3340],
            scoutQlLoadout: {
              summoner1_id: 12,
              summoner2_id: 4,
              perk0: 8112,
              stat_perk_flex: 5002,
            },
          }
        : {}),
      gameCreationAt: new Date(created.getTime() - index * 60_000),
    })),
    untrackedMatchFacts: [
      {
        playerId: 2,
        playerAlias: "Two",
        matchId: matchId,
        puuid: playerTwo,
        queue: "solo",
        win: false,
        surrendered: false,
        kills: 2,
        deaths: 4,
        assists: 3,
        teamId: 200,
        championId: 86,
        championName: "Garen",
        gameCreationAt: created,
      },
    ],
    timelineEvents: [
      event({ id: "late", timestamp: 180_000, type: "CHAMPION_KILL" }),
      event({
        id: "early",
        timestamp: 60_000,
        type: "ITEM_PURCHASED",
        participantId: 1,
      }),
      event({
        id: "unknown",
        timestamp: 120_000,
        type: "RIFT_HERALD_DANCE",
        goldGain: 17,
      }),
    ],
    timelineEventParticipants: [
      eventParticipant({ eventId: "early", participantId: 1, role: "subject" }),
      eventParticipant({
        eventId: "unknown",
        participantId: 1,
        role: "assist",
      }),
    ],
    timelineFrames: [
      frame({
        index: 15,
        timestamp: 900_023,
        participantId: 2,
        puuid: playerTwo,
      }),
      frame({
        index: 0,
        timestamp: 60_000,
        participantId: 1,
        puuid: playerOne,
      }),
      ...Object.entries(checkpointMatchFrames).flatMap(([id, stamps]) =>
        stamps.map((timestamp) =>
          frame({
            index: Math.floor(timestamp / 60_000),
            timestamp,
            participantId: 1,
            puuid: playerOne,
            matchId: RiotMatchIdSchema.parse(id),
          }),
        ),
      ),
    ],
    timelineCoverage: [coverage],
  });
});

afterAll(async () => {
  await rm(lakeDir, { recursive: true, force: true });
});

describe("consumer profile lake reads", () => {
  test("applies multi-queue and newest-N champion scopes without excluding null from all games", async () => {
    const lastTwenty = await fetchChampionComparisons({
      championId: 22,
      entries: [{ entryKey: "one", puuids: [playerOne] }],
      games: 20,
      queues: ["solo", "flex"],
      lakeDir,
    });
    expect(lastTwenty[0]?.games).toBe(20);

    const all = await fetchChampionComparisons({
      championId: 22,
      entries: [{ entryKey: "one", puuids: [playerOne] }],
      games: "all",
      lakeDir,
    });
    expect(all[0]?.games).toBe(22);
  });

  test("returns the complete stored scoreboard", async () => {
    const rows = await fetchFullMatch({ matchId: matchId, lakeDir });
    expect(rows.map((row) => row.champion_name)).toEqual(["Ashe", "Garen"]);
    expect(rows[0]).toMatchObject({
      item0: 1056,
      item6: 3340,
      summoner_spell_1_id: 4,
      primary_rune_0_id: 8005,
    });
  });

  test("aborts post-query lake reads when their caller stops", async () => {
    const controller = new AbortController();
    controller.abort();

    const options = { matchId, lakeDir, abortSignal: controller.signal };
    const reads = [
      () =>
        fetchMatchSupport({
          matchIds: [matchId],
          lakeDir,
          abortSignal: controller.signal,
        }),
      () => fetchTimelineCoverage(options),
      () => fetchTimelineEventPage({ ...options, offset: 0, limit: 2 }),
    ];
    for (const read of reads) {
      await expect(read()).rejects.toMatchObject({ name: "AbortError" });
    }
  });

  test("reads the seven final items, spells, and rune selections for a match", async () => {
    const rows = await fetchMatchLoadoutRows({ matchId: matchId, lakeDir });
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      puuid: playerOne,
      participant_id: 1,
      champion_name: "Ashe",
      item0: 1056,
      item5: 3364,
      item6: 3340,
      summoner1_id: 12,
      summoner2_id: 4,
      perk0: 8112,
      stat_perk_flex: 5002,
    });
  });

  test("keeps chronological event and frame pages, filters, and unknown event fields", async () => {
    expect(
      await fetchTimelineCoverage({ matchId: matchId, lakeDir }),
    ).toMatchObject({
      event_count: 3,
      frame_count: 2,
    });
    const events = await fetchTimelineEventPage({
      matchId: matchId,
      offset: 0,
      limit: 2,
      lakeDir,
    });
    expect(events.map((row) => row.event_id)).toEqual(["early", "unknown"]);
    expect(events[1]).toMatchObject({
      event_type: "RIFT_HERALD_DANCE",
      gold_gain: 17,
    });
    const laterEvents = await fetchTimelineEventPage({
      matchId: matchId,
      offset: 2,
      limit: 2,
      lakeDir,
    });
    expect(laterEvents.map((row) => row.event_id)).toEqual(["late"]);
    const filtered = await fetchTimelineEventPage({
      matchId: matchId,
      offset: 0,
      limit: 100,
      participantIds: [1],
      lakeDir,
    });
    expect(filtered.map((row) => row.event_id)).toEqual(["early", "unknown"]);
    const frames = await fetchTimelineFramePage({
      matchId: matchId,
      offset: 0,
      limit: 1,
      lakeDir,
    });
    expect(frames.map((row) => row.participant_id)).toEqual([1]);
    const laterFrames = await fetchTimelineFramePage({
      matchId: matchId,
      offset: 1,
      limit: 1,
      lakeDir,
    });
    expect(laterFrames.map((row) => row.participant_id)).toEqual([2]);
  });

  const everything = { matchId: matchId, offset: 0, limit: 100, lakeDir };

  test("reads every event and frame when no filter is given", async () => {
    expect(await fetchTimelineEventPage(everything)).toHaveLength(3);
    expect(await fetchTimelineFramePage(everything)).toHaveLength(2);
  });

  test.each([
    [
      "event participants",
      () => fetchTimelineEventPage({ ...everything, participantIds: [] }),
    ],
    [
      "event types",
      () => fetchTimelineEventPage({ ...everything, eventTypes: [] }),
    ],
    [
      "frame participants",
      () => fetchTimelineFramePage({ ...everything, participantIds: [] }),
    ],
  ])("reads nothing for an empty list of %s", async (_name, read) => {
    expect(await read()).toEqual([]);
  });

  describe("15:00 checkpoint frames", () => {
    test("reads a frame stamped exactly on the checkpoint", async () => {
      expect(await checkpointStamps("NA1_9100000021")).toEqual([900_000]);
    });

    test("reads the frame stamped just after the checkpoint, not the 14:00 frame", async () => {
      expect(await checkpointStamps("NA1_9100000022")).toEqual([900_303]);
    });

    test("has no checkpoint when the 15:00 frame is missing, even with later frames", async () => {
      expect(await checkpointStamps("NA1_9100000023")).toEqual([]);
    });

    test("has no checkpoint when the game ended at 14:30", async () => {
      expect(await checkpointStamps("NA1_9100000024")).toEqual([]);
    });
  });

  test("returns null when Scout never retained timeline coverage", async () => {
    expect(
      await fetchTimelineCoverage({
        matchId: RiotMatchIdSchema.parse("NA1_9100000000"),
        lakeDir,
      }),
    ).toBeNull();
  });
});
