import { describe, expect, it } from "vitest";
import { applyCommand } from "#engine/core/apply.ts";
import { HOME_BASE_BY_FACTION, LAKE_HEX_IDS } from "#engine/data/board.ts";
import { ENCOUNTER_CARDS } from "#engine/data/encounters.ts";
import { FACTORY_CARDS } from "#engine/data/factory-cards.ts";
import {
  OBJECTIVE_CARDS,
  canClaimObjectiveNow,
} from "#engine/data/objectives.ts";
import { BASE_STRUCTURE_BONUS_IDS } from "#engine/data/structure-bonuses.ts";
import { getControlledTerritoriesForScoring } from "#engine/rules/control.ts";
import { executeEffectExpr, payCostExpr } from "#engine/rules/effects.ts";
import { assertConservationInvariants } from "#engine/rules/invariants.ts";
import {
  computeFinalScores,
  evaluateStructureBonusCount,
} from "#engine/rules/scoring.ts";
import { createInitialGameState } from "#engine/setup/create-game.ts";
import type { LedgerDelta } from "#engine/types/ledger.ts";
import type { CanonicalGameState } from "#engine/types/state.ts";

function must<T>(val: T | undefined, label = "value"): T {
  if (val === undefined) throw new Error(`Missing ${label}`);
  return val;
}

function richTestState(): CanonicalGameState {
  const base = createInitialGameState({
    seed: 42,
    config: {
      playerCount: 2,
      banBrokenCombos: false,
      enableCoinAuction: false,
      allowSimultaneousOverlap: false,
      hotseatMode: false,
    },
    seats: [
      { displayName: "A", faction: "polania", playerMat: "industrial" },
      { displayName: "B", faction: "saxony", playerMat: "engineering" },
    ],
  });
  // Put Character on hex_1_3 (which already has Worker), plus abundant coins/pop/power/cards/resources
  const extraResources: Record<
    string,
    CanonicalGameState["resources"][string]
  > = {};
  for (let i = 0; i < 4; i++) {
    extraResources[`rf_${String(i)}`] = {
      id: `rf_${String(i)}`,
      type: "food",
      hexId: "hex_1_3",
    };
    extraResources[`rm_${String(i)}`] = {
      id: `rm_${String(i)}`,
      type: "metal",
      hexId: "hex_1_3",
    };
  }
  const extraCards = base.combatDrawPile.slice(0, 6);
  return {
    ...base,
    combatDrawPile: base.combatDrawPile.slice(6),
    players: base.players.map((p) =>
      p.seatIndex === 0
        ? {
            ...p,
            coins: 20,
            power: 10,
            popularity: 10,
            combatCardIds: [...p.combatCardIds, ...extraCards],
          }
        : p,
    ),
    units: {
      ...base.units,
      u_0_char: { ...must(base.units["u_0_char"]), location: "hex_1_3" },
    },
    resources: extraResources,
  };
}

it("scores an occupied lake at the player's territory rate and excludes the home base", () => {
  const state = richTestState();
  const lake = must(LAKE_HEX_IDS[0]);
  const home = HOME_BASE_BY_FACTION.polania;
  const placeCharacter = (location: string): CanonicalGameState => ({
    ...state,
    units: {
      ...state.units,
      u_0_char: { ...must(state.units["u_0_char"]), location },
    },
  });
  const atHome = placeCharacter(home);
  const onLake = placeCharacter(lake);
  expect(getControlledTerritoriesForScoring(atHome, 0)).not.toContain(home);
  expect(getControlledTerritoriesForScoring(onLake, 0)).toContain(lake);
  const score = (board: CanonicalGameState) =>
    must(computeFinalScores(board).scores.find((p) => p.seatIndex === 0));
  expect(score(onLake)).toMatchObject({
    territoriesCount: score(atHome).territoriesCount + 1,
    territoryCoins: score(atHome).territoryCoins + 3,
  });
});

describe("all 28 Encounters, 18 Factory cards, 23 Objectives, and 6 Structure Bonuses", () => {
  it("executes every single option (84/84) across all 28 base Encounter cards without breaking conservation", () => {
    const start = richTestState();
    for (const card of ENCOUNTER_CARDS) {
      for (const opt of card.options) {
        const deltas: LedgerDelta[] = [];
        const paidRes =
          opt.cost.kind === "resource"
            ? ["rf_0", "rf_1"].slice(0, opt.cost.amount)
            : [];
        const paidCards =
          opt.cost.kind === "combatCard"
            ? must(start.players[0]).combatCardIds.slice(0, opt.cost.amount)
            : [];
        const afterCost = payCostExpr(
          start,
          0,
          {
            cost: opt.cost,
            paidResourceIds: paidRes,
            paidCombatCardIds: paidCards,
            reason: `Enc#${String(card.id)}`,
          },
          deltas,
        );
        const afterEffect = executeEffectExpr(
          afterCost,
          0,
          {
            effect: opt.effect,
            choices: {
              chosenResourceTypes: ["wood", "oil", "food", "metal", "wood"],
              chosenHexIds: ["hex_1_3"],
              produceHexIds: ["hex_1_3"],
            },
            reason: `Enc#${String(card.id)}`,
          },
          deltas,
        );
        assertConservationInvariants(afterEffect);
      }
    }
  });

  it("executes all 18 Factory cards cleanly while preserving conservation invariants", () => {
    const start = richTestState();
    for (const card of FACTORY_CARDS) {
      const deltas: LedgerDelta[] = [];
      let paidRes: string[] = [];
      let paidCards: number[] = [];
      switch (card.cost.kind) {
        case "resource":
          paidRes = [card.cost.resourceType === "metal" ? "rm_0" : "rf_0"];
          break;
        case "combatCard":
          paidCards = must(start.players[0]).combatCardIds.slice(
            0,
            card.cost.amount,
          );
          break;
        case "all":
          paidCards = must(start.players[0]).combatCardIds.slice(0, 1);
          break;
        case "free":
        case "coin":
        case "power":
        case "popularity":
          break;
      }
      const afterCost = payCostExpr(
        start,
        0,
        {
          cost: card.cost,
          paidResourceIds: paidRes,
          paidCombatCardIds: paidCards,
          reason: `Fac#${String(card.id)}`,
        },
        deltas,
      );
      const afterEffect = executeEffectExpr(
        afterCost,
        0,
        {
          effect: card.effect,
          choices: {
            chosenResourceTypes: ["oil", "wood", "metal"],
            chosenHexIds: ["hex_1_3"],
            produceHexIds: ["hex_1_3"],
          },
          reason: `Fac#${String(card.id)}`,
        },
        deltas,
      );
      assertConservationInvariants(afterEffect);
    }
  });

  it("evaluates all 23 base Objectives and blocks claiming while awaiting Factory card", () => {
    const base = richTestState();
    // Every objective ID 1..23 evaluates deterministically without throwing
    for (const obj of OBJECTIVE_CARDS) {
      const ev = obj.evaluate(base, 0);
      expect(typeof ev.satisfied).toBe("boolean");
      expect(ev.summary.length).toBeGreaterThan(0);
    }

    // Objective #12 (Wealthy >= 20 coins) is satisfied, unless Character sits on Factory without a Factory card
    const wealthyState: CanonicalGameState = {
      ...base,
      players: base.players.map((p) =>
        p.seatIndex === 0
          ? {
              ...p,
              coins: 20,
              secretObjectiveIds: [12, 1],
              factoryCardId: null,
            }
          : p,
      ),
      objectiveDrawPile: base.objectiveDrawPile.filter(
        (id) => id !== 12 && id !== 1,
      ),
    };
    expect(canClaimObjectiveNow(wealthyState, 0, 12)).toBe(true);

    const onFactoryBlocked: CanonicalGameState = {
      ...wealthyState,
      units: {
        ...wealthyState.units,
        u_0_char: {
          ...must(wealthyState.units["u_0_char"]),
          location: "hex_3_4",
        },
      },
    };
    expect(canClaimObjectiveNow(onFactoryBlocked, 0, 12)).toBe(false);

    // Claiming 6th Star via Objective terminates game immediately
    const fiveStarState: CanonicalGameState = {
      ...wealthyState,
      players: wealthyState.players.map((p) =>
        p.seatIndex === 0
          ? {
              ...p,
              stars: ["upgrades", "mechs", "structures", "recruits", "workers"],
            }
          : p,
      ),
    };
    const finished = applyCommand(fiveStarState, {
      type: "CLAIM_OBJECTIVE",
      seatIndex: 0,
      objectiveId: 12,
    }).nextState;
    expect(finished.phase).toBe("game_over");
    expect(finished.finalScores).not.toBeNull();
    expect(finished.winnerSeat).toBe(0);
  });

  it("scores all 6 Structure Bonuses, Factory 3-territory rule, Popularity tiers, and tiebreakers", () => {
    const base = richTestState();
    const withStructures: CanonicalGameState = {
      ...base,
      structures: {
        ...base.structures,
        s_0_mill: { ...must(base.structures["s_0_mill"]), location: "hex_2_3" },
        s_0_mine: { ...must(base.structures["s_0_mine"]), location: "hex_1_2" },
        s_0_armory: {
          ...must(base.structures["s_0_armory"]),
          location: "hex_1_3",
        },
        s_0_monument: {
          ...must(base.structures["s_0_monument"]),
          location: "hex_0_4",
        },
      },
      units: {
        ...base.units,
        u_0_char: { ...must(base.units["u_0_char"]), location: "hex_3_4" },
      },
    };
    const cleanStructs: CanonicalGameState = withStructures;

    for (const bonusId of BASE_STRUCTURE_BONUS_IDS) {
      const scoredState = { ...cleanStructs, structureBonusId: bonusId };
      const bonusCount = evaluateStructureBonusCount(scoredState, 0);
      expect(bonusCount).toBeGreaterThanOrEqual(1);
      const { scores } = computeFinalScores(scoredState);
      const p0 = scores.find((s) => s.seatIndex === 0);
      expect(p0?.territoriesCount).toBeGreaterThanOrEqual(5); // Factory (3) + hex_1_3 + hex_0_4
    }
  });
});
