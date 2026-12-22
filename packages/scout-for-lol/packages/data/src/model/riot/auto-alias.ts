/**
 * Shared collision-free alias disambiguation helpers for Automatic Setup
 * across Discord, backend social graph discovery, and the web onboarding flow.
 */

import type { Region } from "#src/model/riot/league-account.ts";

const REGION_SHORT_LABELS: Readonly<Record<Region, string>> = {
  AMERICA_NORTH: "NA",
  EU_WEST: "EUW",
  EU_EAST: "EUNE",
  KOREA: "KR",
  JAPAN: "JP",
  BRAZIL: "BR",
  LAT_NORTH: "LAN",
  LAT_SOUTH: "LAS",
  OCEANIA: "OCE",
  TURKEY: "TR",
  RUSSIA: "RU",
  VIETNAM: "VN",
  TAIWAN: "TW",
  SINGAPORE: "SG",
  PBE: "PBE",
};

export function regionShortLabel(region: Region): string {
  return REGION_SHORT_LABELS[region];
}

/**
 * Pick a collision-free player alias for Automatic Setup so distinct players
 * sharing a Riot `gameName` are never silently merged into one Player record.
 */
export function disambiguateAlias(params: {
  preferredAlias: string;
  gameName: string;
  tagLine: string;
  region: Region;
  takenAliases: ReadonlySet<string>;
}): string {
  const { preferredAlias, gameName, tagLine, region, takenAliases } = params;
  if (!takenAliases.has(preferredAlias)) return preferredAlias;
  const riotId = `${gameName}#${tagLine}`;
  if (!takenAliases.has(riotId)) return riotId;
  const shortRegion = regionShortLabel(region);
  const withRegion = `${riotId} (${shortRegion})`;
  if (!takenAliases.has(withRegion)) return withRegion;
  let suffix = 2;
  while (takenAliases.has(`${riotId} (${shortRegion} ${suffix.toString()})`)) {
    suffix += 1;
  }
  return `${riotId} (${shortRegion} ${suffix.toString()})`;
}

export type AliasSuggestionLike = {
  gameName: string;
  tagLine: string;
  riotId: string;
  region: Region;
  suggestedAlias: string;
};

/**
 * Disambiguate `suggestedAlias` values against existing guild player aliases
 * and duplicate `gameName` / `riotId` values within the same suggestion list.
 */
export function disambiguateSuggestionAliases<T extends AliasSuggestionLike>(
  rows: readonly T[],
  existingAliases: ReadonlySet<string> = new Set(),
): T[] {
  const gameNameCounts = new Map<string, number>();
  const riotIdCounts = new Map<string, number>();
  for (const row of rows) {
    gameNameCounts.set(
      row.gameName,
      (gameNameCounts.get(row.gameName) ?? 0) + 1,
    );
    riotIdCounts.set(row.riotId, (riotIdCounts.get(row.riotId) ?? 0) + 1);
  }

  const assigned = new Set<string>(existingAliases);
  return rows.map((row) => {
    const canUseGameName =
      (gameNameCounts.get(row.gameName) ?? 0) === 1 &&
      !assigned.has(row.gameName);
    if (canUseGameName) {
      assigned.add(row.gameName);
      return { ...row, suggestedAlias: row.gameName };
    }

    const canUseRiotId =
      (riotIdCounts.get(row.riotId) ?? 0) === 1 && !assigned.has(row.riotId);
    if (canUseRiotId) {
      assigned.add(row.riotId);
      return { ...row, suggestedAlias: row.riotId };
    }

    const resolved = disambiguateAlias({
      preferredAlias: `${row.riotId} (${regionShortLabel(row.region)})`,
      gameName: row.gameName,
      tagLine: row.tagLine,
      region: row.region,
      takenAliases: assigned,
    });
    assigned.add(resolved);
    return { ...row, suggestedAlias: resolved };
  });
}
