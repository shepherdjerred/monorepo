import {
  getPlayerUnits,
  getStructureOnHex,
  getUnitsOnHex,
} from "#engine/rules/control.ts";
import { getPlayer } from "#engine/rules/helpers.ts";
import type { MoveStepInput, ScytheCommand } from "#engine/types/commands.ts";
import type { CanonicalGameState, HexId } from "#engine/types/state.ts";

export function canHandOffOverlap(state: CanonicalGameState): boolean {
  if (!state.config.allowSimultaneousOverlap) return false;
  if (state.phase !== "playing") return false;
  if (state.turn.overlapPriorSeat !== null) return false;
  if (!state.turn.topRowCompleted || state.turn.bottomRowCompleted) {
    return false;
  }
  if (
    state.turn.pendingCombats.length > 0 ||
    state.turn.activeCombat !== null ||
    state.turn.pendingEncounter !== null ||
    state.turn.pendingFactoryClaim
  ) {
    return false;
  }
  const active = getPlayer(state, state.turn.activeSeat);
  return (
    active.stars.length < 5 && state.turn.selectedSectionIndex !== "factory"
  );
}

function getPriorPlayerOccupiedHexes(
  state: CanonicalGameState,
  priorSeat: number,
): ReadonlySet<HexId> {
  const occupied = new Set<HexId>();
  for (const u of getPlayerUnits(state, priorSeat)) {
    if (u.location !== null) occupied.add(u.location);
  }
  for (const s of Object.values(state.structures)) {
    if (s.ownerSeat === priorSeat && s.location !== null) {
      occupied.add(s.location);
    }
  }
  return occupied;
}

function assertOverlapStepAllowed(
  state: CanonicalGameState,
  params: {
    readonly seatIndex: number;
    readonly priorSeat: number;
    readonly blockedHexes: ReadonlySet<HexId>;
    readonly step: MoveStepInput;
  },
): void {
  const { step, blockedHexes, priorSeat, seatIndex } = params;
  if (blockedHexes.has(step.toHexId)) {
    throw new Error(
      `Cannot move into prior player's occupied hex ${step.toHexId} during overlap`,
    );
  }
  const hasEnemyUnit = getUnitsOnHex(state, step.toHexId).some(
    (u) => u.ownerSeat !== seatIndex,
  );
  if (hasEnemyUnit) {
    throw new Error(
      "Cannot trigger combat or worker retreats while prior player is finishing Bottom-Row",
    );
  }
  const unit = state.units[step.unitId];
  if (
    unit?.kind === "character" &&
    state.encounterTokens.includes(step.toHexId)
  ) {
    throw new Error(
      "Cannot trigger an Encounter while prior player is finishing Bottom-Row",
    );
  }
  if (getStructureOnHex(state, step.toHexId)?.ownerSeat === priorSeat) {
    throw new Error("Cannot enter prior player's structure during overlap");
  }
}

/**
 * Prevents the overlapping next player from taking board actions that conflict
 * with the prior player who is still finishing their non-interactive Bottom-Row.
 */
export function assertOverlapCommandAllowed(
  state: CanonicalGameState,
  command: ScytheCommand,
): void {
  const priorSeat = state.turn.overlapPriorSeat;
  if (priorSeat === null || command.seatIndex === priorSeat) return;

  if (command.type === "END_TURN" || command.type === "HAND_OFF_OVERLAP") {
    throw new Error(
      "Cannot end overlapped turn until prior player finishes Bottom-Row",
    );
  }

  if (command.type === "TOP_MOVE" && command.mode === "move") {
    const blockedHexes = getPriorPlayerOccupiedHexes(state, priorSeat);
    for (const step of command.steps) {
      assertOverlapStepAllowed(state, {
        seatIndex: command.seatIndex,
        priorSeat,
        blockedHexes,
        step,
      });
    }
  }
}
