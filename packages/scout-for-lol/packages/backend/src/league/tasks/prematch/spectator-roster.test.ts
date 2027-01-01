import { expect, test } from "vitest";
import {
  RawCurrentGameInfoSchema,
  type RawCurrentGameInfo,
} from "@scout-for-lol/data";
import {
  isStartedCustomRosterFinal,
  rosterIsAsCompleteAsItWillGet,
} from "./spectator-roster.ts";

function participant(index: number) {
  return {
    championId: 100 + index,
    puuid: `puuid-${index.toString()}`,
    teamId: index % 2 === 0 ? 100 : 200,
    riotId: `Player${index.toString()}#NA1`,
    spell1Id: 4,
    spell2Id: 14,
    lastSelectedSkinIndex: 0,
    bot: false,
    profileIconId: 1,
  };
}

function game(options: {
  participantCount: number;
  gameLength: number;
  gameMode?: string;
  gameType?: string;
  gameQueueConfigId?: number;
}): RawCurrentGameInfo {
  return RawCurrentGameInfoSchema.parse({
    gameId: 5_647_246_019,
    gameStartTime: 0,
    gameMode: options.gameMode ?? "CLASSIC",
    mapId: 11,
    gameType: options.gameType ?? "CUSTOM_GAME",
    gameQueueConfigId: options.gameQueueConfigId ?? 0,
    gameLength: options.gameLength,
    platformId: "NA1",
    participants: Array.from({ length: options.participantCount }, (_, index) =>
      participant(index),
    ),
    bannedChampions: [],
  });
}

test("the boundary is the moment play starts", () => {
  expect(
    rosterIsAsCompleteAsItWillGet(
      game({ participantCount: 4, gameLength: -1 }),
    ),
  ).toBe(false);
  expect(
    rosterIsAsCompleteAsItWillGet(game({ participantCount: 4, gameLength: 0 })),
  ).toBe(true);
});

test("a started 1v1 or 2v2 custom is its whole roster", () => {
  // Duels and small customs are short by design; once play starts, Riot has
  // listed everyone it ever will.
  expect(
    isStartedCustomRosterFinal(game({ participantCount: 2, gameLength: 30 })),
  ).toBe(true);
  expect(
    isStartedCustomRosterFinal(game({ participantCount: 4, gameLength: 30 })),
  ).toBe(true);
});

test("a custom still loading is not yet final, however small", () => {
  expect(
    isStartedCustomRosterFinal(game({ participantCount: 4, gameLength: -15 })),
  ).toBe(false);
});

test("a custom with nobody listed on one side is not final", () => {
  // One human against bots: Riot lists only the human, so the other side is
  // empty and only the local client can supply it.
  expect(
    isStartedCustomRosterFinal(game({ participantCount: 1, gameLength: 30 })),
  ).toBe(false);
});

test("a short matchmade game is never treated as a final custom", () => {
  expect(
    isStartedCustomRosterFinal(
      game({
        participantCount: 4,
        gameLength: 30,
        gameType: "MATCHED_GAME",
        gameQueueConfigId: 420,
      }),
    ),
  ).toBe(false);
});
