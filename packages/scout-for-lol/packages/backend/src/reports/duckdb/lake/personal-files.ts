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
  PersonalGamesReader,
  PersonalLakeFiles,
} from "#src/reports/duckdb/lake/files.ts";
import type { PersonalGames } from "#src/reports/duckdb/lake/personal-games.ts";
import {
  withPersonalGames,
  type PersonalStoreRead,
} from "#src/reports/duckdb/lake/personal-union.ts";

const logger = createLogger("report-lake-personal-files");

/**
 * Reading the erased list for each query is what makes an erasure take effect
 * at once, before any file is cleaned. All of them are read, not only the
 * unfinished ones, because a saved game can also come from the main store,
 * which is never cleaned.
 */
type ErasedPlayersSource = () => Promise<readonly string[]>;

const fromPostgres: ErasedPlayersSource = async () => {
  const rows = await prisma.erasedPuuid.findMany({
    select: { puuidHash: true },
    orderBy: { puuidHash: "asc" },
  });
  return rows.map((row) => row.puuidHash);
};

async function openPersonalStore(
  lakeDir: string,
  games: PersonalGames,
  erasedPlayers: ErasedPlayersSource,
): Promise<PersonalStoreRead> {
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
 * What a page passes to the lake to also read `games`. Their files are part of
 * the read's one snapshot, so the read starts again when a build goes away.
 *
 * It belongs to one viewer: make it for each request and never keep it.
 */
export function personalGamesReader(games: PersonalGames): PersonalGamesReader {
  return personalGamesReaderForTest(games, fromPostgres);
}

/** With a list of erased players of the test's own. No page may choose it. */
export function personalGamesReaderForTest(
  games: PersonalGames,
  erasedPlayers: ErasedPlayersSource,
): PersonalGamesReader {
  return async (lakeDir): Promise<PersonalLakeFiles> => {
    const store = await openPersonalStore(lakeDir, games, erasedPlayers);
    return {
      paths: Object.values(store.tables).flat(),
      addTo: (main) => withPersonalGames(store, main),
    };
  };
}
