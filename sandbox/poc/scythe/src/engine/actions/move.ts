import { FACTORY_HEX_ID } from "#engine/data/board.ts";
import { FACTIONS } from "#engine/data/factions.ts";
import {
  getMaxMoveSteps,
  getMovementCapabilities,
} from "#engine/rules/capabilities.ts";
import { getUnitsOnHex } from "#engine/rules/control.ts";
import { adjustPlayerStats, getPlayer } from "#engine/rules/helpers.ts";
import { computeReachableHexes } from "#engine/rules/movement.ts";
import type { MoveStepInput } from "#engine/types/commands.ts";
import type { LedgerDelta } from "#engine/types/ledger.ts";
import type {
  CanonicalGameState,
  HexId,
  UnitEntity,
} from "#engine/types/state.ts";

function validateCarriedEntities(
  state: CanonicalGameState,
  seatIndex: number,
  params: {
    readonly fromHexId: HexId;
    readonly step: MoveStepInput;
    readonly unitKind: UnitEntity["kind"];
  },
): void {
  const hasCarriedWorkers = params.step.carriedWorkerIds.length > 0;
  if (hasCarriedWorkers && params.unitKind !== "mech") {
    throw new Error("Only Mechs may carry Workers");
  }
  for (const wId of params.step.carriedWorkerIds) {
    const w = state.units[wId];
    if (
      w?.ownerSeat !== seatIndex ||
      w.kind !== "worker" ||
      w.location !== params.fromHexId
    ) {
      throw new Error(`Invalid carried worker ${wId}`);
    }
  }
  for (const rId of params.step.carriedResourceIds) {
    const r = state.resources[rId];
    if (r?.hexId !== params.fromHexId) {
      throw new Error(`Invalid carried resource ${rId}`);
    }
  }
}

function retreatUnprotectedEnemyWorkers(
  state: CanonicalGameState,
  moverSeat: number,
  hexId: HexId,
  deltas: LedgerDelta[],
): CanonicalGameState {
  const mover = getPlayer(state, moverSeat);
  const enemyWorkers = getUnitsOnHex(state, hexId).filter(
    (u) => u.ownerSeat !== moverSeat && u.kind === "worker",
  );
  if (enemyWorkers.length === 0) return state;

  const nextUnits = { ...state.units };
  for (const w of enemyWorkers) {
    const enemy = getPlayer(state, w.ownerSeat);
    nextUnits[w.id] = {
      ...w,
      location: FACTIONS[enemy.faction].homeBaseHexId,
    };
  }
  const next: CanonicalGameState = {
    ...state,
    units: nextUnits,
    turn: { ...state.turn, forcedWorkerRetreat: true },
  };
  deltas.push({
    kind: "unit_move",
    seatIndex: moverSeat,
    description: `${mover.displayName} forced ${String(enemyWorkers.length)} enemy Worker(s) to retreat from ${hexId}`,
    hexId,
  });

  // Camaraderie applies ONLY in Combat, NOT when forcing unprotected enemy Workers to retreat!
  return adjustPlayerStats(
    next,
    moverSeat,
    { popularity: -enemyWorkers.length, reason: "Worker retreat" },
    deltas,
  );
}

function applySingleMoveStep(
  state: CanonicalGameState,
  seatIndex: number,
  params: {
    readonly step: MoveStepInput;
    readonly isFactoryMove: boolean;
    readonly remainingSteps: number;
  },
  deltas: LedgerDelta[],
): {
  readonly nextState: CanonicalGameState;
  readonly triggersCombat: boolean;
  readonly remainingSteps: number;
  readonly triggersEncounter: boolean;
  readonly triggersFactoryClaim: boolean;
} {
  const { step } = params;
  const unit = state.units[step.unitId];
  if (unit?.ownerSeat !== seatIndex || unit.location === null) {
    throw new Error(`Invalid moving unit ${step.unitId}`);
  }
  const fromHexId = unit.location;
  validateCarriedEntities(state, seatIndex, {
    fromHexId,
    step,
    unitKind: unit.kind,
  });

  const hasCarryCargo =
    step.carriedWorkerIds.length > 0 || step.carriedResourceIds.length > 0;
  const reachable = computeReachableHexes(state, seatIndex, unit.id, {
    isFactoryMove: params.isFactoryMove,
    remainingSteps: params.remainingSteps,
    hasCarryCargo,
  });
  const dest = reachable.get(step.toHexId);
  if (dest === undefined) {
    throw new Error(
      `Illegal move for ${step.unitId} from ${fromHexId} to ${step.toHexId}`,
    );
  }

  const nextUnits = {
    ...state.units,
    [unit.id]: { ...unit, location: step.toHexId },
  };
  for (const wId of step.carriedWorkerIds) {
    const w = nextUnits[wId];
    if (w !== undefined) nextUnits[wId] = { ...w, location: step.toHexId };
  }
  const nextResources = { ...state.resources };
  for (const rId of step.carriedResourceIds) {
    const r = nextResources[rId];
    if (r !== undefined) nextResources[rId] = { ...r, hexId: step.toHexId };
  }

  let next: CanonicalGameState = {
    ...state,
    units: nextUnits,
    resources: nextResources,
  };
  deltas.push({
    kind: "unit_move",
    seatIndex,
    description: `Moved ${unit.kind} ${fromHexId} -> ${step.toHexId}`,
    hexId: step.toHexId,
  });

  if (dest.triggersCombat) {
    // Combat starts after movement resolution
  } else if (dest.retreatsEnemyWorkers > 0) {
    next = retreatUnprotectedEnemyWorkers(
      next,
      seatIndex,
      step.toHexId,
      deltas,
    );
  }

  const triggersEncounter =
    unit.kind === "character" && next.encounterTokens.includes(step.toHexId);
  const triggersFactoryClaim =
    unit.kind === "character" &&
    step.toHexId === FACTORY_HEX_ID &&
    getPlayer(next, seatIndex).factoryCardId === null &&
    next.factoryPool.length > 0;

  return {
    nextState: next,
    remainingSteps:
      triggersEncounter || dest.triggersCombat || dest.retreatsEnemyWorkers > 0
        ? 0
        : params.remainingSteps - dest.steps,
    triggersCombat: dest.triggersCombat,
    triggersEncounter,
    triggersFactoryClaim,
  };
}

function applyMoveRoute(
  state: CanonicalGameState,
  seatIndex: number,
  { step, isFactoryMove }: { step: MoveStepInput; isFactoryMove: boolean },
  deltas: LedgerDelta[],
) {
  const unit = state.units[step.unitId];
  if (!unit) throw new Error(`Unknown moving unit ${step.unitId}`);
  let remainingSteps = getMaxMoveSteps(
    getMovementCapabilities(state, seatIndex),
    unit.kind,
    isFactoryMove,
  );
  let current = state;
  for (const leg of step.via ?? []) {
    const out = applySingleMoveStep(
      current,
      seatIndex,
      { step: { ...leg, unitId: unit.id }, isFactoryMove, remainingSteps },
      deltas,
    );
    current = out.nextState;
    remainingSteps = out.remainingSteps;
  }
  return applySingleMoveStep(
    current,
    seatIndex,
    { step, isFactoryMove, remainingSteps },
    deltas,
  );
}

export function executeMoveSteps(
  state: CanonicalGameState,
  seatIndex: number,
  params: {
    readonly steps: readonly MoveStepInput[];
    readonly maxUnits: number;
    readonly isFactoryMove: boolean;
  },
  deltas: LedgerDelta[],
): {
  readonly nextState: CanonicalGameState;
  readonly pendingCombats: readonly HexId[];
  readonly pendingEncounterHex: HexId | null;
  readonly pendingFactoryClaim: boolean;
  readonly remainingSteps: ReadonlyMap<string, number>;
} {
  if (params.steps.length > params.maxUnits) {
    throw new Error(
      `May move at most ${String(params.maxUnits)} unit(s), got ${String(params.steps.length)}`,
    );
  }
  const movedIds = new Set<string>();
  const remainingSteps = new Map<string, number>();
  let next = state;
  const combatHexes = new Set<HexId>();
  let encounterHex: HexId | null = null;
  let factoryClaim = false;

  for (const step of params.steps) {
    if (movedIds.has(step.unitId)) {
      throw new Error(
        `Unit ${step.unitId} cannot move twice in one Move action`,
      );
    }
    movedIds.add(step.unitId);
    const stepOutcome = applyMoveRoute(
      next,
      seatIndex,
      { step, isFactoryMove: params.isFactoryMove },
      deltas,
    );
    remainingSteps.set(step.unitId, stepOutcome.remainingSteps);
    next = stepOutcome.nextState;
    if (stepOutcome.triggersCombat) combatHexes.add(step.toHexId);
    if (stepOutcome.triggersEncounter) encounterHex = step.toHexId;
    if (stepOutcome.triggersFactoryClaim) factoryClaim = true;
  }

  return {
    nextState: next,
    pendingCombats: [...combatHexes],
    pendingEncounterHex: encounterHex,
    pendingFactoryClaim: factoryClaim,
    remainingSteps,
  };
}
