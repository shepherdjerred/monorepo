import path from "node:path";
import type { DuckDbColumnType } from "@scout-for-lol/data";
import { resolveLakeDir } from "#src/report-lake/paths.ts";
import {
  MATCH_LAKE_COLUMNS,
  MATCH_TEAM_BAN_LAKE_COLUMNS,
  MATCH_TEAM_LAKE_COLUMNS,
  lakeSchemaFingerprintOf,
} from "#src/report-lake/schema.ts";

/**
 * The store of games people saved for themselves.
 *
 * It has the main store's layout (`report-lake/paths.ts`) in a folder of its
 * own, so no reader of the main store can open it by leaving something out.
 * It holds only what the owner's pages show: no raw documents, no timelines
 * and no account or competition tables.
 */
export function personalLakeDir(lakeDir = resolveLakeDir()): string {
  return path.join(lakeDir, "personal");
}

export const PERSONAL_LAKE_TABLES = [
  "matches",
  "match_teams",
  "match_team_bans",
] as const;
export type PersonalLakeTable = (typeof PERSONAL_LAKE_TABLES)[number];

export const PERSONAL_LAKE_COLUMNS: Readonly<
  Record<PersonalLakeTable, Readonly<Record<string, DuckDbColumnType>>>
> = {
  matches: MATCH_LAKE_COLUMNS,
  match_teams: MATCH_TEAM_LAKE_COLUMNS,
  match_team_bans: MATCH_TEAM_BAN_LAKE_COLUMNS,
};

export function personalLakeFingerprint(): string {
  return lakeSchemaFingerprintOf(PERSONAL_LAKE_COLUMNS);
}

export function personalTableFiles(
  buildDir: string,
  table: PersonalLakeTable,
): string[] {
  return [
    ...new Bun.Glob(`${table}/*.parquet`).scanSync({
      cwd: buildDir,
      absolute: true,
    }),
  ].toSorted();
}
