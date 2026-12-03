import { FACTORY_HEX_ID, getHexDef } from "#engine/data/board.ts";
import { scoreStructureBonusCount } from "#engine/data/structure-bonuses.ts";
import {
  getControlledResources,
  getControlledTerritoriesForScoring,
  getPlayerBuiltStructures,
  getPlayerDeployedUnits,
} from "#engine/rules/control.ts";
import type {
  CanonicalGameState,
  EdgeDir,
  FinalScoreBreakdown,
  HexId,
  PlayerState,
} from "#engine/types/state.ts";

const EDGE_DIRS: readonly EdgeDir[] = ["NW", "W", "SW", "NE", "E", "SE"];

export function getPopularityTier(popularity: number): 0 | 1 | 2 {
  if (popularity >= 13) return 2;
  if (popularity >= 7) return 1;
  return 0;
}

function getTierMultipliers(tier: 0 | 1 | 2): {
  readonly perStar: number;
  readonly perTerritory: number;
  readonly perResourcePair: number;
} {
  if (tier === 2) {
    return { perStar: 5, perTerritory: 4, perResourcePair: 3 };
  }
  if (tier === 1) {
    return { perStar: 4, perTerritory: 3, perResourcePair: 2 };
  }
  return { perStar: 3, perTerritory: 2, perResourcePair: 1 };
}

function maxInlineStructures(builtHexIds: ReadonlySet<HexId>): number {
  let best = builtHexIds.size > 0 ? 1 : 0;
  for (const hexId of builtHexIds) {
    for (const dir of EDGE_DIRS) {
      let run = 1;
      let cursor: HexId | undefined = getHexDef(hexId).neighbors[dir];
      while (cursor !== undefined) {
        if (builtHexIds.has(cursor)) {
          run++;
        }
        cursor = getHexDef(cursor).neighbors[dir];
      }
      if (run > best) best = run;
    }
  }
  return best;
}

function countAdjacentUnique(
  builtHexIds: readonly HexId[],
  predicate: (hexId: HexId) => boolean,
): number {
  const seen = new Set<HexId>();
  for (const hexId of builtHexIds) {
    const hex = getHexDef(hexId);
    for (const nbId of Object.values(hex.neighbors)) {
      if (predicate(nbId)) {
        seen.add(nbId);
      }
    }
  }
  return seen.size;
}

export function evaluateStructureBonusCount(
  state: CanonicalGameState,
  seatIndex: number,
): number {
  const builtHexIds = getPlayerBuiltStructures(state, seatIndex).flatMap((s) =>
    s.location === null ? [] : [s.location],
  );
  switch (state.structureBonusId) {
    case "adjacent_tunnels":
      return countAdjacentUnique(builtHexIds, (id) => getHexDef(id).isTunnel);
    case "adjacent_lakes":
      return countAdjacentUnique(
        builtHexIds,
        (id) => getHexDef(id).terrain === "lake",
      );
    case "adjacent_encounters":
      return countAdjacentUnique(
        builtHexIds,
        (id) => getHexDef(id).startsWithEncounter,
      );
    case "on_tunnels":
      return builtHexIds.filter((id) => getHexDef(id).isTunnel).length;
    case "on_farms_tundras":
      return builtHexIds.filter((id) => {
        const t = getHexDef(id).terrain;
        return t === "farm" || t === "tundra";
      }).length;
    case "inline_structures":
      return maxInlineStructures(new Set(builtHexIds));
  }
}

function comparePlayersForRanking(
  state: CanonicalGameState,
  a: FinalScoreBreakdown,
  b: FinalScoreBreakdown,
): number {
  if (b.totalScore !== a.totalScore) return b.totalScore - a.totalScore;
  const pa = state.players[a.seatIndex];
  const pb = state.players[b.seatIndex];
  if (pa === undefined || pb === undefined) return 0;

  // 1. Most workers, mechs, structures combined
  const piecesA =
    getPlayerDeployedUnits(state, a.seatIndex, "worker").length +
    getPlayerDeployedUnits(state, a.seatIndex, "mech").length +
    getPlayerBuiltStructures(state, a.seatIndex).length;
  const piecesB =
    getPlayerDeployedUnits(state, b.seatIndex, "worker").length +
    getPlayerDeployedUnits(state, b.seatIndex, "mech").length +
    getPlayerBuiltStructures(state, b.seatIndex).length;
  if (piecesB !== piecesA) return piecesB - piecesA;

  // 2. Most Power
  if (pb.power !== pa.power) return pb.power - pa.power;
  // 3. Most Popularity
  if (pb.popularity !== pa.popularity) return pb.popularity - pa.popularity;
  // 4. Most Resources
  const resA = getControlledResources(state, a.seatIndex).length;
  const resB = getControlledResources(state, b.seatIndex).length;
  if (resB !== resA) return resB - resA;
  // 5. Most Territories
  if (b.territoriesCount !== a.territoriesCount) {
    return b.territoriesCount - a.territoriesCount;
  }
  // 6. Most Stars
  return b.stars - a.stars;
}

function buildPlayerBreakdown(
  state: CanonicalGameState,
  player: PlayerState,
): FinalScoreBreakdown {
  const tier = getPopularityTier(player.popularity);
  const mult = getTierMultipliers(tier);
  const controlled = getControlledTerritoriesForScoring(
    state,
    player.seatIndex,
  );
  // Factory counts as 3 territories instead of 1
  const territoriesCount = controlled.reduce(
    (sum, hexId) => sum + (hexId === FACTORY_HEX_ID ? 3 : 1),
    0,
  );
  const resourceCount = getControlledResources(state, player.seatIndex).length;
  const resourcePairs = Math.floor(resourceCount / 2);
  const structureBonusCount = evaluateStructureBonusCount(
    state,
    player.seatIndex,
  );
  const structureBonusScore = scoreStructureBonusCount(structureBonusCount);
  const starCoins = player.stars.length * mult.perStar;
  const territoryCoins = territoriesCount * mult.perTerritory;
  const resourceCoins = resourcePairs * mult.perResourcePair;
  const treasuryCoins = player.coins;
  const auctionDeduction = player.auctionBidCoins;
  const totalScore =
    starCoins +
    territoryCoins +
    resourceCoins +
    structureBonusScore +
    treasuryCoins -
    auctionDeduction;

  return {
    seatIndex: player.seatIndex,
    faction: player.faction,
    playerMat: player.playerMat,
    popularity: player.popularity,
    popularityTier: tier,
    stars: player.stars.length,
    starCoins,
    territoriesCount,
    territoryCoins,
    resourcePairs,
    resourceCoins,
    structureBonusScore,
    treasuryCoins,
    auctionDeduction,
    totalScore,
    rank: 1,
  };
}

export function computeFinalScores(state: CanonicalGameState): {
  readonly scores: readonly FinalScoreBreakdown[];
  readonly winnerSeat: number;
} {
  const raw = state.players.map((p) => buildPlayerBreakdown(state, p));
  const sorted = [...raw].toSorted((a, b) =>
    comparePlayersForRanking(state, a, b),
  );
  const ranked: FinalScoreBreakdown[] = [];
  for (const [idx, entry] of sorted.entries()) {
    const prev = ranked[idx - 1];
    const isTiedWithPrev =
      prev !== undefined && comparePlayersForRanking(state, prev, entry) === 0;
    ranked.push({
      ...entry,
      rank: isTiedWithPrev ? prev.rank : idx + 1,
    });
  }
  const winnerSeat = ranked[0]?.seatIndex ?? 0;
  return { scores: ranked, winnerSeat };
}
