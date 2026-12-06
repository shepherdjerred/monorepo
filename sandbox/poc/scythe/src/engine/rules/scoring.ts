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

export const POPULARITY_TIERS = [
  {
    min: 0,
    max: 6,
    rates: { perStar: 3, perTerritory: 2, perResourcePair: 1 },
  },
  {
    min: 7,
    max: 12,
    rates: { perStar: 4, perTerritory: 3, perResourcePair: 2 },
  },
  {
    min: 13,
    max: 18,
    rates: { perStar: 5, perTerritory: 4, perResourcePair: 3 },
  },
] as const;

export function getPopularityTier(popularity: number): 0 | 1 | 2 {
  if (popularity >= POPULARITY_TIERS[2].min) return 2;
  if (popularity >= POPULARITY_TIERS[1].min) return 1;
  return 0;
}

export function getTierMultipliers(tier: 0 | 1 | 2): {
  readonly perStar: number;
  readonly perTerritory: number;
  readonly perResourcePair: number;
} {
  return POPULARITY_TIERS[tier].rates;
}

function maxInlineStructures(
  builtHexIds: ReadonlySet<HexId>,
  continuous: boolean,
): number {
  let best = builtHexIds.size > 0 ? 1 : 0;
  for (const hexId of builtHexIds) {
    for (const dir of EDGE_DIRS) {
      let run = 1;
      let cursor: HexId | undefined = getHexDef(hexId).neighbors[dir];
      while (cursor !== undefined) {
        if (builtHexIds.has(cursor)) {
          run++;
        } else if (continuous) {
          break;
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
  state: Pick<CanonicalGameState, "config" | "structureBonusId" | "structures">,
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
      return maxInlineStructures(
        new Set(builtHexIds),
        state.config.printedStructureBonuses === true,
      );
  }
}

export type ScoreInputs = {
  readonly popularity: number;
  readonly coins: number;
  readonly stars: number;
  readonly otherTerritories: number;
  readonly controlsFactory: boolean;
  readonly resources: number;
  readonly bonusMatches: number;
  readonly auctionDeduction: number;
};

export function getScoreInputs(
  state: CanonicalGameState,
  player: PlayerState,
): ScoreInputs {
  const { seatIndex } = player;
  const territories = getControlledTerritoriesForScoring(state, seatIndex);
  return {
    popularity: player.popularity,
    coins: player.coins,
    stars: player.stars.length,
    otherTerritories: territories.filter((id) => id !== FACTORY_HEX_ID).length,
    controlsFactory: territories.includes(FACTORY_HEX_ID),
    resources: getControlledResources(state, seatIndex).length,
    bonusMatches: evaluateStructureBonusCount(state, seatIndex),
    auctionDeduction: player.auctionBidCoins,
  };
}

/** Both the final ranking and a hypothetical position use these scoring rules. */
export function projectScore(
  state: Pick<CanonicalGameState, "structureBonusId" | "config">,
  inputs: ScoreInputs,
): Omit<FinalScoreBreakdown, "rank" | "seatIndex" | "faction" | "playerMat"> {
  const { popularity, stars, coins: treasuryCoins, auctionDeduction } = inputs;
  const popularityTier = getPopularityTier(popularity);
  const rates = getTierMultipliers(popularityTier);
  const territoriesCount =
    inputs.otherTerritories + (inputs.controlsFactory ? 3 : 0);
  const resourcePairs = Math.floor(inputs.resources / 2);
  const starCoins = stars * rates.perStar;
  const territoryCoins = territoriesCount * rates.perTerritory;
  const resourceCoins = resourcePairs * rates.perResourcePair;
  const structureBonusScore = scoreStructureBonusCount(
    state.structureBonusId,
    inputs.bonusMatches,
    state.config.printedStructureBonuses === true,
  );
  const totalScore =
    treasuryCoins +
    starCoins +
    territoryCoins +
    resourceCoins +
    structureBonusScore -
    auctionDeduction;
  return {
    popularity,
    popularityTier,
    stars,
    starCoins,
    territoriesCount,
    territoryCoins,
    resourcePairs,
    resourceCoins,
    structureBonusScore,
    treasuryCoins,
    auctionDeduction,
    totalScore,
  };
}

function compareRankKeys(a: readonly number[], b: readonly number[]): number {
  for (const [index, value] of a.entries()) {
    const difference = (b[index] ?? 0) - value;
    if (difference !== 0) return difference;
  }
  return 0;
}

export function rankScoreInputs(
  state: CanonicalGameState,
  positions: readonly { player: PlayerState; inputs: ScoreInputs }[],
): readonly FinalScoreBreakdown[] {
  const sorted = positions
    .map(({ player, inputs }) => {
      const seat = player.seatIndex;
      const score = projectScore(state, inputs);
      const pieces =
        getPlayerDeployedUnits(state, seat, "worker").length +
        getPlayerDeployedUnits(state, seat, "mech").length +
        getPlayerBuiltStructures(state, seat).length;
      return {
        score: {
          ...score,
          seatIndex: seat,
          faction: player.faction,
          playerMat: player.playerMat,
        },
        key: [
          score.totalScore,
          pieces,
          player.power,
          inputs.popularity,
          inputs.resources,
          score.territoriesCount,
          inputs.stars,
        ],
      };
    })
    .toSorted((a, b) => compareRankKeys(a.key, b.key));
  let rank = 1;
  return sorted.map((entry, idx) => {
    const prev = sorted[idx - 1];
    if (prev && compareRankKeys(prev.key, entry.key) !== 0) rank = idx + 1;
    return { ...entry.score, rank };
  });
}

export function computeFinalScores(state: CanonicalGameState): {
  readonly scores: readonly FinalScoreBreakdown[];
  readonly winnerSeat: number;
} {
  const scores = rankScoreInputs(
    state,
    state.players.map((player) => ({
      player,
      inputs: getScoreInputs(state, player),
    })),
  );
  return { scores, winnerSeat: scores[0]?.seatIndex ?? 0 };
}
