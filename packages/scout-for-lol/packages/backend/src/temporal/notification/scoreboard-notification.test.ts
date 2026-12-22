import { beforeEach, expect, test, vi } from "vitest";
import {
  DiscordGuildIdSchema,
  PlayerConfigEntrySchema,
  RiotMatchIdSchema,
} from "@scout-for-lol/data";
import { createGuildTrackedRoster } from "#src/database/tenancy/scope.ts";
import { parseEndOfGameResult } from "#src/scout-client/canonical/end-of-game-result.ts";
import fixture from "#src/scout-client/canonical/testdata/classic-end-of-game.json";
import { buildScoreboardReport } from "#src/league/tasks/postmatch/scoreboard-report.ts";

const io = vi.hoisted(() => ({
  snapshot: vi.fn(),
  roster: vi.fn(),
  attach: vi.fn(),
  format: vi.fn(() => "Frozen Classic report"),
  fullReport: vi.fn(),
}));
vi.mock("#src/evidence/report-scoreboard.ts", () => ({
  readReportScoreboard: io.snapshot,
}));
vi.mock("#src/database/player-accounts.ts", () => ({
  getGuildTrackedRoster: io.roster,
}));
vi.mock("#src/league/tasks/postmatch/match-report-generator.ts", () => ({
  prepareMatchReport: io.fullReport,
  attachPreparedMatchReport: io.attach,
  formatGameCompletionMessage: io.format,
}));
vi.mock("#src/temporal/match/match-context.ts", () => ({
  resolveGuildObservedMatchContext: () => {
    throw new Error("Full match is unavailable");
  },
}));
const { preparePostmatchNotification } =
  await import("./postmatch-notification.ts");
const observer = "scoreboard-observer".padEnd(78, "x");
const matchId = RiotMatchIdSchema.parse("NA1_123456789");
const guildId = DiscordGuildIdSchema.parse("100000000000000088");
const result = parseEndOfGameResult({
  matchId,
  payload: fixture,
  context: {
    gameData: {
      gameId: 123_456_789,
      queue: { id: 4310, type: "JADE_RANKED_SOLO_5x5", gameMode: "JADE" },
    },
  },
  observer,
  sourceId: "scoreboard",
});
if (result === null) throw new Error("Valid terminal fixture must normalize");
const player = PlayerConfigEntrySchema.parse({
  alias: "Scoreboard Scout",
  league: { leagueAccount: { puuid: observer, region: "AMERICA_NORTH" } },
});
const roster = createGuildTrackedRoster(guildId, [player]);
beforeEach(() => {
  vi.clearAllMocks();
  io.snapshot.mockResolvedValue({
    version: 1,
    result,
    trackedPuuids: [observer],
  });
  io.roster.mockResolvedValue(roster);
});

test("report capability requires each displayed loadout and both sides", () => {
  if (result === null) throw new Error("Fixture must parse");
  const report = buildScoreboardReport(result, roster);
  expect(report?.teams.blue).toHaveLength(5);
  expect(report?.teams.red).toHaveLength(5);
  expect(report?.players).toHaveLength(1);
  expect(
    buildScoreboardReport(
      {
        ...result,
        participants: result.participants.map((candidate) => ({
          ...candidate,
          items: undefined,
        })),
      },
      roster,
    ),
  ).toBeNull();
});

test("a frozen scoreboard prepares its report without creating an attachment", async () => {
  const prepared = await preparePostmatchNotification(matchId, guildId);
  expect(prepared).toMatchObject({
    content: "Frozen Classic report",
    components: "none",
    model: {
      queueType: "classic",
      durationInSeconds: 2213,
    },
  });
  expect(io.format).toHaveBeenCalledWith(["Scoreboard Scout"], "classic");
  expect(io.fullReport).not.toHaveBeenCalled();
  expect(io.attach).not.toHaveBeenCalled();
});
