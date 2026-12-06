import { DiscordGuildIdSchema } from "@scout-for-lol/domain/identity/discord.ts";
import {
  RiotMatchIdSchema,
  type RiotMatchId,
} from "@scout-for-lol/domain/identity/brands.ts";
import { afterAll, beforeEach, describe, expect, test, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type {
  TimelineCoverageLakeRow,
  TimelineEventParticipantLakeRow,
} from "@scout-for-lol/data";
import { testEventRow } from "#src/testing/report-lake/test-timeline-rows.ts";
import {
  createTestDatabase,
  dropTestDatabase,
  testDatabaseModule,
} from "#src/testing/test-database.ts";
import { testPuuid } from "#src/testing/test-ids.ts";

const lakeDir = await mkdtemp(path.join(tmpdir(), "scout-contract-runtime-"));
const serverId = DiscordGuildIdSchema.parse("815637401011914312");
const puuid = testPuuid("contract-runtime-player");
const { prisma, dbPath } = createTestDatabase("match-contract-runtime");
vi.mock("#src/database/index.ts", async () => await testDatabaseModule(prisma));

const { timelineStagingFilePath } = await import("#src/report-lake/staging.ts");
const { resetTestLake, writeTestLake } =
  await import("#src/testing/report-lake/test-report-lake.ts");
const { withDuckDBConnection } =
  await import("#src/reports/duckdb/instance.ts");
const { resolveLakeFiles } = await import("#src/reports/duckdb/lake.ts");
const { createChallengeContractLakeRelations } =
  await import("#src/reports/duckdb/contracts/match-contract-runtime.ts");

function baseMatch(
  matchId: RiotMatchId,
  gameCreationAt: Date,
  overrides: Partial<{
    queue: string | null;
    earlySurrendered: boolean;
    gameDurationSeconds: number;
    teamPosition: string;
    placement: number;
    subteamPlacement: number;
  }> = {},
) {
  return {
    playerId: 1,
    playerAlias: "runtime-player",
    matchId,
    puuid,
    queue: overrides.queue === undefined ? "solo" : overrides.queue,
    win: true,
    surrendered: false,
    earlySurrendered: overrides.earlySurrendered ?? false,
    gameDurationSeconds: overrides.gameDurationSeconds ?? 1800,
    kills: 5,
    deaths: 2,
    assists: 7,
    teamPosition: overrides.teamPosition,
    ...(overrides.placement === undefined
      ? {}
      : { placement: overrides.placement }),
    ...(overrides.subteamPlacement === undefined
      ? {}
      : { subteamPlacement: overrides.subteamPlacement }),
    gameCreationAt,
  };
}

function completeCoverage(matchId: string): TimelineCoverageLakeRow {
  return {
    match_id: matchId,
    month: "2026-08",
    observed_at: "2026-08-20 12:30:00.000",
    coverage_state: "complete",
    data_version: "2",
    frame_interval_ms: 60_000,
    frame_count: 2,
    event_count: 1,
    participant_count: 1,
    first_frame_timestamp_ms: 0,
    last_frame_timestamp_ms: 60_000,
  };
}

beforeEach(async () => {
  await resetTestLake(lakeDir);
  await prisma.matchEvidenceAdmission.deleteMany();
});

afterAll(async () => {
  await dropTestDatabase(prisma, dbPath);
  await rm(lakeDir, { recursive: true, force: true });
});

describe("match-contract-runtime", () => {
  test("filters remakes, normalizes role & arena placement, and enforces admission", async () => {
    const admittedSolo = RiotMatchIdSchema.parse("NA1_9500000001");
    const admittedArena = RiotMatchIdSchema.parse("NA1_9500000002");
    const earlyRemake = RiotMatchIdSchema.parse("NA1_9500000003");
    const shortGame = RiotMatchIdSchema.parse("NA1_9500000004");
    const unadmittedMatch = RiotMatchIdSchema.parse("NA1_9500000005");

    await prisma.matchEvidenceAdmission.createMany({
      data: [admittedSolo, admittedArena, earlyRemake, shortGame].map(
        (riotMatchId) => ({
          riotMatchId,
          policy: "FULL",
          reason: "legacy-live",
          firstDiscoveredAt: new Date("2026-08-20T12:00:00Z"),
          completedAt: new Date("2026-08-20T12:00:00Z"),
        }),
      ),
    });

    const killEvent = testEventRow(new Date("2026-08-20T12:30:00.000Z"), {
      match_id: admittedSolo,
      event_id: `${admittedSolo}:1`,
      event_timestamp_ms: 60_000,
      event_type: "CHAMPION_KILL",
      participant_id: 1,
      killer_id: 1,
      victim_id: 2,
      position_x: 100,
      position_y: 200,
      team_id: 100,
      killer_team_id: 100,
    });
    const killParticipant: TimelineEventParticipantLakeRow = {
      match_id: admittedSolo,
      month: "2026-08",
      observed_at: "2026-08-20 12:30:00.000",
      event_id: `${admittedSolo}:1`,
      participant_id: 1,
      puuid,
      role: "killer",
      role_index: 0,
    };

    await writeTestLake(lakeDir, {
      serverId,
      matchFacts: [
        baseMatch(admittedSolo, new Date("2026-08-20T12:00:00.000Z"), {
          teamPosition: "",
          placement: 1,
        }),
        baseMatch(admittedArena, new Date("2026-08-20T13:00:00.000Z"), {
          queue: "arena",
          subteamPlacement: 2,
          placement: 4,
          teamPosition: "UTILITY",
        }),
        baseMatch(earlyRemake, new Date("2026-08-20T14:00:00.000Z"), {
          earlySurrendered: true,
        }),
        baseMatch(shortGame, new Date("2026-08-20T15:00:00.000Z"), {
          gameDurationSeconds: 299,
        }),
        baseMatch(unadmittedMatch, new Date("2026-08-20T16:00:00.000Z")),
      ],
      timelineCoverage: [completeCoverage(admittedSolo)],
      timelineEvents: [killEvent],
      timelineEventParticipants: [killParticipant],
    });

    const files = await resolveLakeFiles(lakeDir);
    const result = await withDuckDBConnection(async (session) => {
      await createChallengeContractLakeRelations(session, {
        files,
        puuids: [puuid],
        startAt: new Date("2026-08-20T00:00:00.000Z"),
        includeTimelineEvents: true,
      });
      const matches = await session.run(
        "SELECT match_id, role, placement, timeline_complete FROM challenge_matches ORDER BY match_id ASC",
      );
      const events = await session.run(
        "SELECT match_id, event_type FROM timeline_events",
      );
      return { matches, events };
    });

    expect(result.matches).toEqual([
      {
        match_id: admittedSolo,
        role: "UNKNOWN",
        placement: null,
        timeline_complete: true,
      },
      {
        match_id: admittedArena,
        role: "UTILITY",
        placement: 2,
        timeline_complete: false,
      },
    ]);
    expect(result.events).toEqual([
      { match_id: admittedSolo, event_type: "CHAMPION_KILL" },
    ]);
  });

  test("rejects malformed timeline_coverage rows with NULL coverage_state", async () => {
    const matchId = RiotMatchIdSchema.parse("NA1_9500000010");
    await prisma.matchEvidenceAdmission.create({
      data: {
        riotMatchId: matchId,
        policy: "FULL",
        reason: "legacy-live",
        firstDiscoveredAt: new Date("2026-08-20T12:00:00Z"),
        completedAt: new Date("2026-08-20T12:00:00Z"),
      },
    });
    await writeTestLake(lakeDir, {
      serverId,
      matchFacts: [baseMatch(matchId, new Date("2026-08-20T12:00:00.000Z"))],
    });
    await Bun.write(
      timelineStagingFilePath(lakeDir, "timeline_coverage", matchId),
      `${JSON.stringify({ ...completeCoverage(matchId), coverage_state: null })}\n`,
    );

    const files = await resolveLakeFiles(lakeDir);
    await expect(
      withDuckDBConnection(async (session) => {
        await createChallengeContractLakeRelations(session, {
          files,
          puuids: [puuid],
          startAt: new Date("2026-08-20T00:00:00.000Z"),
          includeTimelineEvents: false,
        });
      }),
    ).rejects.toThrow(/timeline_complete/u);
  });

  test("handles empty puuid lists cleanly", async () => {
    const files = await resolveLakeFiles(lakeDir);
    const rows = await withDuckDBConnection(async (session) => {
      await createChallengeContractLakeRelations(session, {
        files,
        puuids: [],
        startAt: new Date("2026-08-20T00:00:00.000Z"),
        includeTimelineEvents: true,
      });
      return await session.run("SELECT * FROM challenge_matches");
    });
    expect(rows).toEqual([]);
  });
});
