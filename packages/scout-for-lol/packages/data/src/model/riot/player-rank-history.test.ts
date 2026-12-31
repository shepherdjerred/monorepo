import { LeaguePuuidSchema } from "@scout-for-lol/domain/identity/league-account.ts";
import { describe, expect, test } from "vitest";
import { RankSchema, type Rank } from "#src/model/riot/rank.ts";
import { buildPlayerRankHistory } from "#src/model/riot/player-rank-history.ts";
import { SEASONS } from "#src/seasons.ts";

const MAIN = LeaguePuuidSchema.parse("main-puuid".padEnd(78, "0"));
const SMURF = LeaguePuuidSchema.parse("smurf-puuid".padEnd(78, "0"));

function rank(
  tier: Rank["tier"],
  division: Rank["division"],
  lp: number,
): Rank {
  return RankSchema.parse({
    tier,
    division,
    lp,
    wins: 10,
    losses: 8,
  });
}

const HOUR_MS = 60 * 60 * 1000;
const NOW = new Date("2026-09-20T12:00:00-07:00");
const ACCOUNTS = [
  { puuid: MAIN, label: "Main#NA1" },
  { puuid: SMURF, label: "Smurf#NA1" },
];

describe("buildPlayerRankHistory", () => {
  test("plots current-split rankAfter and summarizes previous splits", () => {
    const history = buildPlayerRankHistory({
      now: NOW,
      accounts: ACCOUNTS.slice(0, 1),
      observations: [
        {
          puuid: MAIN,
          kind: "game",
          queue: "solo",
          at: new Date("2026-05-01T12:00:00-07:00"),
          rank: rank("platinum", 4, 10),
          rankBefore: rank("platinum", 3, 80),
        },
        {
          puuid: MAIN,
          kind: "game",
          queue: "solo",
          at: new Date("2026-08-10T12:00:00-07:00"),
          rank: rank("emerald", 2, 40),
        },
        {
          puuid: MAIN,
          kind: "game",
          queue: "solo",
          at: new Date("2026-09-01T12:00:00-07:00"),
          rank: rank("emerald", 1, 12),
        },
      ],
    });

    expect(history.currentSplit).toMatchObject({
      id: "2026_SEASON_3",
      displayName: "2026 Season 3",
    });
    expect(history.queues.solo.series).toHaveLength(1);
    expect(
      history.queues.solo.series[0]?.points.map((point) => point.rank.lp),
    ).toEqual([40, 12]);
    expect(history.queues.solo.previous).toEqual([
      {
        splitId: "2026_SEASON_2",
        displayName: "2026 Season 2",
        peak: rank("platinum", 4, 10),
        last: rank("platinum", 4, 10),
      },
    ]);
    expect(history.queues.flex.series).toEqual([]);
    expect(history.queues["ranked 5s"].series).toEqual([]);
  });

  test("extends the current split window past the last bundled act end", () => {
    const lastAct = Object.values(SEASONS).reduce((last, act) =>
      act.endDate > last.endDate ? act : last,
    );
    const now = new Date(lastAct.endDate.getTime() + 36 * HOUR_MS);
    const history = buildPlayerRankHistory({
      now,
      accounts: ACCOUNTS.slice(0, 1),
      observations: [
        {
          puuid: MAIN,
          kind: "game",
          queue: "flex",
          at: new Date(now.getTime() - 4 * HOUR_MS),
          rank: rank("gold", 2, 5),
        },
      ],
    });
    expect(history.currentSplit.id).toBe(lastAct.id.replace(/_ACT_\d+$/u, ""));
    expect(history.currentSplit.end.getTime()).toBe(now.getTime());
    expect(history.queues.flex.series[0]?.points).toHaveLength(1);
  });

  test("splits current-split series per account when more than one has points", () => {
    const history = buildPlayerRankHistory({
      now: NOW,
      accounts: ACCOUNTS,
      observations: [
        {
          puuid: MAIN,
          kind: "game",
          queue: "solo",
          at: new Date("2026-08-10T12:00:00-07:00"),
          rank: rank("diamond", 4, 20),
        },
        {
          puuid: SMURF,
          kind: "game",
          queue: "solo",
          at: new Date("2026-08-11T12:00:00-07:00"),
          rank: rank("silver", 1, 50),
        },
      ],
    });
    expect(
      history.queues.solo.series.map((series) => series.accountLabel),
    ).toEqual(["Main#NA1", "Smurf#NA1"]);
  });

  test("keeps a single series when only one of several accounts has current-split points", () => {
    const history = buildPlayerRankHistory({
      now: NOW,
      accounts: ACCOUNTS,
      observations: [
        {
          puuid: MAIN,
          kind: "game",
          queue: "solo",
          at: new Date("2026-08-10T12:00:00-07:00"),
          rank: rank("gold", 1, 0),
        },
        {
          puuid: SMURF,
          kind: "game",
          queue: "solo",
          at: new Date("2026-05-01T12:00:00-07:00"),
          rank: rank("iron", 4, 20),
        },
      ],
    });
    expect(history.queues.solo.series).toHaveLength(1);
    expect(history.queues.solo.series[0]?.accountLabel).toBe("Main#NA1");
  });

  test("buckets timestamps before the first act as Earlier", () => {
    const history = buildPlayerRankHistory({
      now: NOW,
      accounts: ACCOUNTS.slice(0, 1),
      observations: [
        {
          puuid: MAIN,
          kind: "game",
          queue: "ranked 5s",
          at: new Date("2025-07-01T00:00:00-07:00"),
          rank: rank("bronze", 2, 30),
        },
      ],
    });
    expect(history.queues["ranked 5s"].previous).toEqual([
      {
        splitId: "earlier",
        displayName: "Earlier",
        peak: rank("bronze", 2, 30),
        last: rank("bronze", 2, 30),
      },
    ]);
  });

  test("does not treat the previous split's rankBefore as this split's peak", () => {
    const history = buildPlayerRankHistory({
      now: NOW,
      accounts: ACCOUNTS.slice(0, 1),
      observations: [
        {
          puuid: MAIN,
          kind: "game",
          queue: "solo",
          at: new Date("2026-05-01T12:00:00-07:00"),
          rank: rank("gold", 4, 0),
          rankBefore: rank("diamond", 2, 50),
        },
      ],
    });
    expect(history.queues.solo.previous).toEqual([
      {
        splitId: "2026_SEASON_2",
        displayName: "2026 Season 2",
        peak: rank("gold", 4, 0),
        last: rank("gold", 4, 0),
      },
    ]);
  });

  test("throws when an observation is not in the requested account list", () => {
    expect(() =>
      buildPlayerRankHistory({
        now: NOW,
        accounts: ACCOUNTS.slice(0, 1),
        observations: [
          {
            puuid: SMURF,
            kind: "game",
            queue: "solo",
            at: NOW,
            rank: rank("gold", 4, 0),
          },
        ],
      }),
    ).toThrow(/unrequested PUUID/);
  });
});

function played(at: string, observed: Rank, readAt = at) {
  return {
    puuid: MAIN,
    kind: "game" as const,
    queue: "solo" as const,
    at: new Date(at),
    capturedAt: new Date(readAt),
    rank: observed,
  };
}

function acrossTheReset(firstNewRankAt: string, capturedAt: string) {
  const { solo } = buildPlayerRankHistory({
    now: new Date("2027-01-09T12:00Z"),
    accounts: ACCOUNTS.slice(0, 1),
    observations: [
      played("2027-01-05T12:00Z", rank("emerald", 2, 40)),
      played(firstNewRankAt, rank("iron", 4, 0), capturedAt),
      played("2027-01-08T12:00Z", rank("iron", 2, 10)),
    ],
  }).queues;
  return {
    lastYear: solo.previous[0],
    thisYear: solo.series[0]?.points.map((point) => point.rank),
  };
}

describe("a new year's rank reset", () => {
  // Oceania reopens at 01:00 UTC on January 7 and the season starts at 08:00.
  test.each([
    [
      "on a server that reopens before the season starts",
      "2027-01-07T05:00Z",
      "2027-01-07T05:01Z",
    ],
    [
      "while other servers are still to reopen",
      "2027-01-07T09:00Z",
      "2027-01-07T09:01Z",
    ],
    [
      "read late, for a game from before it",
      "2027-01-06T10:00Z",
      "2027-01-08T10:00Z",
    ],
  ])(
    "a first new rank %s is not last year's final one",
    (_name, at, capturedAt) => {
      const emerald = rank("emerald", 2, 40);
      const { lastYear, thisYear } = acrossTheReset(at, capturedAt);
      expect(lastYear).toMatchObject({ peak: emerald, last: emerald });
      expect(thisYear).toEqual([rank("iron", 2, 10)]);
    },
  );
});

describe("rank history point kinds", () => {
  test("marks a point with no game behind it as a snapshot", () => {
    const history = buildPlayerRankHistory({
      now: NOW,
      accounts: ACCOUNTS.slice(0, 1),
      observations: [
        {
          puuid: MAIN,
          kind: "game",
          queue: "solo",
          at: new Date("2026-09-01T12:00:00-07:00"),
          rank: rank("emerald", 2, 40),
        },
        {
          puuid: MAIN,
          kind: "snapshot",
          queue: "solo",
          at: new Date("2026-09-10T12:00:00-07:00"),
          rank: rank("emerald", 2, 52),
        },
      ],
    });
    expect(
      history.queues.solo.series[0]?.points.map((point) => point.kind),
    ).toEqual(["game", "snapshot"]);
  });
});
