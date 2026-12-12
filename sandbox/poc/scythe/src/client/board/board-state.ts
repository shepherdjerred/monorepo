import { topSocketOpen } from "#engine/rules/mat-upgrades.ts";
import { PLAYER_MATS } from "#engine/data/player-mats.ts";
import type { ViewerGameState } from "#engine/types/projection.ts";
import type { CanonicalGameState } from "#engine/types/state.ts";
export type MoveModeContext = {
  readonly isMoveMode: boolean;
  readonly isFactoryMove: boolean;
  readonly maxUnits: number;
};

/** Adapts `ViewerGameState` to `CanonicalGameState` for engine movement/control queries. */
export function toBoardStateForMovement(
  viewer: ViewerGameState,
): CanonicalGameState {
  return {
    ...viewer,
    seed: 0,
    prng: { s0: 0, s1: 0, s2: 0, s3: 0 },
    players: viewer.players.map((p) => ({
      ...p,
      combatCardIds: p.secretCombatCardIds ?? [],
      secretObjectiveIds: p.secretObjectiveIds ?? [],
    })),
    combatDrawPile: [],
    combatDiscardPile: [],
    encounterDrawPile: [],
    encounterDiscardPile: [],
    objectiveDrawPile: [],
    factoryPool: [],
    unusedFactoryPool: [],
    turn: {
      ...viewer.turn,
      activeCombat:
        viewer.turn.activeCombat === null
          ? null
          : {
              ...viewer.turn.activeCombat,
              autoAbilitiesApplied: false,
              attackerBid: null,
              defenderBid: null,
            },
      lastTurnStartSeq: 0,
      lastUndoBarrierSeq: 0,
    },
  };
}

export function computeMoveContext(
  state: ViewerGameState,
  seatIndex: number,
): MoveModeContext {
  const blocked =
    state.phase !== "playing" ||
    state.turn.activeSeat !== seatIndex ||
    state.turn.activeCombat !== null ||
    state.turn.pendingCombats.length > 0 ||
    state.turn.pendingEncounter !== null ||
    state.turn.pendingFactoryClaim;
  if (blocked) return { isMoveMode: false, isFactoryMove: false, maxUnits: 0 };

  const secIdx = state.turn.selectedSectionIndex;
  if (secIdx === "factory") {
    return state.turn.topRowCompleted && !state.turn.bottomRowCompleted
      ? { isMoveMode: true, isFactoryMove: true, maxUnits: 1 }
      : { isMoveMode: false, isFactoryMove: false, maxUnits: 0 };
  }
  if (secIdx === null || state.turn.topRowCompleted)
    return { isMoveMode: false, isFactoryMove: false, maxUnits: 0 };

  const player = state.players[seatIndex];
  const section =
    player === undefined
      ? undefined
      : PLAYER_MATS[player.playerMat].sections[secIdx];
  if (player === undefined || section?.top.action !== "move_gain") {
    return { isMoveMode: false, isFactoryMove: false, maxUnits: 0 };
  }
  return {
    isMoveMode: true,
    isFactoryMove: false,
    maxUnits: topSocketOpen(player, section, "move", state.config) ? 3 : 2,
  };
}
