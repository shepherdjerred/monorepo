import {
  LeaguePuuidSchema,
  RiotMatchIdSchema,
  type Rank,
} from "@scout-for-lol/data";
import { describe, expect, test } from "vitest";
import {
  rankChangeRows,
  type RankHistoryRecord,
} from "#src/report-lake/rank-changes/rank-change-rows.ts";
import { testPuuid } from "#src/testing/test-ids.ts";

const ACCOUNT = LeaguePuuidSchema.parse(testPuuid("rank-change-rows"));
const DAY = 86_400_000;
const START = Date.UTC(2026, 2, 1);

function gold(lp: number, games: number): Rank {
  return { tier: "gold", division: 4, lp, wins: games, losses: 0 };
}

/** A record of the game on `day`, captured then unless `capturedDay` says so. */
function record(
  day: number,
  after: Rank | null,
  extra: {
    capturedDay?: number;
    queue?: string;
    endless?: boolean;
  } = {},
): RankHistoryRecord {
  const capturedDay = extra.capturedDay ?? day;
  return {
    id: capturedDay,
    matchId: RiotMatchIdSchema.parse(`NA1_${day.toString()}`),
    puuid: ACCOUNT,
    queueType: extra.queue ?? "solo",
    rankAfter: after === null ? null : JSON.stringify(after),
    matchGameEndAt: extra.endless === true ? null : new Date(START + day * DAY),
    capturedAt: new Date(START + capturedDay * DAY),
  };
}

function changes(records: RankHistoryRecord[]): [string, number][] {
  return rankChangeRows(records).map((row) => [row.match_id, row.lp_change]);
}

/** A Master-and-above record of the game that ended at `ended`. */
function apex(
  id: number,
  ended: string,
  after: Pick<Rank, "tier" | "lp">,
  captured = ended,
): RankHistoryRecord {
  const rank = { ...after, division: 1, wins: 300 + id, losses: 0 };
  return {
    ...record(id, null),
    rankAfter: JSON.stringify(rank),
    matchGameEndAt: new Date(ended),
    capturedAt: new Date(captured),
  };
}

describe("rankChangeRows", () => {
  test("chains each game to the one before it, whatever order they are read in", () => {
    const records = [
      record(3, gold(35, 12)),
      record(1, gold(10, 10)),
      record(2, gold(30, 11)),
    ];
    expect(rankChangeRows(records)).toEqual([
      { match_id: "NA1_2", puuid: ACCOUNT, queue: "solo", lp_change: 20 },
      { match_id: "NA1_3", puuid: ACCOUNT, queue: "solo", lp_change: 5 },
    ]);
  });

  test("the first record has no change", () => {
    expect(changes([record(1, gold(10, 10))])).toEqual([]);
  });

  test("a rank captured after a later game is passed over", () => {
    // Day 2 was recorded on day 4, so its rank already includes day 3.
    const records = [
      record(1, gold(10, 10)),
      record(3, gold(50, 12)),
      record(2, gold(50, 12), { capturedDay: 4 }),
    ];
    expect(changes(records)).toEqual([["NA1_3", 40]]);
  });

  test("a rank captured after several later games does not count LP twice", () => {
    const records = [
      record(1, gold(10, 10)),
      record(2, gold(70, 13), { capturedDay: 5 }),
      record(3, gold(50, 12)),
      record(4, gold(70, 13)),
      record(6, gold(80, 14)),
    ];
    const rows = changes(records);
    expect(rows).toEqual([
      ["NA1_3", 40],
      ["NA1_4", 20],
      ["NA1_6", 10],
    ]);
    expect(rows.reduce((sum, [, change]) => sum + change, 0)).toBe(80 - 10);
  });

  test("the last game keeps its rank however late it was captured", () => {
    const records = [
      record(1, gold(10, 10)),
      record(2, gold(30, 11), { capturedDay: 9 }),
    ];
    expect(changes(records)).toEqual([["NA1_2", 20]]);
  });

  test("a yearly reset has no change, with as many games as before it", () => {
    // Day 1 is 2 March 2026; day 320 is after the reset of January 2027.
    const records = [
      record(1, { ...gold(40, 6), tier: "emerald" }),
      record(320, { ...gold(0, 6), tier: "silver" }),
      record(321, { ...gold(25, 7), tier: "silver" }),
    ];
    expect(changes(records)).toEqual([["NA1_321", 25]]);
  });

  // Master and above went to Master 0 LP on April 29 2026 at noon local time.
  test("the April 2026 reset is not a loss, though game totals carried on", () => {
    const records = [
      apex(0, "2026-04-29T04:00:00Z", { tier: "grandmaster", lp: 620 }),
      apex(1, "2026-04-29T09:00:00Z", { tier: "grandmaster", lp: 640 }),
      apex(2, "2026-04-29T20:00:00Z", { tier: "master", lp: 30 }),
      apex(3, "2026-04-29T21:00:00Z", { tier: "master", lp: 52 }),
    ];
    expect(changes(records)).toEqual([
      ["NA1_1", 20],
      ["NA1_3", 22],
    ]);
  });

  test("a rank captured after a reset is from after it, whenever its game ended", () => {
    const records = [
      apex(0, "2026-04-29T01:00:00Z", { tier: "grandmaster", lp: 620 }),
      apex(
        1,
        "2026-04-29T02:00:00Z",
        { tier: "master", lp: 0 },
        "2026-04-29T22:00:00Z",
      ),
    ];
    expect(changes(records)).toEqual([]);
  });

  test("a late rank is kept when the later game has none", () => {
    const records = [
      record(1, gold(10, 10)),
      record(2, gold(50, 12), { capturedDay: 4 }),
      { ...record(3, null), id: 3 },
      record(5, gold(60, 13)),
    ];
    expect(changes(records)).toEqual([
      ["NA1_2", 40],
      ["NA1_5", 10],
    ]);
  });

  test("a record with no rank is passed over and its LP lands on the next game", () => {
    const records = [
      record(1, gold(10, 10)),
      record(2, null),
      record(3, gold(55, 12)),
    ];
    expect(changes(records)).toEqual([["NA1_3", 45]]);
  });

  test("a new season starts again, through its unranked placements", () => {
    const records = [
      record(1, { ...gold(90, 200), tier: "emerald" }),
      record(2, null),
      record(3, gold(0, 5)),
      record(4, gold(25, 6)),
    ];
    expect(changes(records)).toEqual([["NA1_4", 25]]);
  });

  test("queues are separate ladders", () => {
    const records = [
      record(1, gold(10, 10)),
      record(2, gold(80, 30), { queue: "flex" }),
      record(3, gold(30, 11)),
      record(4, gold(60, 31), { queue: "flex" }),
    ];
    expect(changes(records)).toEqual([
      ["NA1_3", 20],
      ["NA1_4", -20],
    ]);
  });

  test("a record with no game end is placed by when it was captured", () => {
    const records = [
      record(3, gold(60, 12)),
      record(2, gold(35, 11), { endless: true }),
      record(1, gold(10, 10), { endless: true }),
    ];
    expect(changes(records)).toEqual([
      ["NA1_2", 25],
      ["NA1_3", 25],
    ]);
  });

  test("the changes add up to the last rank minus the first", () => {
    const lps = [10, 31, 12, 55, 90, 71];
    const total = changes(
      lps.map((lp, index) => record(index, gold(lp, 10 + index))),
    ).reduce((sum, [, change]) => sum + change, 0);
    expect(total).toBe(71 - 10);
  });

  test.each(['{"tier":"wood"}', "not json"])(
    "a stored rank of %s fails and names its record",
    (rankAfter) => {
      expect(() => rankChangeRows([{ ...record(7, null), rankAfter }])).toThrow(
        /MatchRankHistory record 7 \(match NA1_\w+\) has an unreadable rankAfter\. To repair it/u,
      );
    },
  );
});
