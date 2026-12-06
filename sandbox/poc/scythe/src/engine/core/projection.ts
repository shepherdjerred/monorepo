import {
  canClaimObjectiveNow,
  getObjectiveCard,
} from "#engine/data/objectives.ts";
import type {
  ViewerCombatState,
  ViewerGameState,
  ViewerPlayerState,
} from "#engine/types/projection.ts";
import type { CanonicalGameState, PlayerState } from "#engine/types/state.ts";

function projectPlayer(
  state: CanonicalGameState,
  player: PlayerState,
  viewerSeat: number | null,
): ViewerPlayerState {
  const revealSecrets =
    state.phase === "game_over" || viewerSeat === player.seatIndex;

  let objectiveProgress: ViewerPlayerState["secretObjectiveProgress"] = null;
  if (revealSecrets) {
    objectiveProgress = Object.fromEntries(
      player.secretObjectiveIds.map((id) => [
        id,
        {
          ...getObjectiveCard(id, state.config.printedCardRules).evaluate(
            state,
            player.seatIndex,
          ),
          claimable: canClaimObjectiveNow(state, player.seatIndex, id),
        },
      ]),
    );
  }

  return {
    seatIndex: player.seatIndex,
    displayName: player.displayName,
    aiDifficulty: player.aiDifficulty,
    faction: player.faction,
    playerMat: player.playerMat,
    turnOrderPriority: player.turnOrderPriority,
    auctionBidCoins: player.auctionBidCoins,
    coins: player.coins,
    power: player.power,
    popularity: player.popularity,
    combatCardCount: player.combatCardIds.length,
    secretCombatCardIds: revealSecrets ? player.combatCardIds : null,
    objectiveCount: player.secretObjectiveIds.length,
    secretObjectiveIds: revealSecrets ? player.secretObjectiveIds : null,
    secretObjectiveProgress: objectiveProgress,
    completedObjectiveIds: player.completedObjectiveIds,
    factoryCardId: player.factoryCardId,
    lastSectionIndex: player.lastSectionIndex,
    unlockedMechAbilities: player.unlockedMechAbilities,
    upgradesDone: player.upgradesDone,
    enlistedBonuses: player.enlistedBonuses,
    recruitClaimedTypes: player.recruitClaimedTypes,
    stars: player.stars,
    coercionUsedThisTurn: player.coercionUsedThisTurn,
  };
}

function projectCombat(
  state: CanonicalGameState,
  viewerSeat: number | null,
): ViewerCombatState | null {
  const c = state.turn.activeCombat;
  if (c === null) return null;
  const myBid =
    viewerSeat === c.attackerSeat
      ? c.attackerBid
      : viewerSeat === c.defenderSeat
        ? c.defenderBid
        : null;
  return {
    hexId: c.hexId,
    attackerSeat: c.attackerSeat,
    defenderSeat: c.defenderSeat,
    attackerUnitCount: c.attackerUnitCount,
    defenderUnitCount: c.defenderUnitCount,
    stage: c.stage,
    artilleryResolved: c.artilleryResolved,
    attackerBidStatus: c.attackerBid === null ? "pending" : "locked",
    defenderBidStatus: c.defenderBid === null ? "pending" : "locked",
    myBid,
  };
}

export function projectGameState(
  state: CanonicalGameState,
  viewerSeat: number | null,
): ViewerGameState {
  const revealFactoryPool =
    state.turn.pendingFactoryClaim && viewerSeat === state.turn.activeSeat;

  return {
    seq: state.seq,
    viewerSeat,
    config: state.config,
    phase: state.phase,
    structureBonusId: state.structureBonusId,
    players: state.players.map((p) => projectPlayer(state, p, viewerSeat)),
    units: state.units,
    structures: state.structures,
    resources: state.resources,
    encounterTokens: state.encounterTokens,
    combatDeckRemaining: state.combatDrawPile.length,
    combatDiscardCount: state.combatDiscardPile.length,
    encounterDeckRemaining: state.encounterDrawPile.length,
    factoryPoolCount: state.factoryPool.length,
    auction: state.auction,
    turn: {
      roundNumber: state.turn.roundNumber,
      activeSeat: state.turn.activeSeat,
      selectedSectionIndex: state.turn.selectedSectionIndex,
      topRowCompleted: state.turn.topRowCompleted,
      bottomRowCompleted: state.turn.bottomRowCompleted,
      pendingCombats: state.turn.pendingCombats,
      activeCombat: projectCombat(state, viewerSeat),
      pendingEncounter: state.turn.pendingEncounter,
      pendingFactoryClaim: state.turn.pendingFactoryClaim,
      availableFactoryIds: revealFactoryPool ? state.factoryPool : null,
      overlapPriorSeat: state.turn.overlapPriorSeat,
      overlapPriorSectionIndex: state.turn.overlapPriorSectionIndex,
      overlapPriorBottomDone: state.turn.overlapPriorBottomDone,
      overlapNextActionTaken: state.turn.overlapNextActionTaken,
      canUndo:
        state.phase === "playing" && state.seq > state.turn.lastUndoBarrierSeq,
      canUndoStep:
        state.phase === "playing" && state.seq > state.turn.lastUndoBarrierSeq,
      canUndoTurn:
        state.phase === "playing" &&
        state.seq > state.turn.lastTurnStartSeq &&
        state.turn.lastUndoBarrierSeq <= state.turn.lastTurnStartSeq,
      lastUndoableActionLabel: state.turn.lastUndoableActionLabel,
      undoBlockedReason: state.turn.undoBlockedReason,
    },
    finalScores: state.finalScores,
    winnerSeat: state.winnerSeat,
  };
}
