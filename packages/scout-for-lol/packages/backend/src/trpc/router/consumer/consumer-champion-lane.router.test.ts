import { describe, expect, test } from "vitest";
import { deriveTestLaneResults } from "#src/testing/report-lake/test-lane-results.ts";
import { createChampionPageTestEnv } from "#src/testing/consumer-champion-test-env.ts";
import { expectOneLakeSlot } from "#src/testing/consumer-profile-feature-test.ts";
import {
  AHRI,
  SYNDRA,
  VIEWER_MAIN,
  groupGames,
  lobby,
  mid,
} from "#src/testing/consumer-champion-group.ts";

/**
 * `consumerChampion.compare` `ahead15`: how often each player was ahead at 15
 * minutes on the champion, over the games their record counts, on the page's
 * one lake slot.
 */

const { guildId, lakeDir, profileFeature, caller, seedGroup, writeLobbies } =
  await createChampionPageTestEnv("trpc-consumer-champion-lane");

const SMALL = {
  championId: AHRI.id,
  games: "all",
  cohort: "small_sample",
} as const;

describe("consumerChampion.compare ahead15", () => {
  test("counts ahead of the games with a checkpoint, per player, in one lake slot", async () => {
    profileFeature.enable(guildId);
    await seedGroup();
    await writeLobbies(groupGames());
    await deriveTestLaneResults(lakeDir);

    const result = await expectOneLakeSlot(
      async () => await caller().consumerChampion.compare(SMALL),
    );
    const byAlias = new Map(result.rows.map((row) => [row.alias, row]));
    // Northstar (two accounts): 1h ahead, 2h behind, 7h ended before 15:00.
    expect(byAlias.get("Northstar")).toMatchObject({
      games: 3,
      ahead15: { games: 2, ahead: 1 },
    });
    // RiverQuartz: 3h ahead, 4h has no timeline.
    expect(byAlias.get("RiverQuartz")).toMatchObject({
      games: 2,
      ahead15: { games: 1, ahead: 1 },
    });
    // TidalWren: one top lane game, ahead.
    expect(byAlias.get("TidalWren")).toMatchObject({
      games: 1,
      ahead15: { games: 1, ahead: 1 },
    });
  });

  test("counts only the games in the newest-N window the record counts", async () => {
    profileFeature.enable(guildId);
    await seedGroup();
    // Three Ahri games, newest first: behind, level, ahead.
    await writeLobbies([
      lobby({
        n: 1,
        hoursAgo: 1,
        winner: 200,
        seats: [
          mid(VIEWER_MAIN, 100, AHRI, 4000),
          mid(null, 200, SYNDRA, 5000),
        ],
      }),
      lobby({
        n: 2,
        hoursAgo: 2,
        winner: 100,
        seats: [
          mid(VIEWER_MAIN, 100, AHRI, 5000),
          mid(null, 200, SYNDRA, 5000),
        ],
      }),
      lobby({
        n: 3,
        hoursAgo: 3,
        winner: 100,
        seats: [
          mid(VIEWER_MAIN, 100, AHRI, 7000),
          mid(null, 200, SYNDRA, 5000),
        ],
      }),
    ]);
    await deriveTestLaneResults(lakeDir);

    const result = await caller().consumerChampion.compare({
      ...SMALL,
      games: 20,
    });
    expect(result.rows[0]).toMatchObject({
      games: 3,
      ahead15: { games: 3, ahead: 1 },
    });
  });

  test("is null, not zero, while the lake holds no lane_results files", async () => {
    profileFeature.enable(guildId);
    await seedGroup();
    await writeLobbies(groupGames());

    const result = await expectOneLakeSlot(
      async () => await caller().consumerChampion.compare(SMALL),
    );
    expect(result.rows.length).toBeGreaterThan(0);
    expect(result.rows.map((row) => row.ahead15)).toEqual(
      result.rows.map(() => null),
    );
  });

  test("is null when the current build derived no lane rows", async () => {
    profileFeature.enable(guildId);
    await seedGroup();
    await writeLobbies(groupGames());
    await deriveTestLaneResults(lakeDir, { derive: false });

    const result = await caller().consumerChampion.compare(SMALL);
    expect(result.rows.map((row) => row.ahead15)).toEqual(
      result.rows.map(() => null),
    );
  });

  test("is zero games, not null, for a player with no lane game on the champion", async () => {
    profileFeature.enable(guildId);
    await seedGroup();
    await writeLobbies([
      lobby({
        n: 1,
        hoursAgo: 1,
        winner: 100,
        timeline: "none",
        seats: [
          mid(VIEWER_MAIN, 100, AHRI, 5000),
          mid(null, 200, SYNDRA, 5000),
        ],
      }),
    ]);
    await deriveTestLaneResults(lakeDir);

    const result = await caller().consumerChampion.compare(SMALL);
    expect(result.rows[0]?.ahead15).toEqual({ games: 0, ahead: 0 });
  });
});

describe("consumerChampion.compare playerId", () => {
  test("returns that player's row whatever their cohort", async () => {
    profileFeature.enable(guildId);
    const { river } = await seedGroup();
    await writeLobbies(groupGames());
    await deriveTestLaneResults(lakeDir);

    // River has two Ahri games: below the qualifying floor, so the default
    // cohort lists nobody for the page, but the one player's row still comes.
    const page = await caller().consumerChampion.compare({
      championId: AHRI.id,
      games: "all",
    });
    expect(page.rows).toEqual([]);
    const one = await caller().consumerChampion.compare({
      championId: AHRI.id,
      games: "all",
      playerId: river.id,
    });
    expect(one.rows).toHaveLength(1);
    expect(one.rows[0]).toMatchObject({
      playerId: river.id,
      alias: "RiverQuartz",
      games: 2,
      wins: 1,
      ahead15: { games: 1, ahead: 1 },
    });
  });

  test("has no row for a player outside the viewer's scope", async () => {
    profileFeature.enable(guildId);
    const { viewerElsewhere } = await seedGroup();
    await writeLobbies(groupGames());
    await deriveTestLaneResults(lakeDir);

    const one = await caller().consumerChampion.compare({
      championId: AHRI.id,
      games: "all",
      playerId: viewerElsewhere.id,
    });
    expect(one.rows).toEqual([]);
  });
});
