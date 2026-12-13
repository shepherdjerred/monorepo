import { describe, expect, it } from "vitest";
import { createInitialGameState } from "#engine/setup/create-game.ts";
import { projectGameState } from "#engine/core/projection.ts";
import {
  executeTopMoveOrGain,
  executeTopProduce,
} from "#engine/actions/top-row.ts";
import { BOARD_HEXES } from "#engine/data/board.ts";
import { quoteProduction } from "#engine/rules/production.ts";
import {
  describeDecision,
  hotseatDecisionOwner,
} from "#client/mat/turn-status.ts";
import type { ViewerCombatState } from "#engine/types/projection.ts";
import { turnAvailability } from "#client/mat/turn-availability.ts";

function createGame() {
  return createInitialGameState({
    seed: 123,
    config: {
      playerCount: 2,
      enableCoinAuction: false,
      banBrokenCombos: false,
      allowSimultaneousOverlap: true,
      hotseatMode: false,
    },
    seats: [
      { displayName: "Alex", faction: "rusviet", playerMat: "industrial" },
      { displayName: "Morgan", faction: "polania", playerMat: "engineering" },
    ],
  });
}

describe("turn decisions in the player mat", () => {
  it("enables one end action for each seat that may actually finish its turn", () => {
    const first = projectGameState(createGame(), 0);
    const ready = {
      ...first,
      turn: { ...first.turn, selectedSectionIndex: 2, topRowCompleted: true },
    };
    expect(turnAvailability(first, 0, true).canEndTurn).toBe(false);
    expect(turnAvailability(ready, 0, true)).toMatchObject({
      canEndTurn: true,
      canOverlap: true,
    });
    expect(turnAvailability(ready, 0, false).canEndTurn).toBe(false);
    expect(
      turnAvailability({ ...ready, viewerSeat: null }, 0, true).canEndTurn,
    ).toBe(false);
    expect(
      turnAvailability({ ...ready, viewerSeat: 1 }, 0, true).canEndTurn,
    ).toBe(false);
    const claimed = {
      ...ready,
      turn: { ...ready.turn, pendingFactoryClaim: true },
    };
    expect(turnAvailability(claimed, 0, true)).toMatchObject({
      canEndTurn: false,
      canOverlap: false,
    });
    const overlap = {
      ...claimed,
      turn: {
        ...claimed.turn,
        overlapPriorSeat: 1,
        overlapPriorSectionIndex: 3,
        overlapPriorBottomDone: false,
      },
    };
    expect(turnAvailability(overlap, 0, true).canEndTurn).toBe(false);
    expect(
      turnAvailability({ ...overlap, viewerSeat: 1 }, 1, true),
    ).toMatchObject({ canEndTurn: true, canOverlap: false });
    const ended = { ...ready, phase: "game_over" as const };
    expect(turnAvailability(ended, 0, true).canEndTurn).toBe(false);
  });
  it.each([0, 1])(
    "shows the corresponding Move/Gain reward at upgrade level %i",
    (upgrade) => {
      const base = createGame();
      const state = {
        ...base,
        players: base.players.map((p) => ({
          ...p,
          upgradesDone: upgrade === 1 ? ["2:0:coin:0"] : [],
        })),
      };
      const { nextState } = executeTopMoveOrGain(
        state,
        0,
        {
          sectionIndex: 2,
          command: {
            type: "TOP_MOVE",
            seatIndex: 0,
            mode: "gain_coin",
            steps: [],
          },
        },
        [],
      );
      expect(nextState.players[0]?.coins).toBe(
        (state.players[0]?.coins ?? 0) + upgrade + 1,
      );
    },
  );
  it.each([2, 4, 6, 7, 8])(
    "quotes upkeep and caps village and mill at eight workers from %i deployed",
    (count) => {
      const village = BOARD_HEXES.find((h) => h.terrain === "village");
      if (!village) throw new Error("Missing village");
      const base = createGame();
      let workers = 0;
      const state = {
        ...base,
        units: Object.fromEntries(
          Object.entries(base.units).map(([id, u]) => [
            id,
            u.kind === "worker" && u.ownerSeat === 0
              ? { ...u, location: workers++ < count ? village.id : null }
              : u,
          ]),
        ),
        structures: Object.fromEntries(
          Object.entries(base.structures).map(([id, s]) => [
            id,
            s.kind === "mill" && s.ownerSeat === 0
              ? { ...s, location: village.id }
              : s,
          ]),
        ),
      };
      const quote = quoteProduction(state, 0, [village.id]);
      expect(quote.cost).toEqual({
        power: Number(count >= 4),
        popularity: Number(count >= 6),
        coins: Number(count >= 8),
      });
      const produced = quote.output.reduce(
        (total, site) => total + site.amount,
        0,
      );
      expect(produced).toBe(Math.min(8 - count, count + 1));
      const next = executeTopProduce(
        state,
        0,
        {
          sectionIndex: 1,
          command: { type: "TOP_PRODUCE", seatIndex: 0, hexIds: [village.id] },
        },
        [],
      );
      expect(
        Object.values(next.units).filter(
          (u) =>
            u.ownerSeat === 0 && u.kind === "worker" && u.location !== null,
        ),
      ).toHaveLength(count + produced);
    },
  );
  it("identifies human opponents, combat bids, and hotseat handoffs without assigning spectator controls", () => {
    const state = createGame();
    const other = projectGameState(state, 1);
    expect(describeDecision(other, 1)).toContain("Alex");
    expect(describeDecision(projectGameState(state, null), 0)).not.toContain(
      "Your turn",
    );
    const combat: ViewerCombatState = {
      hexId: "hex_3_4",
      attackerSeat: 0,
      defenderSeat: 1,
      attackerUnitCount: 1,
      defenderUnitCount: 1,
      stage: "sealed_bid",
      artilleryResolved: true,
      attackerBidStatus: "locked",
      defenderBidStatus: "pending",
      myBid: null,
    };
    const view = { ...other, turn: { ...other.turn, activeCombat: combat } };
    expect(describeDecision(view, 1)).toContain("Your decision");
    expect(describeDecision({ ...view, viewerSeat: 0 }, 0)).toContain(
      "Bid locked",
    );
    expect(describeDecision({ ...view, viewerSeat: null }, 1)).not.toContain(
      "Your decision",
    );
    expect(
      hotseatDecisionOwner({
        ...view,
        config: { ...view.config, hotseatMode: true },
      }),
    ).toBe(1);
  });
});

it("identifies the turn owner relative to the faction shown in the ribbon", () => {
  const state = createGame();
  expect(describeDecision(projectGameState(state, 0), 0)).toBe("Your turn");
  expect(describeDecision(projectGameState(state, 1), 1)).toBe(
    "Alex’s turn · Rusviet Union",
  );
  expect(describeDecision(projectGameState(state, null), 0)).toBe(
    "Alex’s turn",
  );
  const ai = {
    ...state,
    players: state.players.map((player) =>
      player.seatIndex === 0
        ? { ...player, aiDifficulty: "medium" as const }
        : player,
    ),
  };
  expect(describeDecision(projectGameState(ai, 1), 1)).toBe(
    "Alex’s turn (AI) · Rusviet Union",
  );
});
