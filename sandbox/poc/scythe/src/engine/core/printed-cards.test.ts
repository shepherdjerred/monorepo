import { expect, it } from "vitest";
import { applyCommand } from "./apply.ts";
import { projectGameState } from "./projection.ts";
import { replayCommands, type LedgerCommandRecord } from "./replay.ts";
import { FACTORY_HEX_ID, HOME_BASE_BY_FACTION } from "#engine/data/board.ts";
import {
  canClaimObjectiveNow,
  getObjectiveCard,
} from "#engine/data/objectives.ts";
import {
  createInitialGameState,
  type CreateGameInput,
} from "#engine/setup/create-game.ts";
import type { ScytheCommand } from "#engine/types/commands.ts";
import type { ResourceType } from "#engine/types/effects.ts";
import type {
  CanonicalGameState,
  ResourceEntity,
} from "#engine/types/state.ts";

const setup: CreateGameInput = {
  seed: 14,
  config: {
    playerCount: 2,
    banBrokenCombos: true,
    hotseatMode: true,
    allowSimultaneousOverlap: false,
    enableCoinAuction: false,
  },
  seats: [
    { displayName: "Anna", faction: "polania", playerMat: "industrial" },
    { displayName: "Olga", faction: "rusviet", playerMat: "patriotic" },
  ],
};
const land = "hex_1_3";
function resources(
  types: ResourceType[],
  hexId: string,
): Record<string, ResourceEntity> {
  return Object.fromEntries(
    types.map((type, index) => {
      const id = "token_" + String(index);
      return [id, { id, type, hexId }];
    }),
  );
}
function movePieces(state: CanonicalGameState, ids: string[], hexId: string) {
  return {
    ...state,
    units: Object.fromEntries(
      Object.entries(state.units).map(([id, u]) => [
        id,
        ids.includes(id) ? { ...u, location: hexId } : u,
      ]),
    ),
  };
}
const satisfies = (state: CanonicalGameState, id: number) =>
  getObjectiveCard(id, state.config.printedCardRules).evaluate(state, 0)
    .satisfied;

it("accepts a Factory power tie and measures one stockpile and one group of pieces", () => {
  const base = createInitialGameState(setup);
  const factory = movePieces(
    { ...base, players: base.players.map((p) => ({ ...p, power: 7 })) },
    ["u_0_char"],
    FACTORY_HEX_ID,
  );
  expect(satisfies(factory, 5)).toBe(true);
  expect(
    satisfies(
      { ...factory, config: { ...factory.config, printedCardRules: false } },
      5,
    ),
  ).toBe(false);
  const pile: ResourceType[] = [
    "wood",
    "metal",
    "food",
    "oil",
    "wood",
    "wood",
    "wood",
    "wood",
    "wood",
  ];
  const field = movePieces(base, ["u_0_char"], land);
  expect(satisfies({ ...field, resources: resources(pile, land) }, 9)).toBe(
    true,
  );
  expect(
    satisfies({ ...field, resources: resources(pile.slice(1), land) }, 9),
  ).toBe(false);
  expect(
    satisfies(
      {
        ...field,
        resources: resources(
          pile.map(() => "wood"),
          land,
        ),
      },
      9,
    ),
  ).toBe(false);
  const pieces = ["u_0_char", "u_0_w0", "u_0_w1", "u_0_w2", "u_0_m0"];
  const group = movePieces(base, pieces, land);
  expect(satisfies(group, 13)).toBe(false);
  const structures = Object.fromEntries(
    Object.entries(base.structures).map(([id, s]) => [
      id,
      id === "s_0_mill" ? { ...s, location: land } : s,
    ]),
  );
  expect(satisfies({ ...group, structures }, 13)).toBe(true);
  expect(
    satisfies(
      movePieces(base, [...pieces, "u_0_w3"], HOME_BASE_BY_FACTION.polania),
      13,
    ),
  ).toBe(false);
});

it("requires both a current-turn worker retreat and seven remaining power", () => {
  const base = createInitialGameState(setup);
  const board = {
    ...base,
    players: base.players.map((p) => ({ ...p, power: 7 })),
    turn: {
      ...base.turn,
      topRowCompleted: true,
      selectedSectionIndex: 2,
      forcedWorkerRetreat: true,
    },
  };
  expect(satisfies(board, 6)).toBe(true);
  expect(
    satisfies(
      { ...board, players: board.players.map((p) => ({ ...p, power: 6 })) },
      6,
    ),
  ).toBe(false);
  expect(
    satisfies(
      { ...board, turn: { ...board.turn, forcedWorkerRetreat: false } },
      6,
    ),
  ).toBe(false);
  const next = applyCommand(board, {
    type: "END_TURN",
    seatIndex: 0,
  }).nextState;
  expect(next.turn.forcedWorkerRetreat).toBe(false);
  expect(satisfies(next, 6)).toBe(false);
});

it("keeps secret claimability at legal turn boundaries and retains Saxony's second objective", () => {
  const base = createInitialGameState(setup);
  const own = {
    ...base,
    players: base.players.map((p) =>
      p.seatIndex === 0 ? { ...p, coins: 30, secretObjectiveIds: [12, 18] } : p,
    ),
  };
  const blocked = { ...own, turn: { ...own.turn, pendingFactoryClaim: true } };
  expect(
    projectGameState(blocked, 0).players[0]?.secretObjectiveProgress?.[12],
  ).toMatchObject({ satisfied: true, claimable: false });
  expect(
    projectGameState(own, 1).players[0]?.secretObjectiveProgress,
  ).toBeNull();
  const claim = {
    type: "CLAIM_OBJECTIVE",
    seatIndex: 0,
    objectiveId: 12,
  } as const;
  expect(() => applyCommand(blocked, claim)).toThrow();
  expect(
    canClaimObjectiveNow(
      { ...own, turn: { ...own.turn, activeSeat: 1 } },
      0,
      12,
    ),
  ).toBe(false);
  expect(
    canClaimObjectiveNow(
      { ...own, turn: { ...own.turn, activeSeat: 1, overlapPriorSeat: 0 } },
      0,
      12,
    ),
  ).toBe(true);
  const next = applyCommand(own, claim).nextState;
  expect(next.players[0]?.secretObjectiveIds).toEqual([]);
  expect(next.objectiveDrawPile.at(-1)).toBe(18);
  const saxony = {
    ...own,
    players: own.players.map((p) =>
      p.seatIndex === 0 ? { ...p, faction: "saxony" as const } : p,
    ),
  };
  expect(
    applyCommand(saxony, claim).nextState.players[0]?.secretObjectiveIds,
  ).toEqual([18]);
});

const choose = (
  seatIndex: number,
  sectionIndex: 0 | 1 | 2 | 3,
): ScytheCommand => ({ type: "CHOOSE_SECTION", seatIndex, sectionIndex });
const skip = (seatIndex: number): ScytheCommand => ({
  type: "SKIP_TOP_ROW",
  seatIndex,
});
const end = (seatIndex: number): ScytheCommand => ({
  type: "END_TURN",
  seatIndex,
});
const move = (toHexId: string): ScytheCommand => ({
  type: "TOP_MOVE",
  seatIndex: 0,
  mode: "move",
  steps: [
    {
      unitId: "u_0_char",
      toHexId,
      carriedWorkerIds: [],
      carriedResourceIds: [],
    },
  ],
});
it.each([true, false])(
  "replays a corrected encounter and its prior stop using its stored rules (%s)",
  (printedCardRules) => {
    const input = { ...setup, config: { ...setup.config, printedCardRules } };
    let state = createInitialGameState(input);
    const records: LedgerCommandRecord[] = [];
    const commands: ScytheCommand[] = [
      choose(0, 2),
      move(land),
      end(0),
      choose(1, 0),
      skip(1),
      end(1),
      choose(0, 3),
      skip(0),
      end(0),
      choose(1, 1),
      skip(1),
      end(1),
      choose(0, 2),
      move("hex_1_4"),
      {
        type: "RESOLVE_ENCOUNTER",
        seatIndex: 0,
        optionIndex: 0,
        finishPolaniaEncounter: true,
        paidResourceIds: [],
        paidCombatCardIds: [],
      },
    ];
    let beforeReward = state;
    for (const command of commands) {
      if (command.type === "RESOLVE_ENCOUNTER") beforeReward = state;
      const result = applyCommand(state, command);
      state = result.nextState;
      records.push({
        seq: state.seq,
        command,
        undoBarrier: result.undoBarrier,
      });
    }
    expect(beforeReward.turn.pendingEncounter?.cardId).toBe(4);
    expect(replayCommands(input, records, beforeReward.seq)).toEqual(
      beforeReward,
    );
    expect(replayCommands(input, records)).toEqual(state);
    expect(Object.values(state.resources).map((r) => r.type)).toEqual(
      printedCardRules ? ["metal", "metal"] : ["food"],
    );
  },
);
