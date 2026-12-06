import { nextPrngInt } from "#engine/core/prng.ts";
import { getHexDef } from "#engine/data/board.ts";
import { getCombatCardPower } from "#engine/data/combat-cards.ts";
import { FACTIONS } from "#engine/data/factions.ts";
import { getStructureOnHex, getUnitsOnHex } from "#engine/rules/control.ts";
import {
  adjustPlayerStats,
  drawCombatCards,
  getPlayer,
  replacePlayer,
} from "#engine/rules/helpers.ts";
import { getRetreatHexForUnit } from "#engine/rules/movement.ts";
import { grantStarIfEligible } from "#engine/rules/stars.ts";
import type { LedgerDelta } from "#engine/types/ledger.ts";
import type {
  ActiveCombatState,
  CanonicalGameState,
  CombatParticipantBid,
  HexId,
} from "#engine/types/state.ts";

function countCombatUnitsOnHex(
  state: CanonicalGameState,
  seatIndex: number,
  hexId: HexId,
): number {
  return getUnitsOnHex(state, hexId).filter(
    (u) =>
      u.ownerSeat === seatIndex &&
      (u.kind === "character" || u.kind === "mech"),
  ).length;
}

export function openCombatOnHex(
  state: CanonicalGameState,
  attackerSeat: number,
  hexId: HexId,
  deltas: LedgerDelta[],
): CanonicalGameState {
  const hexUnits = getUnitsOnHex(state, hexId);
  const defenderUnit = hexUnits.find(
    (u) =>
      u.ownerSeat !== attackerSeat &&
      (u.kind === "character" || u.kind === "mech"),
  );
  if (defenderUnit === undefined) {
    throw new Error(`No enemy combat units on ${hexId}`);
  }
  const defenderSeat = defenderUnit.ownerSeat;
  const attackerUnitCount = countCombatUnitsOnHex(state, attackerSeat, hexId);
  const defenderUnitCount = countCombatUnitsOnHex(state, defenderSeat, hexId);

  let next = state;
  const defender = getPlayer(next, defenderSeat);
  const attacker = getPlayer(next, attackerSeat);
  const hex = getHexDef(hexId);
  const structure = getStructureOnHex(next, hexId);

  const hasDefenderMine =
    structure?.ownerSeat === defenderSeat && structure.kind === "mine";
  const defenderHasDisarm = defender.unlockedMechAbilities.includes("disarm");
  const isTunnelOrMine = hex.isTunnel || hasDefenderMine;
  if (defenderHasDisarm && isTunnelOrMine) {
    next = adjustPlayerStats(
      next,
      attackerSeat,
      { power: -2, reason: "Saxony Disarm" },
      deltas,
    );
  }

  next = applyScoutIfUnlocked(next, attackerSeat, defenderSeat, deltas);
  next = applyScoutIfUnlocked(next, defenderSeat, attackerSeat, deltas);

  const needsArtillery =
    canUseArtillery(next, attackerSeat) || canUseArtillery(next, defenderSeat);

  const activeCombat: ActiveCombatState = {
    hexId,
    attackerSeat,
    defenderSeat,
    attackerUnitCount,
    defenderUnitCount,
    stage: needsArtillery ? "pre_combat" : "sealed_bid",
    autoAbilitiesApplied: true,
    artilleryResolved: !needsArtillery,
    attackerBid: null,
    defenderBid: null,
  };

  deltas.push({
    kind: "combat",
    seatIndex: attackerSeat,
    description: `Combat opened on ${hexId}: ${attacker.displayName} vs ${defender.displayName}`,
    hexId,
  });

  return {
    ...next,
    turn: {
      ...next.turn,
      pendingCombats: next.turn.pendingCombats.filter((id) => id !== hexId),
      activeCombat,
    },
  };
}

function applyScoutIfUnlocked(
  state: CanonicalGameState,
  scoutSeat: number,
  targetSeat: number,
  deltas: LedgerDelta[],
): CanonicalGameState {
  const scout = getPlayer(state, scoutSeat);
  const target = getPlayer(state, targetSeat);
  if (
    !scout.unlockedMechAbilities.includes("scout") ||
    target.combatCardIds.length === 0
  ) {
    return state;
  }
  const roll = nextPrngInt(state.prng, 0, target.combatCardIds.length - 1);
  const stolenCardId = target.combatCardIds[roll.value];
  if (stolenCardId === undefined) return state;

  let next: CanonicalGameState = { ...state, prng: roll.nextPrng };
  next = replacePlayer(next, {
    ...target,
    combatCardIds: target.combatCardIds.filter((id) => id !== stolenCardId),
  });
  next = replacePlayer(next, {
    ...getPlayer(next, scoutSeat),
    combatCardIds: [...getPlayer(next, scoutSeat).combatCardIds, stolenCardId],
  });
  deltas.push({
    kind: "combat_card",
    seatIndex: scoutSeat,
    description: `${scout.displayName} Scout stole 1 Combat Card from ${target.displayName}`,
    amount: 1,
  });
  return next;
}

export function canUseArtillery(
  state: CanonicalGameState,
  seatIndex: number,
): boolean {
  const p = getPlayer(state, seatIndex);
  return p.unlockedMechAbilities.includes("artillery") && p.power >= 1;
}

export function decideArtillery(
  state: CanonicalGameState,
  seatIndex: number,
  useArtillery: boolean,
  deltas: LedgerDelta[],
): CanonicalGameState {
  const combat = state.turn.activeCombat;
  if (combat?.stage !== "pre_combat") {
    throw new Error("No pre_combat Artillery prompt active");
  }
  if (!canUseArtillery(state, seatIndex)) {
    throw new Error("Seat cannot use Artillery");
  }
  if (seatIndex !== combat.attackerSeat && seatIndex !== combat.defenderSeat) {
    throw new Error("Seat is not in active combat");
  }
  const opponentSeat =
    seatIndex === combat.attackerSeat
      ? combat.defenderSeat
      : combat.attackerSeat;

  let next = state;
  if (useArtillery) {
    next = adjustPlayerStats(
      next,
      seatIndex,
      { power: -1, reason: "Nordic Artillery cost" },
      deltas,
    );
    next = adjustPlayerStats(
      next,
      opponentSeat,
      { power: -2, reason: "Nordic Artillery target" },
      deltas,
    );
  }
  return {
    ...next,
    turn: {
      ...next.turn,
      activeCombat: {
        ...combat,
        stage: "sealed_bid",
        artilleryResolved: true,
      },
    },
  };
}

export function submitCombatBid(
  state: CanonicalGameState,
  seatIndex: number,
  bidInput: CombatParticipantBid,
  deltas: LedgerDelta[],
): CanonicalGameState {
  const combat = state.turn.activeCombat;
  if (combat?.stage !== "sealed_bid") {
    throw new Error("Combat is not accepting sealed bids");
  }
  const isAttacker = seatIndex === combat.attackerSeat;
  const isDefender = seatIndex === combat.defenderSeat;
  if (!isAttacker && !isDefender) {
    throw new Error("Seat is not a participant in active combat");
  }
  const priorBid = isAttacker ? combat.attackerBid : combat.defenderBid;
  if (priorBid !== null) {
    throw new Error("Seat already locked combat bid");
  }

  const player = getPlayer(state, seatIndex);
  const maxPower = Math.min(7, player.power);
  if (bidInput.powerDial < 0 || bidInput.powerDial > maxPower) {
    throw new Error(
      `Power dial ${String(bidInput.powerDial)} out of range 0..${String(maxPower)}`,
    );
  }

  const unitCount = isAttacker
    ? combat.attackerUnitCount
    : combat.defenderUnitCount;
  // People's Army adds +1 allowed Combat Card only if Rusviet has >= 1 Worker on the combat hex
  const hasWorkerOnHex = getUnitsOnHex(state, combat.hexId).some(
    (u) => u.ownerSeat === seatIndex && u.kind === "worker",
  );
  const hasPeoplesArmy = player.unlockedMechAbilities.includes("peoples_army");
  const maxCards = unitCount + (hasWorkerOnHex && hasPeoplesArmy ? 1 : 0);

  if (
    bidInput.combatCardIds.length > maxCards ||
    new Set(bidInput.combatCardIds).size !== bidInput.combatCardIds.length ||
    !bidInput.combatCardIds.every((id) => player.combatCardIds.includes(id))
  ) {
    throw new Error(`Invalid combat cards submitted (max ${String(maxCards)})`);
  }

  let next = replacePlayer(state, {
    ...player,
    combatCardIds: player.combatCardIds.filter(
      (id) => !bidInput.combatCardIds.includes(id),
    ),
  });

  const nextCombat: ActiveCombatState = {
    ...combat,
    ...(isAttacker ? { attackerBid: bidInput } : { defenderBid: bidInput }),
  };

  next = {
    ...next,
    turn: {
      ...next.turn,
      activeCombat: nextCombat,
    },
  };

  return nextCombat.attackerBid === null || nextCombat.defenderBid === null
    ? next
    : resolveCombat(next, nextCombat, deltas);
}

function resolveCombat(
  state: CanonicalGameState,
  combat: ActiveCombatState,
  deltas: LedgerDelta[],
): CanonicalGameState {
  const attBid = combat.attackerBid;
  const defBid = combat.defenderBid;
  if (attBid === null || defBid === null) {
    throw new Error("Cannot resolve combat before both bids are locked");
  }

  const attTotal =
    attBid.powerDial +
    attBid.combatCardIds.reduce((sum, id) => sum + getCombatCardPower(id), 0);
  const defTotal =
    defBid.powerDial +
    defBid.combatCardIds.reduce((sum, id) => sum + getCombatCardPower(id), 0);

  const attackerWon = attTotal >= defTotal;
  const winnerSeat = attackerWon ? combat.attackerSeat : combat.defenderSeat;
  const loserSeat = attackerWon ? combat.defenderSeat : combat.attackerSeat;
  const loserBid = attackerWon ? defBid : attBid;

  let next: CanonicalGameState = {
    ...state,
    combatDiscardPile: [
      ...state.combatDiscardPile,
      ...attBid.combatCardIds,
      ...defBid.combatCardIds,
    ],
  };
  next = adjustPlayerStats(
    next,
    combat.attackerSeat,
    { power: -attBid.powerDial, reason: "Combat dial" },
    deltas,
  );
  next = adjustPlayerStats(
    next,
    combat.defenderSeat,
    { power: -defBid.powerDial, reason: "Combat dial" },
    deltas,
  );

  const loserUnits = getUnitsOnHex(next, combat.hexId).filter(
    (u) => u.ownerSeat === loserSeat,
  );
  const loserWorkersCount = loserUnits.filter(
    (u) => u.kind === "worker",
  ).length;
  const nextUnits = { ...next.units };
  for (const u of loserUnits) {
    const retreatHex =
      u.kind === "worker"
        ? FACTIONS[getPlayer(next, loserSeat).faction].homeBaseHexId
        : getRetreatHexForUnit(next, loserSeat, u, combat.hexId);
    nextUnits[u.id] = { ...u, location: retreatHex };
  }
  next = { ...next, units: nextUnits };
  if (winnerSeat === combat.attackerSeat && loserWorkersCount > 0) {
    next = { ...next, turn: { ...next.turn, forcedWorkerRetreat: true } };
  }

  if (loserBid.powerDial > 0 || loserBid.combatCardIds.length > 0) {
    next = drawCombatCards(
      next,
      loserSeat,
      { count: 1, reason: "Combat consolation" },
      deltas,
    );
  }

  const winner = getPlayer(next, winnerSeat);
  const hasCamaraderie = winner.unlockedMechAbilities.includes("camaraderie");
  if (!hasCamaraderie && loserWorkersCount > 0) {
    next = adjustPlayerStats(
      next,
      winnerSeat,
      { popularity: -loserWorkersCount, reason: "Combat worker retreat" },
      deltas,
    );
  }

  const updatedWinner = grantStarIfEligible(
    getPlayer(next, winnerSeat),
    "combat",
    deltas,
  );
  next = replacePlayer(next, updatedWinner);

  deltas.push({
    kind: "combat",
    seatIndex: winnerSeat,
    description: `${updatedWinner.displayName} won combat on ${combat.hexId} (${String(attTotal)} vs ${String(defTotal)})`,
    hexId: combat.hexId,
  });

  return {
    ...next,
    turn: {
      ...next.turn,
      activeCombat: null,
    },
  };
}
