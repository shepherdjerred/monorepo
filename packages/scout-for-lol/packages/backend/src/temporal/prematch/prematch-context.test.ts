import { LeaguePuuidSchema } from "@scout-for-lol/domain/identity/league-account.ts";
import { describe, expect, test } from "vitest";
import type { RawCurrentGameInfo } from "@scout-for-lol/data";
import { prematchRosterCompletion } from "#src/evidence/prematch-roster.ts";

function gameWith(overrides: {
  participants: number;
  gameQueueConfigId?: number;
  gameMode?: string;
  gameType?: string;
  gameLength?: number;
}): RawCurrentGameInfo {
  return {
    gameId: 9101,
    gameStartTime: 0,
    gameMode: overrides.gameMode ?? "CLASSIC",
    mapId: 11,
    gameType: overrides.gameType ?? "MATCHED_GAME",
    gameQueueConfigId: overrides.gameQueueConfigId ?? 420,
    gameLength: overrides.gameLength ?? -20,
    platformId: "NA1",
    participants: Array.from(
      { length: overrides.participants },
      (_, index) => ({
        puuid: "p".repeat(78),
        teamId: index % 2 === 0 ? 100 : 200,
        spell1Id: 4,
        spell2Id: 14,
        championId: 1,
        profileIconId: 1,
        riotId: "player#NA1",
        bot: false,
        lastSelectedSkinIndex: 0,
        gameCustomizationObjects: [],
        perks: { perkIds: [], perkStyle: 0, perkSubStyle: 0 },
      }),
    ),
    bannedChampions: [],
  };
}

describe("prematchRosterCompletion of a short or special roster", () => {
  test("defers a lobby that has not finished loading in", async () => {
    // Riot surfaces a game during its pre-game countdown with only the players
    // who have loaded. Capturing it would claim the per-game Workflow ID with
    // a snapshot missing tracked players, and every later poll would be
    // deduplicated against that.
    expect(
      await prematchRosterCompletion(
        gameWith({ participants: 4 }),
        LeaguePuuidSchema.parse("p".repeat(78)),
      ),
    ).toBeNull();
  });

  test("still defers a 2v2 custom while it is loading", async () => {
    expect(
      await prematchRosterCompletion(
        gameWith({
          participants: 4,
          gameType: "CUSTOM_GAME",
          gameQueueConfigId: 0,
          gameLength: -10,
        }),
        LeaguePuuidSchema.parse("p".repeat(78)),
      ),
    ).toBeNull();
  });

  test("takes an Arena lobby, whose roster is never ten", async () => {
    // Arena is 16 or 18 players and has its own schema. Measuring it against
    // ten would defer every Arena game forever, so it would never be
    // announced at all.
    expect(
      await prematchRosterCompletion(
        gameWith({
          participants: 16,
          gameQueueConfigId: 1700,
          gameMode: "CHERRY",
        }),
        LeaguePuuidSchema.parse("p".repeat(78)),
      ),
    ).toBe("listed");
  });
});

describe("prematchRosterCompletion", () => {
  test("names a full roster as listed", async () => {
    await expect(
      prematchRosterCompletion(
        gameWith({ participants: 10 }),
        LeaguePuuidSchema.parse("p".repeat(78)),
      ),
    ).resolves.toBe("listed");
  });

  test("names a started short custom as final in its own right", async () => {
    await expect(
      prematchRosterCompletion(
        gameWith({
          participants: 2,
          gameType: "CUSTOM_GAME",
          gameQueueConfigId: 0,
          gameLength: 12,
        }),
        LeaguePuuidSchema.parse("p".repeat(78)),
      ),
    ).resolves.toBe("custom_roster_final");
  });
});
