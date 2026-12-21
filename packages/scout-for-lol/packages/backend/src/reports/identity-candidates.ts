import type { LeaguePuuid } from "@scout-for-lol/domain/identity/league-account.ts";
import { z } from "zod";

export const IdentityRowSchema = z.object({
  puuid: z.string(),
  riot_id: z.string(),
  games: z.union([z.bigint(), z.number()]).transform(Number),
  // Cast to VARCHAR in SQL: DuckDB hands back a DuckDBTimestampValue object,
  // not a string or a Date, and an ISO string is what callers render anyway.
  first_seen: z.string(),
  last_seen: z.string(),
});

export type IdentityRow = z.infer<typeof IdentityRowSchema>;

export type IdentityCandidate = {
  puuids: string[];
  matchedBy: "alias" | "riot_id";
  trackedAlias: string | undefined;
  multiNameMatch?: boolean | undefined;
};

export function historyByPuuid(
  rows: readonly IdentityRow[],
): Map<string, IdentityRow[]> {
  const grouped = new Map<string, IdentityRow[]>();
  for (const row of rows) {
    grouped.set(row.puuid, [...(grouped.get(row.puuid) ?? []), row]);
  }
  return grouped;
}

export function summariseIdentityCandidate(
  rows: readonly IdentityRow[],
  matchedBy: "alias" | "riot_id",
  trackedAlias: string | undefined,
  multiNameMatch?: boolean,
) {
  if (rows.length === 0) return null;
  // Each PUUID's history is ordered by the lake query, but a tracked person can
  // span several PUUID partitions. Re-sort the combined rows so the display
  // name, Riot-ID order, and lastSeen all describe the newest account event.
  const ordered = [...rows].sort((left, right) =>
    right.last_seen.localeCompare(left.last_seen),
  );
  const mostRecent = ordered[0];
  if (mostRecent === undefined) return null;
  return {
    displayName: trackedAlias ?? mostRecent.riot_id,
    puuids: [...new Set(ordered.map((row) => row.puuid))],
    riotIds: [...new Set(ordered.map((row) => row.riot_id))],
    games: ordered.reduce((total, row) => total + row.games, 0),
    firstSeen:
      ordered
        .map((row) => row.first_seen)
        .sort((left, right) => left.localeCompare(right))[0] ??
      mostRecent.first_seen,
    lastSeen: mostRecent.last_seen,
    matchedBy,
    trackedAlias,
    ...(multiNameMatch === true ? { multiNameMatch: true } : {}),
  };
}

type TrackedAccountSummary = {
  readonly puuid: LeaguePuuid;
  readonly player_alias: string;
};

export function collectRiotIdCandidates(input: {
  riotIdMatches: readonly string[];
  claimed: Set<string>;
  expandedGroups: readonly (readonly TrackedAccountSummary[])[];
}): IdentityCandidate[] {
  const ownerByPuuid = new Map<string, readonly TrackedAccountSummary[]>();
  for (const group of input.expandedGroups) {
    for (const account of group) ownerByPuuid.set(account.puuid, group);
  }
  const results: IdentityCandidate[] = [];
  for (const puuid of input.riotIdMatches) {
    // Re-check after each expansion: two matching accounts may belong to the
    // same person, and the first one claims the whole account set.
    if (input.claimed.has(puuid)) continue;
    // A Riot ID that belongs to a tracked account resolves to the whole
    // person, not that one account.
    const owner = ownerByPuuid.get(puuid);
    const candidatePuuids =
      owner === undefined
        ? [puuid]
        : [...new Set(owner.map((account) => account.puuid))];
    for (const claimedPuuid of candidatePuuids) input.claimed.add(claimedPuuid);
    results.push({
      puuids: candidatePuuids,
      matchedBy: owner === undefined ? "riot_id" : "alias",
      trackedAlias: owner?.[0]?.player_alias,
    });
  }
  return results;
}
