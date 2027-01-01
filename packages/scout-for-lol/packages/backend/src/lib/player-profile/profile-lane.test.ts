import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  deriveTestLaneResults,
  testLaneResultRow,
} from "#src/testing/report-lake/test-lane-results.ts";
import {
  readProfileLane,
  tallyProfileLane,
} from "#src/lib/player-profile/profile-lane.ts";
import { withLakePage } from "#src/reports/duckdb/consumer/pages/lake-page.ts";
import { readLaneResultsOnPage } from "#src/reports/duckdb/consumer/pages/lane-results-page-reads.ts";
import { laneStanding } from "#src/reports/lanes/ahead-at-15.ts";
import {
  VIEWER_MAIN,
  groupGames,
  matchId,
  writeLobbies,
} from "#src/testing/consumer-champion-group.ts";
import { testGuildId, testPuuid } from "#src/testing/test-ids.ts";

const main = testPuuid("lane-main");
const alt = testPuuid("lane-alt");

describe("tallyProfileLane", () => {
  test("is ahead of the games that have a checkpoint, and leaves out games under 15 minutes", () => {
    expect(
      tallyProfileLane([
        testLaneResultRow({ matchId: 1, puuid: main, goldDiff: 400 }),
        testLaneResultRow({ matchId: 2, puuid: alt, goldDiff: -10 }),
        testLaneResultRow({ matchId: 3, puuid: main, goldDiff: 0 }),
        testLaneResultRow({ matchId: 4, puuid: main, goldDiff: null }),
      ]),
    ).toEqual({ games: 3, ahead: 1 });
  });

  test("counts a match once when two accounts were in it", () => {
    expect(
      tallyProfileLane([
        testLaneResultRow({ matchId: 1, puuid: main, goldDiff: 400 }),
        testLaneResultRow({ matchId: 1, puuid: alt, goldDiff: -400 }),
      ]),
    ).toEqual({ games: 1, ahead: 1 });
  });

  test("no rows is no games", () => {
    expect(tallyProfileLane([])).toEqual({ games: 0, ahead: 0 });
  });
});

describe("readProfileLane", () => {
  let lakeDir = "";
  beforeAll(async () => {
    lakeDir = await mkdtemp(path.join(tmpdir(), "profile-lane-"));
    await writeLobbies(
      lakeDir,
      { guildId: testGuildId("1"), otherGuildId: testGuildId("2") },
      groupGames(),
    );
    await deriveTestLaneResults(lakeDir);
  });
  afterAll(async () => {
    await rm(lakeDir, { recursive: true, force: true });
  });

  const read = async (puuids: (typeof VIEWER_MAIN)[], ids: number[]) =>
    await withLakePage(
      lakeDir,
      async (page) =>
        await readProfileLane(page, {
          puuids,
          matchIds: ids.map((id) => matchId(id)),
        }),
    );

  test("reads the lane games it is asked for", async () => {
    expect(await read([VIEWER_MAIN], [1])).toEqual({
      status: "available",
      games: 1,
      ahead: 1,
    });
  });

  test("no games, or no accounts, is no lane games", async () => {
    const empty = { status: "available", games: 0, ahead: 0 };
    expect(await read([VIEWER_MAIN], [])).toEqual(empty);
    expect(await read([], [1])).toEqual(empty);
  });

  test("refuses a column it does not know, even one the types let through", async () => {
    const column = ["1=1", "champion_id"].join(" OR ");
    await expect(
      withLakePage(
        lakeDir,
        async (page) =>
          await readLaneResultsOnPage(page, {
            anyOf: { puuid: [VIEWER_MAIN] },
            equals: { [column]: 1 },
          }),
      ),
    ).rejects.toThrow("Unknown lane filter column: 1=1 OR champion_id");
  });
});

describe("laneStanding", () => {
  test("a tie is even, not ahead", () => {
    expect(
      [1, 0, -1, null].map((goldDiff) =>
        laneStanding(testLaneResultRow({ matchId: 1, puuid: main, goldDiff })),
      ),
    ).toEqual(["ahead", "even", "behind", null]);
  });
});
