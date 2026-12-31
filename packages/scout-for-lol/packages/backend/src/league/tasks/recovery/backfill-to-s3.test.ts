import {
  DiscordGuildIdSchema,
  LeaguePuuidSchema,
  RiotMatchIdSchema,
} from "@scout-for-lol/data";
import { beforeEach, describe, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  callRiotOrUndefined: vi.fn(),
  getPollableRiotAccounts: vi.fn(),
  fetchMatchData: vi.fn(),
  admitMatchEvidence: vi.fn(),
  recordMatchForReportStore: vi.fn(),
}));

vi.mock("#src/league/api/api.ts", () => ({
  riotClient: { match: { list: vi.fn() } },
}));
vi.mock("#src/league/api/riot-call.ts", () => ({
  callRiotOrUndefined: mocks.callRiotOrUndefined,
}));
vi.mock("#src/database/player-accounts.ts", () => ({
  getPollableRiotAccounts: mocks.getPollableRiotAccounts,
}));
vi.mock("#src/league/tasks/postmatch/match-data-fetcher.ts", () => ({
  fetchMatchData: mocks.fetchMatchData,
}));
vi.mock("#src/evidence/admission.ts", () => ({
  admitMatchEvidence: mocks.admitMatchEvidence,
}));
vi.mock("#src/report-store/live-ingest.ts", () => ({
  recordMatchForReportStore: mocks.recordMatchForReportStore,
}));

import {
  backfillMatchesToS3,
  fetchMatchIdsForTimeRange,
} from "#src/league/tasks/recovery/backfill-to-s3.ts";

describe("fetchMatchIdsForTimeRange", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  test("rejects a missing later page when a Dare target requires complete evidence", async () => {
    vi.useFakeTimers();
    const firstPage = Array.from(
      { length: 100 },
      (_, index) => `NA1_${index.toString()}`,
    );
    mocks.callRiotOrUndefined
      .mockResolvedValueOnce(firstPage)
      .mockResolvedValueOnce(undefined);

    const result = fetchMatchIdsForTimeRange({
      puuid: LeaguePuuidSchema.parse("a".repeat(78)),
      region: "AMERICA_NORTH",
      startTimeEpochSeconds: 1,
      endTimeEpochSeconds: 2,
      requireComplete: true,
    });
    const rejection = expect(result).rejects.toThrow(
      "Match-history page 100 is unavailable for required Dare target",
    );

    await vi.advanceTimersByTimeAsync(1000);

    await rejection;
    expect(mocks.callRiotOrUndefined).toHaveBeenCalledTimes(2);
  });

  test("backfillMatchesToS3 resolves region per match without guild aliases", async () => {
    vi.useFakeTimers();
    const naPuuid = LeaguePuuidSchema.parse("a".repeat(78));
    const euwPuuid = LeaguePuuidSchema.parse("b".repeat(78));
    const euwMatchId = RiotMatchIdSchema.parse("EUW1_999111");

    mocks.getPollableRiotAccounts.mockResolvedValue([
      {
        puuid: naPuuid,
        region: "AMERICA_NORTH",
        serverIds: [DiscordGuildIdSchema.parse("111111111111111111")],
        lastMatchTime: undefined,
        lastCheckedAt: undefined,
        lastLiveCheckedAt: undefined,
      },
      {
        puuid: euwPuuid,
        region: "EU_WEST",
        serverIds: [DiscordGuildIdSchema.parse("222222222222222222")],
        lastMatchTime: undefined,
        lastCheckedAt: undefined,
        lastLiveCheckedAt: undefined,
      },
    ]);
    mocks.callRiotOrUndefined
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([euwMatchId]);
    mocks.fetchMatchData.mockResolvedValue({
      metadata: { matchId: euwMatchId, participants: [euwPuuid] },
      info: { gameEndTimestamp: 1_750_001_000_000 },
    });
    mocks.admitMatchEvidence.mockResolvedValue("FULL");
    mocks.recordMatchForReportStore.mockResolvedValue({});

    const promise = backfillMatchesToS3(
      new Date("2026-09-01T00:00:00.000Z"),
      new Date("2026-09-01T02:00:00.000Z"),
    );
    await vi.runAllTimersAsync();
    const result = await promise;

    expect(result.totalMatchesSaved).toBe(1);
    expect(mocks.fetchMatchData).toHaveBeenCalledWith(
      euwMatchId,
      "EU_WEST",
      "return_undefined",
      { priority: "backfill" },
    );
    expect(mocks.recordMatchForReportStore).toHaveBeenCalledWith(
      expect.objectContaining({
        source: "recovery_backfill",
        trackedPlayerAliases: [euwPuuid],
      }),
    );
  });
});
