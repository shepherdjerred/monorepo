import { describe, expect, test } from "vitest";
import { deriveTestLaneResults } from "#src/testing/report-lake/test-lane-results.ts";
import { createChampionPageTestEnv } from "#src/testing/consumer-champion-test-env.ts";
import { expectOneLakeSlot } from "#src/testing/consumer-profile-feature-test.ts";
import {
  AHRI,
  RIVER,
  SYNDRA,
  VIEWER_MAIN,
  groupGames,
  lobby,
  mid,
} from "#src/testing/consumer-champion-group.ts";

/**
 * `consumerPlayer.compare.lane`: how often each person was ahead at 15 minutes
 * over the games their recent form covers, inside the page's one lake slot.
 */

const { guildId, lakeDir, profileFeature, caller, seedGroup, writeLobbies } =
  await createChampionPageTestEnv("trpc-consumer-compare-lane");

describe("consumerPlayer.compare lane", () => {
  test("counts ahead of the games with a checkpoint for each person, in one lake slot", async () => {
    profileFeature.enable(guildId);
    const { viewer, river } = await seedGroup();
    await writeLobbies(groupGames());
    await deriveTestLaneResults(lakeDir);

    const compare = await expectOneLakeSlot(
      async () =>
        await caller().consumerPlayer.compare({
          leftPlayerId: viewer.id,
          rightPlayerId: river.id,
        }),
    );
    // The viewer's lane games: 1h mid (ahead), 2h mid on the alt (behind), 6h
    // Jinx bottom (level) and 7h (ended before 15:00, no checkpoint). River's:
    // 3h mid (ahead) and 4h (no timeline, so no checkpoint).
    expect(compare.lane).toEqual({
      status: "available",
      left: { games: 3, ahead: 1 },
      right: { games: 1, ahead: 1 },
    });
  });

  test("counts only the games each person's own recent form covers", async () => {
    profileFeature.enable(guildId);
    const { viewer, river } = await seedGroup();
    // The viewer plays 21 games at 6000 against 5000, every one ahead; the
    // oldest falls outside their 20-game form. River played the newest one
    // (a game the viewer is not in) and nothing else.
    await writeLobbies([
      ...Array.from({ length: 21 }, (_, index) =>
        lobby({
          n: 100 + index,
          hoursAgo: 10 + index,
          winner: 100,
          seats: [
            mid(VIEWER_MAIN, 100, AHRI, 6000),
            mid(null, 200, SYNDRA, 5000),
          ],
        }),
      ),
      lobby({
        n: 200,
        hoursAgo: 1,
        winner: 200,
        seats: [mid(null, 100, SYNDRA, 6000), mid(RIVER, 200, AHRI, 5000)],
      }),
    ]);
    await deriveTestLaneResults(lakeDir);

    const compare = await caller().consumerPlayer.compare({
      leftPlayerId: viewer.id,
      rightPlayerId: river.id,
    });
    expect(compare.left.form?.games).toBe(20);
    expect(compare.lane).toEqual({
      status: "available",
      left: { games: 20, ahead: 20 },
      right: { games: 1, ahead: 0 },
    });
  });

  test("is available and empty when nobody has a lane game in the window", async () => {
    profileFeature.enable(guildId);
    const { viewer, river } = await seedGroup();
    await writeLobbies([
      lobby({
        n: 300,
        hoursAgo: 1,
        winner: 100,
        timeline: "none",
        seats: [
          mid(VIEWER_MAIN, 100, AHRI, 5000),
          mid(RIVER, 200, SYNDRA, 5000),
        ],
      }),
    ]);
    await deriveTestLaneResults(lakeDir);

    const compare = await caller().consumerPlayer.compare({
      leftPlayerId: viewer.id,
      rightPlayerId: river.id,
    });
    expect(compare.lane).toEqual({
      status: "available",
      left: { games: 0, ahead: 0 },
      right: { games: 0, ahead: 0 },
    });
  });

  test("is available and empty when neither person has a recorded game", async () => {
    profileFeature.enable(guildId);
    const { viewer, river } = await seedGroup();
    // The lake has lane results, but only for people nobody follows.
    await writeLobbies([
      lobby({
        n: 310,
        hoursAgo: 1,
        winner: 100,
        seats: [mid(null, 100, AHRI, 5000), mid(null, 200, SYNDRA, 5000)],
      }),
    ]);
    await deriveTestLaneResults(lakeDir);

    const compare = await caller().consumerPlayer.compare({
      leftPlayerId: viewer.id,
      rightPlayerId: river.id,
    });
    expect(compare.left.form?.games ?? 0).toBe(0);
    expect(compare.right.form?.games ?? 0).toBe(0);
    expect(compare.lane).toEqual({
      status: "available",
      left: { games: 0, ahead: 0 },
      right: { games: 0, ahead: 0 },
    });
  });

  test("is unavailable, not zero, while the lake holds no lane_results files", async () => {
    profileFeature.enable(guildId);
    const { viewer, river } = await seedGroup();
    await writeLobbies(groupGames());

    const compare = await expectOneLakeSlot(
      async () =>
        await caller().consumerPlayer.compare({
          leftPlayerId: viewer.id,
          rightPlayerId: river.id,
        }),
    );
    expect(compare.lane).toEqual({ status: "unavailable" });
    // The rest of the page is unaffected.
    expect(compare.left.form?.games).toBeGreaterThan(0);
  });

  test("is unavailable when the current build derived no lane rows", async () => {
    profileFeature.enable(guildId);
    const { viewer, river } = await seedGroup();
    await writeLobbies(groupGames());
    await deriveTestLaneResults(lakeDir, { derive: false });

    const compare = await caller().consumerPlayer.compare({
      leftPlayerId: viewer.id,
      rightPlayerId: river.id,
    });
    expect(compare.lane).toEqual({ status: "unavailable" });
  });
});
