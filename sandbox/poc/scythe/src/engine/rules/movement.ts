import {
  BOARD_HEXES,
  FACTORY_HEX_ID,
  LAKE_HEX_IDS,
  TUNNEL_HEX_IDS,
  getHexDef,
  isRiverBetween,
} from "#engine/data/board.ts";
import {
  type MovementCapabilities,
  canUnitCrossRiverTo,
  canUnitEnterLakes,
  getMaxMoveSteps,
  getMovementCapabilities,
  isInactiveHomeBase,
} from "#engine/rules/capabilities.ts";
import { getUnitsOnHex } from "#engine/rules/control.ts";
import type {
  CanonicalGameState,
  HexId,
  UnitEntity,
} from "#engine/types/state.ts";

export type ReachableDestination = {
  readonly hexId: HexId;
  readonly steps: number;
  readonly path: readonly HexId[];
  readonly triggersCombat: boolean;
  readonly retreatsEnemyWorkers: number;
};

type StepCtx = {
  readonly state: CanonicalGameState;
  readonly caps: MovementCapabilities;
  readonly unitKind: UnitEntity["kind"];
  readonly hasCarryCargo: boolean;
};

function getEnemyPresence(
  state: CanonicalGameState,
  seatIndex: number,
  hexId: HexId,
): { readonly hasCombatUnit: boolean; readonly workerCount: number } {
  const units = getUnitsOnHex(state, hexId).filter(
    (u) => u.ownerSeat !== seatIndex,
  );
  const hasCombatUnit = units.some(
    (u) => u.kind === "character" || u.kind === "mech",
  );
  const workerCount = units.filter((u) => u.kind === "worker").length;
  return { hasCombatUnit, workerCount };
}

function getTunnelNetworkHexes(
  state: CanonicalGameState,
  caps: MovementCapabilities,
): readonly HexId[] {
  const result = [...TUNNEL_HEX_IDS];
  if (!caps.hasMine) return result;
  for (const s of Object.values(state.structures)) {
    if (
      s.ownerSeat === caps.seatIndex &&
      s.kind === "mine" &&
      s.location !== null &&
      !result.includes(s.location)
    ) {
      result.push(s.location);
    }
  }
  return result;
}

function addMountainAndTunnelLinks(
  ctx: StepCtx,
  fromHexId: HexId,
  out: Set<HexId>,
): void {
  const tunnels = getTunnelNetworkHexes(ctx.state, ctx.caps);
  const isTunnelOrMine = tunnels.includes(fromHexId);
  if (isTunnelOrMine) {
    for (const t of tunnels) {
      if (t !== fromHexId) out.add(t);
    }
  }
  if (ctx.unitKind === "worker" || !ctx.caps.hasUnderpass) return;

  if (getHexDef(fromHexId).terrain === "mountain") {
    for (const t of tunnels) out.add(t);
  }
  if (isTunnelOrMine) {
    const mountains = BOARD_HEXES.filter((h) => h.terrain === "mountain");
    for (const m of mountains) out.add(m.id);
  }
}

function addTownshipLinks(fromHexId: HexId, out: Set<HexId>): void {
  if (getHexDef(fromHexId).terrain === "village") out.add(FACTORY_HEX_ID);
  if (fromHexId !== FACTORY_HEX_ID) return;
  for (const h of BOARD_HEXES) {
    if (h.terrain === "village") out.add(h.id);
  }
}

function addWayfareLinks(
  ctx: StepCtx,
  fromHexId: HexId,
  out: Set<HexId>,
): void {
  const homes = BOARD_HEXES.filter((h) => h.terrain === "home");
  for (const h of homes) {
    const ownOrInactive =
      h.homeFaction === ctx.caps.faction ||
      isInactiveHomeBase(ctx.state, h.homeFaction);
    if (ownOrInactive && h.id !== fromHexId) {
      out.add(h.id);
    }
  }
}

function addFactionSpecialLinks(
  ctx: StepCtx,
  fromHexId: HexId,
  out: Set<HexId>,
): void {
  if (ctx.unitKind === "worker") return;
  if (ctx.caps.hasSubmerge && getHexDef(fromHexId).terrain === "lake") {
    for (const lakeId of LAKE_HEX_IDS) {
      if (lakeId !== fromHexId) out.add(lakeId);
    }
  }
  if (ctx.caps.hasTownship) addTownshipLinks(fromHexId, out);
  if (ctx.caps.hasWayfare) addWayfareLinks(ctx, fromHexId, out);
}

function isStepEnterable(ctx: StepCtx, toHexId: HexId): boolean {
  const toHex = getHexDef(toHexId);
  if (toHex.terrain === "home") {
    const isOwnHome = toHex.homeFaction === ctx.caps.faction;
    const isWayfareTarget =
      ctx.unitKind !== "worker" &&
      ctx.caps.hasWayfare &&
      isInactiveHomeBase(ctx.state, toHex.homeFaction);
    return isOwnHome || isWayfareTarget;
  }
  if (toHex.terrain === "lake") {
    if (!canUnitEnterLakes(ctx.caps, ctx.unitKind)) return false;
    if (ctx.hasCarryCargo && ctx.unitKind === "mech" && !ctx.caps.hasSwim) {
      return ctx.caps.hasSubmerge;
    }
  }
  return true;
}

function getDirectStepNeighbors(
  ctx: StepCtx,
  fromHexId: HexId,
): readonly HexId[] {
  const fromHex = getHexDef(fromHexId);
  const candidates = new Set<HexId>();

  for (const nbId of Object.values(fromHex.neighbors)) {
    const toHex = getHexDef(nbId);
    const riverBlocked =
      isRiverBetween(fromHexId, nbId) &&
      !canUnitCrossRiverTo(
        ctx.caps,
        ctx.unitKind,
        fromHex.terrain,
        toHex.terrain,
      );
    if (!riverBlocked) {
      candidates.add(nbId);
    }
  }

  addMountainAndTunnelLinks(ctx, fromHexId, candidates);
  addFactionSpecialLinks(ctx, fromHexId, candidates);

  return [...candidates].filter((toHexId) => isStepEnterable(ctx, toHexId));
}

function mustStopUponEntering(
  state: CanonicalGameState,
  seatIndex: number,
  unitKind: UnitEntity["kind"],
  hexId: HexId,
): boolean {
  const enemy = getEnemyPresence(state, seatIndex, hexId);
  return (
    enemy.hasCombatUnit ||
    enemy.workerCount > 0 ||
    (unitKind === "character" && state.encounterTokens.includes(hexId))
  );
}

type SearchFrontier = {
  readonly originHexId: HexId;
  readonly current: { readonly hexId: HexId; readonly path: readonly HexId[] };
  readonly best: Map<HexId, ReachableDestination>;
  readonly queue: { readonly hexId: HexId; readonly path: readonly HexId[] }[];
};

function expandFrontierNode(ctx: StepCtx, frontier: SearchFrontier): void {
  const stepsUsed = frontier.current.path.length - 1;
  const neighbors = getDirectStepNeighbors(ctx, frontier.current.hexId);
  for (const nextId of neighbors) {
    if (nextId === frontier.originHexId) continue;
    const nextSteps = stepsUsed + 1;
    const existing = frontier.best.get(nextId);
    if (existing !== undefined && existing.steps <= nextSteps) continue;

    const enemy = getEnemyPresence(ctx.state, ctx.caps.seatIndex, nextId);
    const workerBlocked =
      ctx.unitKind === "worker" &&
      (enemy.hasCombatUnit || enemy.workerCount > 0);
    if (workerBlocked) continue;

    const dest: ReachableDestination = {
      hexId: nextId,
      steps: nextSteps,
      path: [...frontier.current.path, nextId],
      triggersCombat: enemy.hasCombatUnit,
      retreatsEnemyWorkers: enemy.hasCombatUnit ? 0 : enemy.workerCount,
    };
    frontier.best.set(nextId, dest);
    frontier.queue.push({ hexId: nextId, path: dest.path });
  }
}

export function computeReachableHexes(
  state: CanonicalGameState,
  seatIndex: number,
  unitId: string,
  options?: {
    readonly isFactoryMove?: boolean;
    readonly remainingSteps?: number;
    readonly hasCarryCargo?: boolean;
  },
): ReadonlyMap<HexId, ReachableDestination> {
  const unit = state.units[unitId];
  if (unit?.ownerSeat !== seatIndex || unit.location === null) {
    return new Map();
  }
  const caps = getMovementCapabilities(state, seatIndex);
  const maxSteps = getMaxMoveSteps(
    caps,
    unit.kind,
    options?.isFactoryMove ?? false,
  );
  const ctx: StepCtx = {
    state,
    caps,
    unitKind: unit.kind,
    hasCarryCargo: options?.hasCarryCargo ?? false,
  };

  const best = new Map<HexId, ReachableDestination>();
  const queue: { readonly hexId: HexId; readonly path: readonly HexId[] }[] = [
    { hexId: unit.location, path: [unit.location] },
  ];

  while (queue.length > 0) {
    const current = queue.shift();
    if (current === undefined) break;
    const stepsUsed = current.path.length - 1;
    if (stepsUsed >= Math.min(maxSteps, options?.remainingSteps ?? maxSteps))
      continue;
    if (
      stepsUsed > 0 &&
      mustStopUponEntering(state, seatIndex, unit.kind, current.hexId)
    ) {
      continue;
    }
    expandFrontierNode(ctx, {
      originHexId: unit.location,
      current,
      best,
      queue,
    });
  }

  return best;
}

export function getRetreatHexForUnit(
  state: CanonicalGameState,
  seatIndex: number,
  unit: UnitEntity,
  fromHexId: HexId,
): HexId {
  const player = state.players[seatIndex];
  if (player === undefined) {
    throw new Error(`Unknown seatIndex: ${String(seatIndex)}`);
  }
  const caps = getMovementCapabilities(state, seatIndex);
  if (unit.kind !== "worker" && caps.hasSeawalk) {
    const fromHex = getHexDef(fromHexId);
    for (const nbId of Object.values(fromHex.neighbors)) {
      if (getHexDef(nbId).terrain !== "lake") continue;
      const enemy = getEnemyPresence(state, seatIndex, nbId);
      if (!enemy.hasCombatUnit && enemy.workerCount === 0) {
        return nbId;
      }
    }
  }
  const homeHex = BOARD_HEXES.find((h) => h.homeFaction === player.faction);
  if (homeHex === undefined) {
    throw new Error(`Home base missing for ${player.faction}`);
  }
  return homeHex.id;
}
