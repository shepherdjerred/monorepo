import { prisma } from "#src/database/index.ts";
import { createLogger } from "#src/logger.ts";
import { readBuildFingerprint } from "#src/report-lake/build-manifest.ts";
import { readCurrentBuildDir } from "#src/report-lake/paths.ts";
import {
  personalLakeDir,
  personalLakeFingerprint,
  personalTableFiles,
  type PersonalLakeTable,
} from "#src/report-lake/personal/personal-lake.ts";
import type {
  LakeFiles,
  PersonalLakeFiles,
} from "#src/reports/duckdb/lake/files.ts";
import type { PersonalGames } from "#src/reports/duckdb/lake/personal-games.ts";

const logger = createLogger("report-lake-personal-files");

/**
 * Reading the erased list for each query is what makes an erasure take effect
 * at once, before any file is cleaned. All of them are read, not only the
 * unfinished ones, because a saved game can also come from the main store,
 * which is never cleaned.
 */
export type ErasedPlayersSource = () => Promise<readonly string[]>;

const fromPostgres: ErasedPlayersSource = async () => {
  const rows = await prisma.erasedPuuid.findMany({
    select: { puuidHash: true },
    orderBy: { puuidHash: "asc" },
  });
  return rows.map((row) => row.puuidHash);
};

export async function resolvePersonalLakeFiles(
  lakeDir: string,
  games: PersonalGames,
  erasedPlayers: ErasedPlayersSource = fromPostgres,
): Promise<PersonalLakeFiles> {
  const erased = await erasedPlayers();
  const buildDir = await readCurrentBuildDir(personalLakeDir(lakeDir));
  const files = (table: PersonalLakeTable): readonly string[] =>
    buildDir === undefined ? [] : personalTableFiles(buildDir, table);
  if (
    buildDir !== undefined &&
    (await readBuildFingerprint(buildDir)) !== personalLakeFingerprint()
  ) {
    // A release that changes the match columns rebuilds this store within
    // minutes. Until then the rest of the page still works.
    logger.warn("The personal store has other columns; reading without it");
    return {
      tables: { matches: [], match_teams: [], match_team_bans: [] },
      games,
      erased,
    };
  }
  return {
    tables: {
      matches: files("matches"),
      match_teams: files("match_teams"),
      match_team_bans: files("match_team_bans"),
    },
    games,
    erased,
  };
}

/**
 * A lake resolver that adds `games`' files, so they are part of the same
 * snapshot and are replaced with it when a build goes away during the read.
 */
export function withPersonalFiles<Access>(
  resolve: (lakeDir: string, access: Access) => Promise<LakeFiles>,
  games: PersonalGames | undefined,
): (lakeDir: string, access: Access) => Promise<LakeFiles> {
  if (games === undefined) return resolve;
  return async (lakeDir, access) => ({
    ...(await resolve(lakeDir, access)),
    personal: await resolvePersonalLakeFiles(lakeDir, games),
  });
}
