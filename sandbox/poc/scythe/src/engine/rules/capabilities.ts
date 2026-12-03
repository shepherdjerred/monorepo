import { FACTIONS } from "#engine/data/factions.ts";
import { getPlayerBuiltStructures } from "#engine/rules/control.ts";
import type {
  CanonicalGameState,
  PlayerState,
  TerrainId,
  UnitKind,
} from "#engine/types/state.ts";

export type MovementCapabilities = {
  readonly seatIndex: number;
  readonly faction: PlayerState["faction"];
  readonly hasSpeed: boolean;
  readonly hasRiverwalk: boolean;
  readonly riverwalkTerrains: readonly [TerrainId, TerrainId];
  readonly hasSubmerge: boolean;
  readonly hasUnderpass: boolean;
  readonly hasWayfare: boolean;
  readonly hasTownship: boolean;
  readonly hasSeawalk: boolean;
  readonly hasSwim: boolean;
  readonly hasMine: boolean;
};

export function getMovementCapabilities(
  state: CanonicalGameState,
  seatIndex: number,
): MovementCapabilities {
  const player = state.players[seatIndex];
  if (player === undefined) {
    throw new Error(`Unknown seatIndex: ${String(seatIndex)}`);
  }
  const factionDef = FACTIONS[player.faction];
  const unlocked = new Set(player.unlockedMechAbilities);
  const built = getPlayerBuiltStructures(state, seatIndex);
  const hasMine = built.some((s) => s.kind === "mine");

  return {
    seatIndex,
    faction: player.faction,
    hasSpeed: unlocked.has("speed"),
    hasRiverwalk: unlocked.has("riverwalk"),
    riverwalkTerrains: factionDef.riverwalkTerrains,
    hasSubmerge: unlocked.has("submerge"),
    hasUnderpass: unlocked.has("underpass"),
    hasWayfare: unlocked.has("wayfare"),
    hasTownship: unlocked.has("township"),
    hasSeawalk: unlocked.has("seawalk"),
    hasSwim: player.faction === "nordic",
    hasMine,
  };
}

export function getMaxMoveSteps(
  caps: MovementCapabilities,
  unitKind: UnitKind,
  isFactoryMove: boolean,
): number {
  const base = isFactoryMove ? 2 : 1;
  if (unitKind === "worker") return base;
  return caps.hasSpeed ? base + 1 : base;
}

export function canUnitEnterLakes(
  caps: MovementCapabilities,
  unitKind: UnitKind,
): boolean {
  return unitKind === "worker"
    ? caps.hasSwim
    : caps.hasSubmerge || caps.hasSeawalk;
}

export function canUnitCrossRiverTo(
  caps: MovementCapabilities,
  unitKind: UnitKind,
  fromTerrain: TerrainId,
  toTerrain: TerrainId,
): boolean {
  if (unitKind === "worker") {
    return caps.hasSwim;
  }
  if (toTerrain === "lake" || fromTerrain === "lake") {
    return caps.hasSubmerge || caps.hasSeawalk;
  }
  if (caps.hasRiverwalk) {
    return caps.riverwalkTerrains.includes(toTerrain);
  }
  return false;
}

export function isInactiveHomeBase(
  state: CanonicalGameState,
  homeFaction: PlayerState["faction"] | null,
): boolean {
  return (
    homeFaction !== null &&
    !state.players.some((p) => p.faction === homeFaction)
  );
}
