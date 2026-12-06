import { getHexDef } from "#engine/data/board.ts";
import type {
  CanonicalGameState,
  HexId,
  ResourceEntity,
  StructureEntity,
  UnitEntity,
} from "#engine/types/state.ts";

export function getUnitsOnHex(
  state: Pick<CanonicalGameState, "units">,
  hexId: HexId,
): readonly UnitEntity[] {
  return Object.values(state.units).filter((u) => u.location === hexId);
}

export function getStructureOnHex(
  state: Pick<CanonicalGameState, "structures">,
  hexId: HexId,
): StructureEntity | null {
  for (const s of Object.values(state.structures)) {
    if (s.location === hexId) {
      return s;
    }
  }
  return null;
}

export function getResourcesOnHex(
  state: CanonicalGameState,
  hexId: HexId,
): readonly ResourceEntity[] {
  return Object.values(state.resources).filter((r) => r.hexId === hexId);
}

export function getHexController(
  state: Pick<CanonicalGameState, "units" | "structures"> & {
    readonly turn: {
      readonly activeCombat: Pick<
        NonNullable<CanonicalGameState["turn"]["activeCombat"]>,
        "hexId" | "defenderSeat"
      > | null;
    };
  },
  hexId: HexId,
): number | null {
  const units = getUnitsOnHex(state, hexId);
  const first = units[0];
  if (first !== undefined) {
    if (units.every((u) => u.ownerSeat === first.ownerSeat)) {
      return first.ownerSeat;
    }
    if (state.turn.activeCombat?.hexId === hexId) {
      return state.turn.activeCombat.defenderSeat;
    }
    return first.ownerSeat;
  }
  const structure = getStructureOnHex(state, hexId);
  return structure === null ? null : structure.ownerSeat;
}

export function getControlledHexIds(
  state: CanonicalGameState,
  seatIndex: number,
): readonly HexId[] {
  const result: HexId[] = [];
  const candidateHexes = new Set<HexId>();
  for (const unit of Object.values(state.units)) {
    if (unit.ownerSeat === seatIndex && unit.location !== null) {
      candidateHexes.add(unit.location);
    }
  }
  for (const structure of Object.values(state.structures)) {
    if (structure.ownerSeat === seatIndex && structure.location !== null) {
      candidateHexes.add(structure.location);
    }
  }
  for (const hexId of candidateHexes) {
    if (getHexController(state, hexId) === seatIndex) {
      result.push(hexId);
    }
  }
  return result;
}

export function getControlledTerritoriesForScoring(
  state: CanonicalGameState,
  seatIndex: number,
): readonly HexId[] {
  return getControlledHexIds(state, seatIndex).filter(
    (hexId) => getHexDef(hexId).terrain !== "home",
  );
}

export function getControlledResources(
  state: CanonicalGameState,
  seatIndex: number,
): readonly ResourceEntity[] {
  const controlled = new Set(getControlledHexIds(state, seatIndex));
  return Object.values(state.resources).filter((r) => controlled.has(r.hexId));
}

export function getPlayerUnits(
  state: CanonicalGameState,
  seatIndex: number,
  kind?: UnitEntity["kind"],
): readonly UnitEntity[] {
  return Object.values(state.units).filter(
    (u) => u.ownerSeat === seatIndex && (kind === undefined || u.kind === kind),
  );
}

export function getPlayerDeployedUnits(
  state: CanonicalGameState,
  seatIndex: number,
  kind?: UnitEntity["kind"],
): readonly UnitEntity[] {
  return getPlayerUnits(state, seatIndex, kind).filter(
    (u) => u.location !== null,
  );
}

export function getPlayerBuiltStructures(
  state: Pick<CanonicalGameState, "structures">,
  seatIndex: number,
): readonly StructureEntity[] {
  return Object.values(state.structures).filter(
    (s) => s.ownerSeat === seatIndex && s.location !== null,
  );
}

export function getPlayerWorkerHexIds(
  state: CanonicalGameState,
  seatIndex: number,
): readonly HexId[] {
  const hexes = new Set<HexId>();
  for (const unit of Object.values(state.units)) {
    if (
      unit.ownerSeat === seatIndex &&
      unit.kind === "worker" &&
      unit.location !== null
    ) {
      hexes.add(unit.location);
    }
  }
  return [...hexes];
}
