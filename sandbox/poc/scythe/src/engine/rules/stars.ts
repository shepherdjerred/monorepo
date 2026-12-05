import {
  getPlayerBuiltStructures,
  getPlayerDeployedUnits,
} from "#engine/rules/control.ts";
import type { LedgerDelta } from "#engine/types/ledger.ts";
import type {
  CanonicalGameState,
  PlayerState,
  StarCategory,
} from "#engine/types/state.ts";

export function canPlaceStar(
  player: PlayerState,
  category: StarCategory,
): boolean {
  if (player.stars.length >= 6) return false;
  if (
    player.faction === "saxony" &&
    (category === "combat" || category === "objective")
  ) {
    return true;
  }
  if (category === "combat") {
    return player.stars.filter((s) => s === "combat").length < 2;
  }
  return !player.stars.includes(category);
}

export function grantStarIfEligible(
  player: PlayerState,
  category: StarCategory,
  deltas: LedgerDelta[],
): PlayerState {
  if (!canPlaceStar(player, category)) {
    return player;
  }
  const nextStars = [...player.stars, category];
  deltas.push({
    kind: "star",
    seatIndex: player.seatIndex,
    description: `${player.displayName} placed a Star (${category}, ${String(nextStars.length)}/6)`,
    amount: nextStars.length,
  });
  return {
    ...player,
    stars: nextStars,
  };
}

export function checkAndGrantAutomaticStars(
  state: CanonicalGameState,
  seatIndex: number,
  deltas: LedgerDelta[],
): PlayerState {
  let player = state.players[seatIndex];
  if (player === undefined) {
    throw new Error(`Invalid seatIndex: ${String(seatIndex)}`);
  }
  if (player.upgradesDone.length >= 6) {
    player = grantStarIfEligible(player, "upgrades", deltas);
  }
  if (getPlayerDeployedUnits(state, seatIndex, "mech").length >= 4) {
    player = grantStarIfEligible(player, "mechs", deltas);
  }
  if (getPlayerBuiltStructures(state, seatIndex).length >= 4) {
    player = grantStarIfEligible(player, "structures", deltas);
  }
  if (player.enlistedBonuses.length >= 4) {
    player = grantStarIfEligible(player, "recruits", deltas);
  }
  if (getPlayerDeployedUnits(state, seatIndex, "worker").length >= 8) {
    player = grantStarIfEligible(player, "workers", deltas);
  }
  if (player.popularity >= 18) {
    player = grantStarIfEligible(player, "popularity", deltas);
  }
  if (player.power >= 16) {
    player = grantStarIfEligible(player, "power", deltas);
  }
  return player;
}

export function hasAnyPlayerReachedSixStars(
  state: CanonicalGameState,
): boolean {
  return state.players.some((p) => p.stars.length >= 6);
}
