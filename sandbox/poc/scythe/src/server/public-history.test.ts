import { expect, test } from "vitest";
import { completedTurns } from "#shared/turn-recaps.ts";
import type { ScytheCommand } from "#engine/types/commands.ts";
import {
  createInitialGameState,
  type CreateGameInput,
} from "#engine/setup/create-game.ts";
import {
  describeHistoryAction,
  publicHistory,
} from "#server/public-history.ts";

const input: CreateGameInput = {
  seed: 17,
  config: {
    playerCount: 2,
    banBrokenCombos: false,
    enableCoinAuction: false,
    allowSimultaneousOverlap: true,
    hotseatMode: false,
  },
  seats: [
    { displayName: "Ada", faction: "rusviet", playerMat: "industrial" },
    { displayName: "Max", faction: "polania", playerMat: "engineering" },
  ],
};

test("a locked combat bid reveals only that the player committed", () => {
  const state = createInitialGameState(input);
  const locations: string[] = [];
  expect(
    describeHistoryAction(
      {
        type: "SUBMIT_COMBAT_BID",
        seatIndex: 0,
        powerDial: 6,
        combatCardIds: [12, 18],
      },
      state,
      state,
      locations,
    ),
  ).toBe("locked a combat bid");
  expect(locations).toEqual([]);
});

test("older stored command rows produce public history without raw commands or deltas", () => {
  const [event] = publicHistory(input, [
    {
      seq: 1,
      createdAt: "2026-12-02T00:00:00Z",
      rolledBack: true,
      commandJson: { type: "CHOOSE_SECTION", seatIndex: 0, sectionIndex: 0 },
    },
  ]);
  expect(event).toMatchObject({
    actor: "Ada",
    rolledBack: true,
    turnOwner: "Ada",
    round: 1,
  });
  expect(event).not.toHaveProperty("commandJson");
  expect(event).not.toHaveProperty("deltasJson");
});

test("recaps close each player's overlapping turn once and respect replay and rollback", () => {
  const commands: ScytheCommand[] = [
    { type: "CHOOSE_SECTION", seatIndex: 0, sectionIndex: 2 },
    { type: "TOP_MOVE", mode: "gain_coin", seatIndex: 0, steps: [] },
    { type: "HAND_OFF_OVERLAP", seatIndex: 0 },
    { type: "CHOOSE_SECTION", seatIndex: 1, sectionIndex: 1 },
    { type: "END_TURN", seatIndex: 0 },
    { type: "SKIP_TOP_ROW", seatIndex: 1 },
    { type: "END_TURN", seatIndex: 1 },
  ];
  const events = publicHistory(
    input,
    commands.map((cmd, i) => ({
      seq: i + 1,
      commandJson: cmd,
      rolledBack: false,
      createdAt: "",
    })),
  );
  expect(completedTurns(events, 4)).toEqual([]);
  const ada = {
    start: 0,
    number: 1,
    faction: "rusviet",
    text: "Ada gained 1 coin.",
  };
  expect(completedTurns(events, 5)).toEqual([ada]);
  expect(completedTurns(events, 7)).toEqual([
    { start: 3, number: 2, faction: "polania", text: "Max passed." },
    ada,
  ]);
  expect(
    completedTurns(
      events.map((event) => ({ ...event, rolledBack: event.seq >= 5 })),
      7,
    ),
  ).toEqual([]);
});
