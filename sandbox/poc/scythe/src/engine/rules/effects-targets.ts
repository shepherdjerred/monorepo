import {
  availableUpgradeSources,
  availableUpgradeDestinations,
  type UpgradePair,
} from "#engine/rules/mat-upgrades.ts";
import {
  getControlledHexIds,
  getPlayerUnits,
  getPlayerWorkerHexIds,
} from "#engine/rules/control.ts";
import { getPlayer } from "#engine/rules/helpers.ts";
import type { EffectChoiceInput } from "#engine/types/commands.ts";
import type { PlacementTarget } from "#engine/types/effects.ts";
import type { CanonicalGameState, HexId } from "#engine/types/state.ts";

function getCharacterHexOrFail(
  state: CanonicalGameState,
  seatIndex: number,
): HexId {
  const charUnit = getPlayerUnits(state, seatIndex, "character")[0];
  if (charUnit === undefined || charUnit.location === null) {
    throw new Error("Character not on board");
  }
  return charUnit.location;
}

export function resolvePlacementHex(
  state: CanonicalGameState,
  seatIndex: number,
  placement: PlacementTarget,
  chosenHexId: string | undefined,
): HexId {
  if (placement === "characterHex") {
    return getCharacterHexOrFail(state, seatIndex);
  }
  const workerHexes = getPlayerWorkerHexIds(state, seatIndex);
  if (placement === "anyWorkerHex") {
    const candidate = chosenHexId ?? workerHexes[0];
    if (candidate === undefined || !workerHexes.includes(candidate)) {
      throw new Error("Must select a hex with one of your Workers");
    }
    return candidate;
  }
  const controlled = getControlledHexIds(state, seatIndex);
  const candidate = chosenHexId ?? controlled[0];
  if (candidate === undefined || !controlled.includes(candidate)) {
    throw new Error("Must select a controlled hex");
  }
  return candidate;
}

export function pickFirstAvailableMech(
  state: CanonicalGameState,
  seatIndex: number,
  chosenMechIndex: number | undefined,
): number | null {
  const unplaced = getPlayerUnits(state, seatIndex, "mech").filter(
    (u) => u.location === null,
  );
  if (unplaced.length === 0) return null;
  if (chosenMechIndex !== undefined) {
    const match = unplaced.find((u) => u.mechIndex === chosenMechIndex);
    if (match === undefined) {
      throw new Error(`Mech #${String(chosenMechIndex)} already deployed`);
    }
    return chosenMechIndex;
  }
  return unplaced[0]?.mechIndex ?? null;
}

export function pickFirstAvailableStructure(
  state: CanonicalGameState,
  seatIndex: number,
  chosenStructure: EffectChoiceInput["chosenStructure"],
): "mill" | "monument" | "armory" | "mine" | null {
  const unbuilt = Object.values(state.structures).filter(
    (s) => s.ownerSeat === seatIndex && s.location === null,
  );
  if (unbuilt.length === 0) return null;
  if (chosenStructure !== undefined) {
    const match = unbuilt.find((s) => s.kind === chosenStructure);
    if (match === undefined) {
      throw new Error(`Structure ${chosenStructure} already built`);
    }
    return chosenStructure;
  }
  return unbuilt[0]?.kind ?? null;
}

export function pickFirstUpgradePair(
  state: CanonicalGameState,
  seatIndex: number,
  chosen: EffectChoiceInput["chosenUpgradeTrack"],
): UpgradePair | null {
  const p = getPlayer(state, seatIndex);
  if (p.upgradesDone.length >= 6) return null;
  if (chosen) return chosen;
  const source = availableUpgradeSources(p, state.config)[0];
  const dest = availableUpgradeDestinations(p, state.config)[0];
  return source && dest ? { ...source, ...dest } : null;
}

export function pickFirstEnlistPair(
  state: CanonicalGameState,
  seatIndex: number,
  choices: EffectChoiceInput | undefined,
): {
  readonly bottomAction: "upgrade" | "deploy" | "build" | "enlist";
  readonly recruitBonus: "power" | "coin" | "popularity" | "combat_card";
} | null {
  const p = getPlayer(state, seatIndex);
  if (p.enlistedBonuses.length >= 4) return null;
  const allBottoms: readonly ("upgrade" | "deploy" | "build" | "enlist")[] = [
    "upgrade",
    "deploy",
    "build",
    "enlist",
  ];
  const allRewards: readonly (
    | "power"
    | "coin"
    | "popularity"
    | "combat_card"
  )[] = ["power", "coin", "popularity", "combat_card"];
  const bottomAction =
    choices?.chosenEnlistBottom ??
    allBottoms.find((b) => !p.enlistedBonuses.includes(b));
  const recruitBonus =
    choices?.chosenRecruitBonus ??
    allRewards.find((r) => !p.recruitClaimedTypes.includes(r));
  return bottomAction === undefined || recruitBonus === undefined
    ? null
    : { bottomAction, recruitBonus };
}
