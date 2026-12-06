import { productionMill, TERRAIN_OUTPUT } from "#engine/rules/production.ts";
import { bottomQuote, topSocketOpen } from "#engine/rules/mat-upgrades.ts";
import { BOARD_HEXES, FACTORY_HEX_ID, getHexDef } from "#engine/data/board.ts";
import {
  BOTTOM_RESOURCE_COST_TYPE,
  PLAYER_MATS,
} from "#engine/data/player-mats.ts";
import {
  getControlledHexIds,
  getControlledResources,
  getPlayerBuiltStructures,
  getPlayerDeployedUnits,
  getPlayerUnits,
  getPlayerWorkerHexIds,
  getResourcesOnHex,
  getStructureOnHex,
  getUnitsOnHex,
} from "#engine/rules/control.ts";
import { getPlayer } from "#engine/rules/helpers.ts";
import { computeReachableHexes } from "#engine/rules/movement.ts";
import { evaluateStructureBonusCount } from "#engine/rules/scoring.ts";
import type { ScytheCommand } from "#engine/types/commands.ts";
import type { ResourceType } from "#engine/types/effects.ts";
import type {
  AiDifficulty,
  BottomActionId,
  CanonicalGameState,
  HexId,
  StructureKind,
} from "#engine/types/state.ts";

type MutableMoveStep = {
  unitId: string;
  toHexId: string;
  carriedWorkerIds: string[];
  carriedResourceIds: string[];
};

const TERRAIN_RESOURCE: Readonly<Partial<Record<string, ResourceType>>> = {
  farm: "food",
  forest: "wood",
  mountain: "metal",
  tundra: "oil",
};

export function aiHashNoise(
  seed: number,
  seq: number,
  seatIndex: number,
  salt: number,
): number {
  let h = (seed ^ 0x9e_37_79_b9) >>> 0;
  h = Math.imul(h ^ (seq + 1), 0x85_eb_ca_6b) >>> 0;
  h = Math.imul(h ^ (seatIndex + 7), 0xc2_b2_ae_35) >>> 0;
  h = Math.imul(h ^ (salt + 13), 0x27_d4_eb_2f) >>> 0;
  h = (h ^ (h >>> 15)) >>> 0;
  return (h % 2001) / 1000 - 1;
}

export function getBottomCost(
  state: CanonicalGameState,
  seatIndex: number,
  sectionIndex: number,
): {
  readonly action: BottomActionId;
  readonly cost: number;
  readonly coinReward: number;
} {
  const player = getPlayer(state, seatIndex);
  const sec = PLAYER_MATS[player.playerMat].sections[sectionIndex];
  if (sec === undefined)
    throw new Error(`Invalid sectionIndex ${String(sectionIndex)}`);
  return bottomQuote(player, sec, state.config);
}

export function getTopUpgradeCount(
  state: CanonicalGameState,
  seatIndex: number,
  sectionIndex: number,
): number {
  return getPlayer(state, seatIndex).upgradesDone.filter(
    (u) => Number(u.split(":")[0]) === sectionIndex,
  ).length;
}

export function countControlledByType(
  state: CanonicalGameState,
  seatIndex: number,
): Record<ResourceType, number> {
  const owned: Record<ResourceType, number> = {
    food: 0,
    wood: 0,
    metal: 0,
    oil: 0,
  };
  for (const r of getControlledResources(state, seatIndex)) owned[r.type] += 1;
  return owned;
}

export function hasRemainingBottomWork(
  state: CanonicalGameState,
  seatIndex: number,
  action: BottomActionId,
): boolean {
  const player = getPlayer(state, seatIndex);
  if (action === "upgrade") return player.upgradesDone.length < 6;
  if (action === "deploy")
    return getPlayerDeployedUnits(state, seatIndex, "mech").length < 4;
  if (action === "build")
    return getPlayerBuiltStructures(state, seatIndex).length < 4;
  return player.enlistedBonuses.length < 4;
}

export function getNeededResourceDemand(
  state: CanonicalGameState,
  seatIndex: number,
): Readonly<Record<ResourceType, number>> {
  const player = getPlayer(state, seatIndex);
  const owned = countControlledByType(state, seatIndex);
  const demand: Record<ResourceType, number> = {
    food: 0,
    wood: 0,
    metal: 0,
    oil: 0,
  };
  for (const sec of PLAYER_MATS[player.playerMat].sections) {
    const info = getBottomCost(state, seatIndex, sec.sectionIndex);
    if (!hasRemainingBottomWork(state, seatIndex, info.action)) continue;
    const rType = BOTTOM_RESOURCE_COST_TYPE[info.action];
    const deficit = Math.max(0, info.cost - owned[rType]);
    if (deficit > 0) demand[rType] += 6 - Math.min(4, deficit);
  }
  return demand;
}

export function pickCheapestPaidResources(
  state: CanonicalGameState,
  seatIndex: number,
  amount: number,
  requiredType: ResourceType | "any",
): readonly string[] {
  if (amount <= 0) return [];
  const controlled = getControlledResources(state, seatIndex);
  const filtered =
    requiredType === "any"
      ? controlled
      : controlled.filter((r) => r.type === requiredType);
  return [...filtered]
    .toSorted((a, b) => a.id.localeCompare(b.id))
    .slice(0, amount)
    .map((r) => r.id);
}

export function scoreStructurePlacement(
  state: CanonicalGameState,
  seatIndex: number,
  hexId: HexId,
  kind: StructureKind,
): number {
  const hex = getHexDef(hexId);
  if (
    hex.terrain === "home" ||
    hex.terrain === "lake" ||
    hex.terrain === "factory"
  )
    return -1000;
  if (getStructureOnHex(state, hexId) !== null) return -1000;
  const before = evaluateStructureBonusCount(state, seatIndex);
  const existing = state.structures[`s_${String(seatIndex)}_${kind}`];
  const simulated: CanonicalGameState =
    existing === undefined
      ? state
      : {
          ...state,
          structures: {
            ...state.structures,
            [existing.id]: { ...existing, location: hexId },
          },
        };
  let score = (evaluateStructureBonusCount(simulated, seatIndex) - before) * 8;
  if (kind === "mill") {
    const workersHere = getUnitsOnHex(state, hexId).filter(
      (u) => u.ownerSeat === seatIndex && u.kind === "worker",
    ).length;
    score += workersHere * 2 + (hex.terrain === "village" ? 3 : 4);
  }
  return hex.isTunnel ? score + 2 : score;
}

function getOverlapBlockedHexes(
  state: CanonicalGameState,
  seatIndex: number,
): ReadonlySet<HexId> {
  const prior = state.turn.overlapPriorSeat;
  if (prior === null || prior === seatIndex) return new Set();
  const blocked = new Set<HexId>();
  for (const u of getPlayerUnits(state, prior))
    if (u.location !== null) blocked.add(u.location);
  for (const s of Object.values(state.structures))
    if (s.ownerSeat === prior && s.location !== null) blocked.add(s.location);
  return blocked;
}

function terrainResourceScore(
  terrain: string,
  demand: Readonly<Record<ResourceType, number>>,
  deployedWorkers: number,
): number {
  const resType = TERRAIN_RESOURCE[terrain];
  if (resType !== undefined) return demand[resType] * 2;
  if (terrain !== "village") return 0;
  return deployedWorkers < 4 ? 7 : deployedWorkers < 6 ? 2 : 1;
}

function scoreWorkerMove(params: {
  readonly state: CanonicalGameState;
  readonly seatIndex: number;
  readonly fromHexId: HexId;
  readonly destHexId: HexId;
  readonly demand: Readonly<Record<ResourceType, number>>;
}): number {
  const { state, seatIndex, fromHexId, destHexId, demand } = params;
  const hex = getHexDef(destHexId);
  const fromHex = getHexDef(fromHexId);
  const deployedWorkers = getPlayerDeployedUnits(
    state,
    seatIndex,
    "worker",
  ).length;
  const workersAtDest = getUnitsOnHex(state, destHexId).filter(
    (u) => u.ownerSeat === seatIndex && u.kind === "worker",
  ).length;
  const workersAtFrom = getUnitsOnHex(state, fromHexId).filter(
    (u) => u.ownerSeat === seatIndex && u.kind === "worker",
  ).length;
  const destYield = terrainResourceScore(hex.terrain, demand, deployedWorkers);
  const fromYield = terrainResourceScore(
    fromHex.terrain,
    demand,
    deployedWorkers,
  );
  const allWorkerHexesBuilt = getPlayerWorkerHexIds(state, seatIndex).every(
    (wHex) =>
      getStructureOnHex(state, wHex) !== null ||
      getHexDef(wHex).terrain === "factory",
  );
  const canBuild =
    getPlayerBuiltStructures(state, seatIndex).length < 4 &&
    getStructureOnHex(state, destHexId) === null &&
    hex.terrain !== "home" &&
    hex.terrain !== "lake" &&
    hex.terrain !== "factory";
  const needBuildHex = canBuild ? (allWorkerHexesBuilt ? 24 : 8) : 0;
  const surplusOnFrom =
    workersAtFrom >= 2 ||
    (fromHex.terrain === "village" && deployedWorkers >= 5);
  const leavingPenalty =
    !surplusOnFrom && workersAtFrom <= 1 && fromYield > 0 ? fromYield + 3 : 0;
  const emptyRes =
    surplusOnFrom &&
    workersAtDest === 0 &&
    TERRAIN_RESOURCE[hex.terrain] !== undefined
      ? 12
      : 0;
  const crowding = workersAtDest >= 2 ? workersAtDest * 5 : 0;
  return destYield + needBuildHex + emptyRes - leavingPenalty - crowding;
}

function scoreCombatMove(params: {
  readonly state: CanonicalGameState;
  readonly seatIndex: number;
  readonly destHexId: HexId;
  readonly difficulty: AiDifficulty;
}): number {
  const { state, seatIndex, destHexId, difficulty } = params;
  const player = getPlayer(state, seatIndex);
  const enemyUnits = getUnitsOnHex(state, destHexId).filter(
    (u) => u.ownerSeat !== seatIndex,
  );
  const enemyPower = state.players[enemyUnits[0]?.ownerSeat ?? -1]?.power ?? 0;
  const enemyWorkers = enemyUnits.filter((u) => u.kind === "worker").length;
  const popRisk =
    enemyWorkers > 0 &&
    !player.unlockedMechAbilities.includes("camaraderie") &&
    getPlayerDeployedUnits(state, seatIndex, "worker").length >= 6 &&
    player.popularity <= enemyWorkers;
  const canCombatStar =
    player.faction === "saxony" ||
    player.stars.filter((s) => s === "combat").length < 2;
  if (
    !canCombatStar ||
    player.power < 2 ||
    (popRisk && player.stars.length < 5)
  )
    return -30;
  const adv = player.power + player.combatCardIds.length * 2 - enemyPower;
  const endgame = player.stars.length >= 3 && player.power >= 5 ? 12 : 0;
  if (difficulty === "medium") return (adv >= 1 ? 26 : -20) + endgame;
  return (adv >= -1 ? 16 : -12) + endgame;
}

function scoreUnitSpecificBonus(params: {
  readonly state: CanonicalGameState;
  readonly seatIndex: number;
  readonly unitKind: "character" | "mech" | "worker";
  readonly fromHexId: HexId;
  readonly destHexId: HexId;
  readonly controller: number | null;
  readonly demand: Readonly<Record<ResourceType, number>>;
  readonly carryingCount: number;
}): number {
  const {
    state,
    seatIndex,
    unitKind,
    fromHexId,
    destHexId,
    controller,
    demand,
    carryingCount,
  } = params;
  const player = getPlayer(state, seatIndex);
  let bonus = 0;
  if (unitKind === "character" && state.encounterTokens.includes(destHexId))
    bonus += 38;
  if (
    destHexId === FACTORY_HEX_ID &&
    player.factoryCardId === null &&
    state.factoryPool.length > 0
  ) {
    bonus += unitKind === "character" ? 34 : 3;
  }
  if (
    destHexId === FACTORY_HEX_ID &&
    player.factoryCardId !== null &&
    player.stars.length >= 4
  )
    bonus += 12;
  if (unitKind === "worker")
    return (
      bonus +
      scoreWorkerMove({ state, seatIndex, fromHexId, destHexId, demand })
    );
  if (unitKind === "mech") {
    bonus += carryingCount * 4;
    if (controller !== seatIndex && player.stars.length >= 4) bonus += 6;
  }
  return bonus;
}

function scoreDestinationHex(params: {
  readonly state: CanonicalGameState;
  readonly seatIndex: number;
  readonly unitKind: "character" | "mech" | "worker";
  readonly fromHexId: HexId;
  readonly destHexId: HexId;
  readonly triggersCombat: boolean;
  readonly retreatsEnemyWorkers: number;
  readonly difficulty: AiDifficulty;
  readonly demand: Readonly<Record<ResourceType, number>>;
  readonly carryingCount: number;
}): number {
  const {
    state,
    seatIndex,
    unitKind,
    fromHexId,
    destHexId,
    triggersCombat,
    retreatsEnemyWorkers,
    difficulty,
    demand,
    carryingCount,
  } = params;
  const player = getPlayer(state, seatIndex);
  const controller = getUnitsOnHex(state, destHexId)[0]?.ownerSeat ?? null;
  let score = controller === null ? 4 : controller === seatIndex ? -2 : 2;
  score += scoreUnitSpecificBonus({
    state,
    seatIndex,
    unitKind,
    fromHexId,
    destHexId,
    controller,
    demand,
    carryingCount,
  });
  if (retreatsEnemyWorkers > 0) {
    const prodStarving =
      getPlayerDeployedUnits(state, seatIndex, "worker").length >= 6 &&
      player.popularity <= retreatsEnemyWorkers + 1;
    score -= prodStarving
      ? 35
      : player.popularity >= 5
        ? retreatsEnemyWorkers * 8
        : retreatsEnemyWorkers * 3;
  }
  if (triggersCombat)
    score += scoreCombatMove({ state, seatIndex, destHexId, difficulty });
  return score;
}

function buildCarryPayload(params: {
  readonly state: CanonicalGameState;
  readonly seatIndex: number;
  readonly fromHexId: HexId;
  readonly usedWorkers: ReadonlySet<string>;
  readonly usedResources: ReadonlySet<string>;
}): { readonly workerIds: string[]; readonly resourceIds: string[] } {
  const workerIds = getUnitsOnHex(params.state, params.fromHexId)
    .filter(
      (u) =>
        u.ownerSeat === params.seatIndex &&
        u.kind === "worker" &&
        !params.usedWorkers.has(u.id),
    )
    .slice(0, 2)
    .map((u) => u.id);
  const resourceIds = getResourcesOnHex(params.state, params.fromHexId)
    .filter((r) => !params.usedResources.has(r.id))
    .slice(0, 3)
    .map((r) => r.id);
  return { workerIds, resourceIds };
}

function selectDisjointSteps(
  state: CanonicalGameState,
  seatIndex: number,
  candidates: readonly {
    readonly step: MutableMoveStep;
    readonly score: number;
  }[],
  maxUnits: number,
): MutableMoveStep[] {
  const chosen: MutableMoveStep[] = [];
  const movedOrCarried = new Set<string>();
  const usedResources = new Set<string>();
  const targetedCombats = new Set<string>();
  for (const item of [...candidates].toSorted((a, b) => b.score - a.score)) {
    if (chosen.length >= maxUnits) break;
    if (
      movedOrCarried.has(item.step.unitId) ||
      targetedCombats.has(item.step.toHexId)
    )
      continue;
    const wIds = item.step.carriedWorkerIds.filter(
      (id) => !movedOrCarried.has(id),
    );
    const rIds = item.step.carriedResourceIds.filter(
      (id) => !usedResources.has(id),
    );
    chosen.push({
      unitId: item.step.unitId,
      toHexId: item.step.toHexId,
      carriedWorkerIds: wIds,
      carriedResourceIds: rIds,
    });
    movedOrCarried.add(item.step.unitId);
    for (const id of wIds) movedOrCarried.add(id);
    for (const id of rIds) usedResources.add(id);
    if (
      getUnitsOnHex(state, item.step.toHexId).some(
        (u) => u.ownerSeat !== seatIndex,
      )
    )
      targetedCombats.add(item.step.toHexId);
  }
  return chosen;
}

function pickBestDestForUnit(params: {
  readonly state: CanonicalGameState;
  readonly seatIndex: number;
  readonly unit: ReturnType<typeof getPlayerDeployedUnits>[number];
  readonly difficulty: AiDifficulty;
  readonly demand: Readonly<Record<ResourceType, number>>;
  readonly blocked: ReadonlySet<HexId>;
  readonly usedW: ReadonlySet<string>;
  readonly usedR: ReadonlySet<string>;
  readonly salt: number;
}): { readonly step: MutableMoveStep; readonly score: number } | null {
  const {
    state,
    seatIndex,
    unit,
    difficulty,
    demand,
    blocked,
    usedW,
    usedR,
    salt,
  } = params;
  if (unit.location === null) return null;
  const overlapActive =
    state.turn.overlapPriorSeat !== null &&
    state.turn.overlapPriorSeat !== seatIndex;
  const carry =
    difficulty === "medium" && unit.kind === "mech"
      ? buildCarryPayload({
          state,
          seatIndex,
          fromHexId: unit.location,
          usedWorkers: usedW,
          usedResources: usedR,
        })
      : { workerIds: [], resourceIds: [] };
  const reachable = computeReachableHexes(state, seatIndex, unit.id, {
    hasCarryCargo: carry.workerIds.length > 0 || carry.resourceIds.length > 0,
  });
  let bestDest: MutableMoveStep | null = null;
  let bestScore = -999;
  for (const dest of reachable.values()) {
    const overlapBlocked =
      overlapActive &&
      (dest.triggersCombat ||
        dest.retreatsEnemyWorkers > 0 ||
        (unit.kind === "character" &&
          state.encounterTokens.includes(dest.hexId)));
    if (overlapBlocked || blocked.has(dest.hexId)) continue;
    const base = scoreDestinationHex({
      state,
      seatIndex,
      unitKind: unit.kind,
      fromHexId: unit.location,
      destHexId: dest.hexId,
      triggersCombat: dest.triggersCombat,
      retreatsEnemyWorkers: dest.retreatsEnemyWorkers,
      difficulty,
      demand,
      carryingCount: carry.workerIds.length + carry.resourceIds.length,
    });
    const score =
      difficulty === "easy"
        ? base *
          (1 +
            0.35 *
              aiHashNoise(state.seed, state.seq, seatIndex, salt + dest.steps))
        : base;
    if (score > bestScore) {
      bestScore = score;
      bestDest = {
        unitId: unit.id,
        toHexId: dest.hexId,
        carriedWorkerIds: [...carry.workerIds],
        carriedResourceIds: [...carry.resourceIds],
      };
    }
  }
  return bestDest !== null && bestScore > 2
    ? { step: bestDest, score: bestScore }
    : null;
}

export function planTopMove(
  state: CanonicalGameState,
  seatIndex: number,
  sectionIndex: number,
  difficulty: AiDifficulty,
): ScytheCommand {
  const player = getPlayer(state, seatIndex);
  const section = PLAYER_MATS[player.playerMat].sections[sectionIndex];
  const maxUnits =
    section && topSocketOpen(player, section, "move", state.config) ? 3 : 2;
  const demand = getNeededResourceDemand(state, seatIndex);
  const blocked = getOverlapBlockedHexes(state, seatIndex);
  const candidates: {
    readonly step: MutableMoveStep;
    readonly score: number;
  }[] = [];
  const usedW = new Set<string>();
  const usedR = new Set<string>();

  for (const unit of getPlayerDeployedUnits(state, seatIndex)) {
    const pick = pickBestDestForUnit({
      state,
      seatIndex,
      unit,
      difficulty,
      demand,
      blocked,
      usedW,
      usedR,
      salt: candidates.length,
    });
    if (pick !== null) candidates.push(pick);
  }

  const chosenSteps = selectDisjointSteps(
    state,
    seatIndex,
    candidates,
    maxUnits,
  );
  if (chosenSteps.length === 0)
    return { type: "TOP_MOVE", seatIndex, mode: "gain_coin", steps: [] };
  const charId = getPlayerUnits(state, seatIndex, "character")[0]?.id;
  const charTrigger = chosenSteps.some(
    (s) =>
      s.unitId === charId &&
      (state.encounterTokens.includes(s.toHexId) ||
        (s.toHexId === FACTORY_HEX_ID && player.factoryCardId === null)),
  );
  return !charTrigger && player.coins === 0
    ? { type: "TOP_MOVE", seatIndex, mode: "gain_coin", steps: [] }
    : { type: "TOP_MOVE", seatIndex, mode: "move", steps: chosenSteps };
}

export function planTopProduce(
  state: CanonicalGameState,
  seatIndex: number,
  sectionIndex: number,
): ScytheCommand | null {
  const player = getPlayer(state, seatIndex);
  const deployedWorkers = getPlayerDeployedUnits(
    state,
    seatIndex,
    "worker",
  ).length;
  if (
    player.power < (deployedWorkers >= 4 ? 1 : 0) ||
    player.popularity < (deployedWorkers >= 6 ? 1 : 0) ||
    player.coins < (deployedWorkers >= 8 ? 1 : 0)
  ) {
    return null;
  }
  const mill = productionMill(state, seatIndex);
  const workerHexes = getPlayerWorkerHexIds(state, seatIndex).filter(
    (id) =>
      state.config.matRulesVersion === 1 ||
      (id !== mill && TERRAIN_OUTPUT[getHexDef(id).terrain] !== undefined),
  );
  if (mill === null && workerHexes.length === 0) return null;
  const section = PLAYER_MATS[player.playerMat].sections[sectionIndex];
  const maxHexes =
    section && topSocketOpen(player, section, "produce", state.config) ? 3 : 2;
  const demand = getNeededResourceDemand(state, seatIndex);
  const delay8 =
    deployedWorkers >= 4 &&
    deployedWorkers < 8 &&
    (player.popularity < 3 || player.coins < 3 || player.power < 2);
  const owned = countControlledByType(state, seatIndex);
  const onlyVillages = workerHexes.every(
    (h) => getHexDef(h).terrain === "village",
  );

  const scored = workerHexes
    .filter((hexId) => {
      const terrain = getHexDef(hexId).terrain;
      if (terrain === "village")
        return deployedWorkers < 8 && (!delay8 || onlyVillages);
      const rType = TERRAIN_RESOURCE[terrain];
      return rType === undefined || owned[rType] < 6;
    })
    .map((hexId) => {
      const count = getUnitsOnHex(state, hexId).filter(
        (u) => u.ownerSeat === seatIndex && u.kind === "worker",
      ).length;
      const terrain = getHexDef(hexId).terrain;
      const effective =
        terrain === "village" ? Math.min(count, 8 - deployedWorkers) : count;
      return {
        hexId,
        score:
          effective *
          Math.max(1, terrainResourceScore(terrain, demand, deployedWorkers)),
        yieldCount: effective,
      };
    })
    .filter((item) => item.yieldCount > 0)
    .toSorted((a, b) => b.score - a.score)
    .slice(0, maxHexes)
    .map((item) => item.hexId);

  return mill === null && scored.length === 0
    ? null
    : { type: "TOP_PRODUCE", seatIndex, hexIds: scored };
}

export function planTopTrade(
  state: CanonicalGameState,
  seatIndex: number,
  difficulty: AiDifficulty,
): ScytheCommand | null {
  const player = getPlayer(state, seatIndex);
  if (player.coins < 1) return null;
  const workerHexes = getPlayerWorkerHexIds(state, seatIndex);
  const targetHex = workerHexes[0];
  if (targetHex === undefined)
    return {
      type: "TOP_TRADE",
      seatIndex,
      choice: "popularity",
      resourcePlacements: [],
    };

  const selected = state.turn.selectedSectionIndex;
  let columnType: ResourceType | null = null;
  if (selected === 0 || selected === 1 || selected === 2 || selected === 3) {
    const info = getBottomCost(state, seatIndex, selected);
    if (hasRemainingBottomWork(state, seatIndex, info.action))
      columnType = BOTTOM_RESOURCE_COST_TYPE[info.action];
  }
  const deployedWorkers = getPlayerDeployedUnits(
    state,
    seatIndex,
    "worker",
  ).length;
  const wantPop =
    columnType === null &&
    ((deployedWorkers >= 6 && player.popularity === 0) ||
      (!player.stars.includes("popularity") && player.popularity >= 15) ||
      (difficulty === "medium" &&
        (player.popularity === 6 || player.popularity === 12)));
  if (wantPop)
    return {
      type: "TOP_TRADE",
      seatIndex,
      choice: "popularity",
      resourcePlacements: [],
    };

  const demand = getNeededResourceDemand(state, seatIndex);
  const owned = countControlledByType(state, seatIndex);
  const ranked = (["food", "wood", "metal", "oil"] as const).toSorted(
    (a, b) => demand[b] - demand[a] || owned[a] - owned[b],
  );
  const chosenType = columnType ?? ranked[0] ?? "food";
  return {
    type: "TOP_TRADE",
    seatIndex,
    choice: "resources",
    resourcePlacements: [
      { resourceType: chosenType, hexId: targetHex },
      { resourceType: chosenType, hexId: targetHex },
    ],
  };
}

function findBestFactoryDestForUnit(params: {
  readonly state: CanonicalGameState;
  readonly seatIndex: number;
  readonly unit: ReturnType<typeof getPlayerDeployedUnits>[number];
  readonly demand: Readonly<Record<ResourceType, number>>;
  readonly blocked: ReadonlySet<HexId>;
  readonly overlapActive: boolean;
}): HexId | null {
  const { state, seatIndex, unit, demand, blocked, overlapActive } = params;
  if (unit.location === null) return null;
  let bestHex: HexId | null = null;
  let bestScore = 2;
  for (const dest of computeReachableHexes(state, seatIndex, unit.id, {
    isFactoryMove: true,
  }).values()) {
    const invalidOverlap =
      overlapActive && (dest.triggersCombat || dest.retreatsEnemyWorkers > 0);
    if (invalidOverlap || blocked.has(dest.hexId)) continue;
    const score = scoreDestinationHex({
      state,
      seatIndex,
      unitKind: unit.kind,
      fromHexId: unit.location,
      destHexId: dest.hexId,
      triggersCombat: dest.triggersCombat,
      retreatsEnemyWorkers: dest.retreatsEnemyWorkers,
      difficulty: "medium",
      demand,
      carryingCount: 0,
    });
    if (score > bestScore) {
      bestScore = score;
      bestHex = dest.hexId;
    }
  }
  return bestHex;
}

export function planFactoryMove(
  state: CanonicalGameState,
  seatIndex: number,
): ScytheCommand {
  const demand = getNeededResourceDemand(state, seatIndex);
  const blocked = getOverlapBlockedHexes(state, seatIndex);
  const overlapActive =
    state.turn.overlapPriorSeat !== null &&
    state.turn.overlapPriorSeat !== seatIndex;
  for (const unit of getPlayerDeployedUnits(state, seatIndex)) {
    const bestHex = findBestFactoryDestForUnit({
      state,
      seatIndex,
      unit,
      demand,
      blocked,
      overlapActive,
    });
    if (bestHex !== null) {
      return {
        type: "BOTTOM_FACTORY_MOVE",
        seatIndex,
        unitId: unit.id,
        toHexId: bestHex,
        carriedWorkerIds: [],
        carriedResourceIds: [],
      };
    }
  }
  return { type: "END_TURN", seatIndex };
}

export function pickBestControlledStructureHex(
  state: CanonicalGameState,
  seatIndex: number,
  kind: StructureKind,
): HexId | null {
  let bestHex: HexId | null = null;
  let bestScore = -999;
  for (const hexId of getControlledHexIds(state, seatIndex)) {
    const score = scoreStructurePlacement(state, seatIndex, hexId, kind);
    if (score > bestScore) {
      bestScore = score;
      bestHex = hexId;
    }
  }
  return bestScore <= -500 ? null : bestHex;
}

export function pickValidBoardPlacementHex(
  state: CanonicalGameState,
  seatIndex: number,
  placement: "characterHex" | "anyWorkerHex" | "controlledHex",
  forStructure: boolean,
): HexId | undefined {
  if (placement === "characterHex")
    return (
      getPlayerUnits(state, seatIndex, "character")[0]?.location ?? undefined
    );
  const pool =
    placement === "anyWorkerHex"
      ? getPlayerWorkerHexIds(state, seatIndex)
      : getControlledHexIds(state, seatIndex);
  for (const hexId of pool) {
    const hex = getHexDef(hexId);
    if (hex.terrain === "home" || hex.terrain === "lake") continue;
    if (
      forStructure &&
      (hex.terrain === "factory" || getStructureOnHex(state, hexId) !== null)
    )
      continue;
    return hexId;
  }
  return BOARD_HEXES.find((h) => h.terrain === "farm")?.id;
}
