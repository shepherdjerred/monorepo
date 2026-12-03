import { BOARD_HEX_BY_ID } from "#engine/data/board.ts";
import { COMBAT_CARDS } from "#engine/data/combat-cards.ts";
import { ENCOUNTER_CARDS } from "#engine/data/encounters.ts";
import { FACTORY_CARDS } from "#engine/data/factory-cards.ts";
import { OBJECTIVE_CARDS } from "#engine/data/objectives.ts";
import { PLAYER_MATS } from "#engine/data/player-mats.ts";
import {
  getPlayerBuiltStructures,
  getPlayerUnits,
  getStructureOnHex,
  getUnitsOnHex,
} from "#engine/rules/control.ts";
import type {
  CanonicalGameState,
  HexDef,
  PlayerState,
} from "#engine/types/state.ts";

function assertUniqueCount(
  label: string,
  ids: readonly number[],
  expectedTotal: number,
): void {
  if (ids.length !== expectedTotal || new Set(ids).size !== expectedTotal) {
    throw new Error(`Conservation violation for ${label}`);
  }
}

function collectCombatCardIds(state: CanonicalGameState): readonly number[] {
  const combatIds: number[] = [
    ...state.combatDrawPile,
    ...state.combatDiscardPile,
    ...state.players.flatMap((p) => p.combatCardIds),
  ];
  const combat = state.turn.activeCombat;
  if (combat?.attackerBid !== null && combat?.attackerBid !== undefined) {
    combatIds.push(...combat.attackerBid.combatCardIds);
  }
  if (combat?.defenderBid !== null && combat?.defenderBid !== undefined) {
    combatIds.push(...combat.defenderBid.combatCardIds);
  }
  return combatIds;
}

function assertDeckConservation(state: CanonicalGameState): void {
  assertUniqueCount(
    "CombatCards",
    collectCombatCardIds(state),
    COMBAT_CARDS.length,
  );

  const encounterIds = [
    ...state.encounterDrawPile,
    ...state.encounterDiscardPile,
    ...(state.turn.pendingEncounter === null
      ? []
      : [state.turn.pendingEncounter.cardId]),
  ];
  assertUniqueCount("EncounterCards", encounterIds, ENCOUNTER_CARDS.length);

  const objectiveIds = [
    ...state.objectiveDrawPile,
    ...state.players.flatMap((p) => [
      ...p.secretObjectiveIds,
      ...p.completedObjectiveIds,
    ]),
  ];
  assertUniqueCount("ObjectiveCards", objectiveIds, OBJECTIVE_CARDS.length);

  const factoryIds = [
    ...state.unusedFactoryPool,
    ...state.factoryPool,
    ...state.players.flatMap((p) =>
      p.factoryCardId === null ? [] : [p.factoryCardId],
    ),
  ];
  assertUniqueCount("FactoryCards", factoryIds, FACTORY_CARDS.length);
}

function assertPlayerPieces(
  state: CanonicalGameState,
  seatIndex: number,
): void {
  const characters = getPlayerUnits(state, seatIndex, "character");
  const mechs = getPlayerUnits(state, seatIndex, "mech");
  const workers = getPlayerUnits(state, seatIndex, "worker");
  const structures = Object.values(state.structures).filter(
    (s) => s.ownerSeat === seatIndex,
  );
  if (characters.length !== 1 || characters[0]?.location === null) {
    throw new Error(`Player ${String(seatIndex)} character missing`);
  }
  if (mechs.length !== 4 || workers.length !== 8 || structures.length !== 4) {
    throw new Error(`Player ${String(seatIndex)} piece conservation error`);
  }
  const built = getPlayerBuiltStructures(state, seatIndex);
  if (new Set(built.map((s) => s.kind)).size !== built.length) {
    throw new Error(`Player ${String(seatIndex)} duplicate structures`);
  }
}

function assertPlayerTracks(player: PlayerState): void {
  const outOfRange =
    player.power < 0 ||
    player.power > 16 ||
    player.popularity < 0 ||
    player.popularity > 18 ||
    player.coins < 0;
  if (outOfRange) {
    throw new Error(`Player ${String(player.seatIndex)} track out of bounds`);
  }
  if (
    player.upgradesDone.length > 6 ||
    player.enlistedBonuses.length > 4 ||
    player.stars.length > 6
  ) {
    throw new Error(`Player ${String(player.seatIndex)} mat cap exceeded`);
  }
  const mat = PLAYER_MATS[player.playerMat];
  const counts: Record<number, number> = { 0: 0, 1: 0, 2: 0, 3: 0 };
  for (const key of player.upgradesDone) {
    const idx = Number(key.split(":")[1]);
    if (Number.isInteger(idx)) counts[idx] = (counts[idx] ?? 0) + 1;
  }
  for (const sec of mat.sections) {
    if ((counts[sec.sectionIndex] ?? 0) > sec.bottom.maxUpgrades) {
      throw new Error(`Player ${String(player.seatIndex)} upgrade limit`);
    }
  }
}

function assertSingleHexInvariants(
  state: CanonicalGameState,
  hex: HexDef,
  pendingCombatSet: ReadonlySet<string>,
): void {
  const units = getUnitsOnHex(state, hex.id);
  const owners = new Set(units.map((u) => u.ownerSeat));
  if (owners.size > 1 && !pendingCombatSet.has(hex.id)) {
    throw new Error(`Unresolved conflict on ${hex.id}`);
  }
  if (hex.terrain === "home") {
    const bad = units.some(
      (u) => state.players[u.ownerSeat]?.faction !== hex.homeFaction,
    );
    if (bad) throw new Error(`Foreign unit on home base ${hex.id}`);
  }
  const structCount = Object.values(state.structures).filter(
    (s) => s.location === hex.id,
  ).length;
  const bannedStruct =
    hex.terrain === "lake" ||
    hex.terrain === "home" ||
    hex.terrain === "factory";
  if (structCount > 1 || (bannedStruct && structCount > 0)) {
    throw new Error(`Invalid structure placement on ${hex.id}`);
  }
}

function assertBoardInvariants(state: CanonicalGameState): void {
  const pendingCombatSet = new Set(state.turn.pendingCombats);
  if (state.turn.activeCombat !== null) {
    pendingCombatSet.add(state.turn.activeCombat.hexId);
  }
  for (const hex of Object.values(BOARD_HEX_BY_ID)) {
    assertSingleHexInvariants(state, hex, pendingCombatSet);
  }
  for (const r of Object.values(state.resources)) {
    const hex = BOARD_HEX_BY_ID[r.hexId];
    if (hex === undefined || hex.terrain === "home") {
      throw new Error(`Invalid resource hex ${r.hexId}`);
    }
  }
  if (new Set(state.encounterTokens).size !== state.encounterTokens.length) {
    throw new Error("Duplicate encounter tokens");
  }
  for (const s of Object.values(state.structures)) {
    if (s.location !== null && getStructureOnHex(state, s.location) === null) {
      throw new Error(`Structure ${s.id} index mismatch`);
    }
  }
}

/**
 * Verifies every physical Scythe component conservation law & board legality invariant.
 */
export function assertConservationInvariants(state: CanonicalGameState): void {
  assertDeckConservation(state);
  if (state.players.length !== state.config.playerCount) {
    throw new Error("Player count mismatch");
  }
  for (const player of state.players) {
    assertPlayerPieces(state, player.seatIndex);
    assertPlayerTracks(player);
  }
  assertBoardInvariants(state);
}
