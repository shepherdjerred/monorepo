import type { MigrationRecord } from "#shared/migration.ts";
import {
  externalKeys,
  type NormalizationIndex,
  type Target,
} from "./normalization-index.ts";

type RequestRecord = Extract<MigrationRecord, { kind: "request" }>;
export const approvedRequest = (status: number | undefined) =>
  status === 2 || status === 5;
const failed = (reason: string) => ({ mediaIds: [], reason });

function exactTarget(
  ids: Target["externalIds"],
  index: NormalizationIndex,
  kind: "series" | "movie" | "season",
  season: number | null = null,
) {
  const key = externalKeys(ids, kind, season, null)[0];
  const candidates = key === undefined ? [] : (index.identities.get(key) ?? []);
  const matches = candidates.filter((target) => {
    const identity =
      kind === "season"
        ? (target.seriesExternalIds ?? target.externalIds)
        : target.externalIds;
    return Object.entries(ids).every(
      ([name, value]) => Reflect.get(identity, name) === value,
    );
  });
  return matches.length === 1 ? matches[0] : undefined;
}

/** Both the review and the personal claim must resolve the entire selection, never its parent instead. */
export function requestScope(record: RequestRecord, index: NormalizationIndex) {
  const root = exactTarget(
    record.externalIds,
    index,
    record.scope === "movie" ? "movie" : "series",
  );
  if (root === undefined) return failed("canonical_identity_not_exact");
  if (record.scope === "movie" || record.scope === "series")
    return { mediaIds: [root.mediaId], reason: null };
  if (record.scope !== "season") return failed("episode_scope_not_captured");
  if (!record.active || !approvedRequest(record.sourceStatus))
    return failed("source_request_not_approved_or_fulfilled");
  const statuses = record.seasonStatuses;
  if (statuses === undefined)
    return failed("source_season_status_not_captured");
  const seasons = statuses
    .filter(({ status }) => approvedRequest(status))
    .map(({ season }) => season)
    .sort((a, b) => a - b);
  if (
    seasons.length === 0 ||
    new Set(statuses.map(({ season }) => season)).size !== statuses.length ||
    JSON.stringify(seasons) !==
      JSON.stringify([...record.seasons].sort((a, b) => a - b))
  )
    return failed("selected_seasons_inconsistent");
  const mediaIds: string[] = [];
  for (const season of seasons) {
    const match = exactTarget(record.externalIds, index, "season", season);
    if (match === undefined)
      return failed("selected_season_catalog_incomplete");
    const parent = match.seriesExternalIds ?? match.externalIds;
    if (
      Object.entries(root.externalIds).some(
        ([key, value]) =>
          Reflect.has(parent, key) && Reflect.get(parent, key) !== value,
      )
    )
      return failed("selected_season_catalog_incomplete");
    mediaIds.push(match.mediaId);
  }
  return { mediaIds, reason: null };
}
