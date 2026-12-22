import type {
  PlexSettingsRow,
  TautulliSessionRow,
  WatchHistoryEntry,
} from "#shared/watch-history/contract.ts";

function nonEmpty(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

function parseTimestamp(
  value: number | string | null | undefined,
): Date | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value <= 0) return null;
    const ms = value < 1e12 ? value * 1000 : value;
    const parsed = new Date(ms);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  const trimmed = value.trim();
  if (trimmed === "") return null;
  if (/^\d+$/u.test(trimmed)) return parseTimestamp(Number(trimmed));
  const parsed = new Date(trimmed);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function normalizePlexKind(
  mediaType: number | string | null | undefined,
  kind: string | null | undefined,
  guid: string | null,
  seriesGuid: string | null,
): "movie" | "series" | "episode" {
  const raw = (kind ?? (typeof mediaType === "string" ? mediaType : ""))
    .trim()
    .toLowerCase();
  if (mediaType === 1 || raw === "movie") return "movie";
  if (mediaType === 4 || raw === "episode") return "episode";
  if (mediaType === 2 || raw === "show" || raw === "series") return "series";
  if (seriesGuid !== null) return "episode";
  if (guid?.startsWith("plex://episode/") === true) return "episode";
  if (guid?.startsWith("plex://show/") === true) return "series";
  return "movie";
}

function parseOptionalPositiveInt(
  value: number | string | undefined,
): number | undefined {
  if (value === undefined) return undefined;
  const num = typeof value === "number" ? value : Number(value);
  return Number.isSafeInteger(num) && num > 0 ? num : undefined;
}

function parseSinglePlexRow(
  row: PlexSettingsRow,
  serverMachineId: string | undefined,
): WatchHistoryEntry | null {
  const viewedAt = parseTimestamp(row.last_viewed_at ?? row.viewed_at);
  const rawCount = row.view_count ?? 1;
  if (viewedAt === null || rawCount <= 0) return null;
  const guid = nonEmpty(row.guid);
  const seriesGuid =
    nonEmpty(row.series_guid) ?? nonEmpty(row.grandparent_guid);
  const kind = normalizePlexKind(row.media_type, row.kind, guid, seriesGuid);
  const sourceViewId = parseOptionalPositiveInt(row.id);
  return {
    source: "plex",
    viewSource: "last_watched",
    ...(sourceViewId === undefined ? {} : { sourceViewId }),
    ...(serverMachineId === undefined ? {} : { serverMachineId }),
    serverAccountId: String(row.account_id),
    guid,
    seriesGuid,
    kind,
    title: nonEmpty(row.title) ?? "",
    seriesTitle: nonEmpty(row.series_title) ?? nonEmpty(row.grandparent_title),
    year: row.year ?? null,
    posterPath: null,
    seasonNumber: row.season_number ?? row.parent_index ?? null,
    episodeNumber: row.episode_number ?? row.index ?? null,
    viewedAt: viewedAt.toISOString(),
    viewCount: rawCount,
  };
}

/**
 * Pure parser for Plex SQLite `metadata_item_settings` (and view-history joins)
 * into normalized watch-history entries ready for `importWatchHistory`.
 */
export function parsePlexSettingsRows(
  rows: readonly PlexSettingsRow[],
  options: { serverMachineId?: string | undefined } = {},
): WatchHistoryEntry[] {
  const entries: WatchHistoryEntry[] = [];
  for (const row of rows) {
    const parsed = parseSinglePlexRow(row, options.serverMachineId);
    if (parsed !== null) entries.push(parsed);
  }
  return entries;
}

function normalizeTautulliKind(
  mediaType: string,
): "movie" | "series" | "episode" {
  const normalized = mediaType.trim().toLowerCase();
  if (normalized === "episode") return "episode";
  if (normalized === "show" || normalized === "series") return "series";
  return "movie";
}

function parseSingleTautulliRow(
  row: TautulliSessionRow,
  minPercent: number,
  serverMachineId: string | undefined,
): WatchHistoryEntry | null {
  if (row.percent_complete !== undefined && row.percent_complete < minPercent) {
    return null;
  }
  const viewedAt = parseTimestamp(row.stopped ?? row.started);
  if (viewedAt === null) return null;
  const sourceViewId = parseOptionalPositiveInt(row.id);
  return {
    source: "tautulli",
    viewSource: "view",
    ...(sourceViewId === undefined ? {} : { sourceViewId }),
    ...(serverMachineId === undefined ? {} : { serverMachineId }),
    serverAccountId: String(row.user_id),
    guid: nonEmpty(row.guid),
    seriesGuid: nonEmpty(row.grandparent_guid),
    kind: normalizeTautulliKind(row.media_type),
    title: nonEmpty(row.title) ?? nonEmpty(row.full_title) ?? "",
    seriesTitle: nonEmpty(row.grandparent_title),
    year: row.year ?? null,
    posterPath: null,
    seasonNumber: row.season_number ?? row.parent_media_index ?? null,
    episodeNumber: row.episode_number ?? row.media_index ?? null,
    viewedAt: viewedAt.toISOString(),
    viewCount: 1,
  };
}

/**
 * Pure parser for Tautulli SQLite `session_history` rows into normalized
 * watch-history entries ready for `importWatchHistory`.
 */
export function parseTautulliHistoryRows(
  rows: readonly TautulliSessionRow[],
  options: {
    serverMachineId?: string | undefined;
    minPercentComplete?: number | undefined;
  } = {},
): WatchHistoryEntry[] {
  const minPercent = options.minPercentComplete ?? 0;
  const entries: WatchHistoryEntry[] = [];
  for (const row of rows) {
    const parsed = parseSingleTautulliRow(
      row,
      minPercent,
      options.serverMachineId,
    );
    if (parsed !== null) entries.push(parsed);
  }
  return entries;
}
