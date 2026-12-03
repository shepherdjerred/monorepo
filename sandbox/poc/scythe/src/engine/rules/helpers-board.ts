import { getHexDef } from "#engine/data/board.ts";
import { FACTIONS } from "#engine/data/factions.ts";
import { PLAYER_MATS } from "#engine/data/player-mats.ts";
import {
  getControlledHexIds,
  getControlledResources,
  getPlayerUnits,
  getStructureOnHex,
} from "#engine/rules/control.ts";
import {
  adjustPlayerStats,
  drawCombatCards,
  getPlayer,
  replacePlayer,
} from "#engine/rules/helpers.ts";
import { checkAndGrantAutomaticStars } from "#engine/rules/stars.ts";
import type { ResourceType } from "#engine/types/effects.ts";
import type { LedgerDelta } from "#engine/types/ledger.ts";
import type {
  BottomActionId,
  CanonicalGameState,
  HexId,
  RecruitBonusKind,
  StructureKind,
} from "#engine/types/state.ts";

export function addResourceToHex(
  state: CanonicalGameState,
  seatIndex: number,
  params: { readonly resourceType: ResourceType; readonly hexId: HexId },
  deltas: LedgerDelta[],
): CanonicalGameState {
  const hex = getHexDef(params.hexId);
  if (hex.terrain === "home") {
    throw new Error(`Cannot place resource on home base ${params.hexId}`);
  }
  const id = `res_${String(state.seq)}_${String(Object.keys(state.resources).length + 1)}_${String(deltas.length)}`;
  deltas.push({
    kind: "resource",
    seatIndex,
    description: `Placed 1 ${params.resourceType} on ${params.hexId}`,
    amount: 1,
    hexId: params.hexId,
  });
  return {
    ...state,
    resources: {
      ...state.resources,
      [id]: { id, type: params.resourceType, hexId: params.hexId },
    },
  };
}

export function spendControlledResources(
  state: CanonicalGameState,
  seatIndex: number,
  params: {
    readonly resourceIds: readonly string[];
    readonly expectedTotal: number;
    readonly requiredType: ResourceType | "any";
  },
  deltas: LedgerDelta[],
): CanonicalGameState {
  if (new Set(params.resourceIds).size !== params.resourceIds.length) {
    throw new Error("Duplicate resourceIds in payment");
  }
  if (params.resourceIds.length !== params.expectedTotal) {
    throw new Error(
      `Expected ${String(params.expectedTotal)} resources, got ${String(params.resourceIds.length)}`,
    );
  }
  const controlled = new Set(
    getControlledResources(state, seatIndex).map((r) => r.id),
  );
  const spentSet = new Set(params.resourceIds);
  for (const rId of params.resourceIds) {
    if (!controlled.has(rId)) {
      throw new Error(
        `Resource ${rId} is not controlled by seat ${String(seatIndex)}`,
      );
    }
    const entity = state.resources[rId];
    if (entity === undefined) {
      throw new Error(`Missing resource ${rId}`);
    }
    if (params.requiredType !== "any" && entity.type !== params.requiredType) {
      throw new Error(`Expected ${params.requiredType}, got ${entity.type}`);
    }
  }
  const nextResources = Object.fromEntries(
    Object.entries(state.resources).filter(([id]) => !spentSet.has(id)),
  );
  if (params.expectedTotal > 0) {
    deltas.push({
      kind: "resource",
      seatIndex,
      description: `Spent ${String(params.expectedTotal)} ${params.requiredType} resource(s)`,
      amount: -params.expectedTotal,
    });
  }
  return { ...state, resources: nextResources };
}

export function triggerEnlistNeighbors(
  state: CanonicalGameState,
  actorSeat: number,
  bottomAction: BottomActionId,
  deltas: LedgerDelta[],
): CanonicalGameState {
  const n = state.players.length;
  const targets = new Set<number>([actorSeat]);
  if (n >= 2) {
    targets.add((actorSeat + 1) % n);
    targets.add((actorSeat - 1 + n) % n);
  }

  let next = state;
  for (const targetSeat of targets) {
    const targetPlayer = getPlayer(next, targetSeat);
    if (!targetPlayer.enlistedBonuses.includes(bottomAction)) continue;

    switch (bottomAction) {
      case "upgrade":
        next = adjustPlayerStats(
          next,
          targetSeat,
          { power: 1, reason: "Recruit bonus" },
          deltas,
        );
        break;
      case "deploy":
        next = adjustPlayerStats(
          next,
          targetSeat,
          { coins: 1, reason: "Recruit bonus" },
          deltas,
        );
        break;
      case "build":
        next = adjustPlayerStats(
          next,
          targetSeat,
          { popularity: 1, reason: "Recruit bonus" },
          deltas,
        );
        break;
      case "enlist":
        next = drawCombatCards(
          next,
          targetSeat,
          { count: 1, reason: "Recruit bonus" },
          deltas,
        );
        break;
    }
  }
  return next;
}

export function applyEnlistUnlock(
  state: CanonicalGameState,
  seatIndex: number,
  params: {
    readonly bottomAction: BottomActionId;
    readonly recruitBonusKind: RecruitBonusKind;
  },
  deltas: LedgerDelta[],
): CanonicalGameState {
  const p = getPlayer(state, seatIndex);
  if (p.enlistedBonuses.includes(params.bottomAction)) {
    throw new Error(`Bottom action ${params.bottomAction} already enlisted`);
  }
  if (p.recruitClaimedTypes.includes(params.recruitBonusKind)) {
    throw new Error(
      `One-time recruit bonus ${params.recruitBonusKind} already claimed`,
    );
  }
  let next = replacePlayer(state, {
    ...p,
    enlistedBonuses: [...p.enlistedBonuses, params.bottomAction],
    recruitClaimedTypes: [...p.recruitClaimedTypes, params.recruitBonusKind],
  });
  deltas.push({
    kind: "enlist",
    seatIndex,
    description: `${p.displayName} enlisted ${params.bottomAction} (${params.recruitBonusKind})`,
  });

  switch (params.recruitBonusKind) {
    case "power":
      next = adjustPlayerStats(
        next,
        seatIndex,
        { power: 2, reason: "Enlist" },
        deltas,
      );
      break;
    case "coin":
      next = adjustPlayerStats(
        next,
        seatIndex,
        { coins: 2, reason: "Enlist" },
        deltas,
      );
      break;
    case "popularity":
      next = adjustPlayerStats(
        next,
        seatIndex,
        { popularity: 2, reason: "Enlist" },
        deltas,
      );
      break;
    case "combat_card":
      next = drawCombatCards(
        next,
        seatIndex,
        { count: 2, reason: "Enlist" },
        deltas,
      );
      break;
  }
  return replacePlayer(
    next,
    checkAndGrantAutomaticStars(next, seatIndex, deltas),
  );
}

export function applyUpgradeUnlock(
  state: CanonicalGameState,
  seatIndex: number,
  params: {
    readonly topSectionIndex: number;
    readonly bottomSectionIndex: number;
  },
  deltas: LedgerDelta[],
): CanonicalGameState {
  const p = getPlayer(state, seatIndex);
  const mat = PLAYER_MATS[p.playerMat];
  const topSec = mat.sections[params.topSectionIndex];
  const bottomSec = mat.sections[params.bottomSectionIndex];
  if (topSec === undefined || bottomSec === undefined) {
    throw new Error("Invalid section index for Upgrade");
  }
  const topUpgradesDone = p.upgradesDone.filter(
    (u) => Number(u.split(":")[0]) === params.topSectionIndex,
  ).length;
  const maxTopUpgrades = topSec.top.action === "trade" ? 1 : 2;
  if (topUpgradesDone >= maxTopUpgrades) {
    throw new Error(
      `Top section ${String(params.topSectionIndex)} already fully upgraded`,
    );
  }
  const bottomUpgradesDone = p.upgradesDone.filter(
    (u) => Number(u.split(":")[1]) === params.bottomSectionIndex,
  ).length;
  if (bottomUpgradesDone >= bottomSec.bottom.maxUpgrades) {
    throw new Error(
      `Bottom section ${String(params.bottomSectionIndex)} already fully upgraded`,
    );
  }
  const next = replacePlayer(state, {
    ...p,
    upgradesDone: [
      ...p.upgradesDone,
      `${String(params.topSectionIndex)}:${String(params.bottomSectionIndex)}`,
    ],
  });
  deltas.push({
    kind: "upgrade",
    seatIndex,
    description: `${p.displayName} upgraded top#${String(params.topSectionIndex)} / bottom#${String(params.bottomSectionIndex)}`,
  });
  return replacePlayer(
    next,
    checkAndGrantAutomaticStars(next, seatIndex, deltas),
  );
}

export function deployMechOnHex(
  state: CanonicalGameState,
  seatIndex: number,
  params: { readonly mechIndex: number; readonly hexId: HexId },
  deltas: LedgerDelta[],
): CanonicalGameState {
  const p = getPlayer(state, seatIndex);
  const ability = FACTIONS[p.faction].mechAbilities[params.mechIndex];
  if (ability === undefined) {
    throw new Error(`Invalid mechIndex ${String(params.mechIndex)}`);
  }
  const mechUnit = getPlayerUnits(state, seatIndex, "mech").find(
    (u) => u.mechIndex === params.mechIndex && u.location === null,
  );
  if (mechUnit === undefined) {
    throw new Error(`Mech #${String(params.mechIndex)} already deployed`);
  }
  const hex = getHexDef(params.hexId);
  if (hex.terrain === "home" || hex.terrain === "lake") {
    throw new Error(`Cannot deploy mech on ${hex.terrain}`);
  }
  let next: CanonicalGameState = {
    ...state,
    units: {
      ...state.units,
      [mechUnit.id]: { ...mechUnit, location: params.hexId },
    },
  };
  next = replacePlayer(next, {
    ...p,
    unlockedMechAbilities: [...p.unlockedMechAbilities, ability],
  });
  deltas.push({
    kind: "unit_spawn",
    seatIndex,
    description: `${p.displayName} deployed Mech (${ability}) on ${params.hexId}`,
    hexId: params.hexId,
  });
  return replacePlayer(
    next,
    checkAndGrantAutomaticStars(next, seatIndex, deltas),
  );
}

export function buildStructureOnHex(
  state: CanonicalGameState,
  seatIndex: number,
  params: { readonly kind: StructureKind; readonly hexId: HexId },
  deltas: LedgerDelta[],
): CanonicalGameState {
  const p = getPlayer(state, seatIndex);
  const struct = Object.values(state.structures).find(
    (s) =>
      s.ownerSeat === seatIndex &&
      s.kind === params.kind &&
      s.location === null,
  );
  if (struct === undefined) {
    throw new Error(`Structure ${params.kind} already built`);
  }
  const hex = getHexDef(params.hexId);
  if (
    hex.terrain === "home" ||
    hex.terrain === "lake" ||
    hex.terrain === "factory"
  ) {
    throw new Error(
      `Cannot build structure on ${hex.terrain} (${params.hexId})`,
    );
  }
  if (getStructureOnHex(state, params.hexId) !== null) {
    throw new Error(`Hex ${params.hexId} already has a structure`);
  }
  const controlled = new Set(getControlledHexIds(state, seatIndex));
  if (!controlled.has(params.hexId)) {
    throw new Error(`Cannot build on uncontrolled hex ${params.hexId}`);
  }
  const next: CanonicalGameState = {
    ...state,
    structures: {
      ...state.structures,
      [struct.id]: { ...struct, location: params.hexId },
    },
  };
  deltas.push({
    kind: "structure",
    seatIndex,
    description: `${p.displayName} built ${params.kind} on ${params.hexId}`,
    hexId: params.hexId,
  });
  return replacePlayer(
    next,
    checkAndGrantAutomaticStars(next, seatIndex, deltas),
  );
}

export function spawnWorkersOnHex(
  state: CanonicalGameState,
  seatIndex: number,
  params: { readonly amount: number; readonly hexId: HexId },
  deltas: LedgerDelta[],
): CanonicalGameState {
  const hex = getHexDef(params.hexId);
  if (hex.terrain === "home" || hex.terrain === "lake") {
    throw new Error(`Cannot place worker on ${hex.terrain} (${params.hexId})`);
  }
  const unplaced = getPlayerUnits(state, seatIndex, "worker").filter(
    (u) => u.location === null,
  );
  const toPlace = unplaced.slice(0, params.amount);
  if (toPlace.length === 0) return state;

  const nextUnits = { ...state.units };
  for (const w of toPlace) {
    nextUnits[w.id] = { ...w, location: params.hexId };
  }
  deltas.push({
    kind: "unit_spawn",
    seatIndex,
    description: `Placed ${String(toPlace.length)} Worker(s) on ${params.hexId}`,
    amount: toPlace.length,
    hexId: params.hexId,
  });
  const next = { ...state, units: nextUnits };
  return replacePlayer(
    next,
    checkAndGrantAutomaticStars(next, seatIndex, deltas),
  );
}
