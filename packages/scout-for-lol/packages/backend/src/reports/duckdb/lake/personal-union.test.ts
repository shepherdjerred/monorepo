import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  RiotMatchIdSchema,
  type LeaguePuuid,
  type RiotMatchId,
} from "@scout-for-lol/data";
import { z } from "zod";
import configuration from "#src/configuration.ts";
import { puuidHash } from "#src/league/crawl/crawl-config.ts";
import {
  flattenMatch,
  flattenMatchTeamBans,
  flattenMatchTeams,
} from "#src/report-lake/flatten.ts";
import { copyNdjsonToParquet } from "#src/report-lake/parquet/copy-ndjson.ts";
import {
  buildDirPath,
  ensureLakeScaffold,
  publishBuild,
} from "#src/report-lake/paths.ts";
import {
  PERSONAL_LAKE_COLUMNS,
  PERSONAL_LAKE_TABLES,
  personalLakeDir,
  personalLakeFingerprint,
} from "#src/report-lake/personal/personal-lake.ts";
import {
  matchStagingFilePath,
  matchTeamBanStagingFilePath,
  matchTeamStagingFilePath,
} from "#src/report-lake/staging.ts";
import { withDuckDBConnection } from "#src/reports/duckdb/instance.ts";
import {
  buildMatchDimensionSource,
  buildMatchesSource,
  buildMatchTeamBansSource,
  buildMatchTeamsSource,
  listParam,
  resolveLakeFiles,
  scalarParam,
  type LakeFiles,
  type SqlFragment,
} from "#src/reports/duckdb/lake.ts";
import { ALL_POPULATION } from "#src/reports/duckdb/lake/all-population.ts";
import { personalGamesReaderForTest } from "#src/reports/duckdb/lake/personal-files.ts";
import {
  ownPersonalGames,
  wholePersonalGame,
  type PersonalGames,
} from "#src/reports/duckdb/lake/personal-games.ts";
import { REMOVED_PLAYER_NAME } from "#src/reports/duckdb/lake/personal-union.ts";
import { retryLakeQuery } from "#src/reports/duckdb/lake/query-retry.ts";
import { runSource } from "#src/reports/duckdb/lake/statement.ts";
import {
  personalTestMatch,
  personalTestName,
  personalTestPlayer,
} from "#src/testing/personal/personal-fixtures.ts";

const ANA = personalTestPlayer(0);
const BEN = personalTestPlayer(1);
const CY = personalTestPlayer(3);
const PLAYERS = 16;
/** Saved by Ana, and nowhere else. */
const SAVED = game(1);
/** In the main store only. */
const TRACKED = game(2);
/** In both stores. */
const BOTH = game(3);
/** Saved by someone else, with Ana in it. */
const SOMEONE_ELSES = game(4);

const NOTHING: SqlFragment = { sql: "", params: [] };

let lakeDir = "";
let erased: string[] = [];

function game(number: number): RiotMatchId {
  return RiotMatchIdSchema.parse(`EUW1_710000000${number.toString()}`);
}

function ndjson(rows: readonly object[]): string {
  return rows.map((row) => `${JSON.stringify(row)}\n`).join("");
}

async function tables(ids: readonly RiotMatchId[]) {
  const matches = await Promise.all(
    ids.map(async (id) => {
      const match = await personalTestMatch(id);
      // The fixture is an Arena game, which has no team rows.
      const info = { ...match.info, gameMode: "CLASSIC", queueId: 420 };
      return { ...match, info };
    }),
  );
  return {
    matches: matches.flatMap((match) => flattenMatch(match)),
    match_teams: matches.flatMap((match) => flattenMatchTeams(match)),
    match_team_bans: matches.flatMap((match) => flattenMatchTeamBans(match)),
  };
}

async function writeMainStore(ids: readonly RiotMatchId[]): Promise<void> {
  await ensureLakeScaffold(lakeDir);
  for (const id of ids) {
    const rows = await tables([id]);
    await Bun.write(matchStagingFilePath(lakeDir, id), ndjson(rows.matches));
    await Bun.write(
      matchTeamStagingFilePath(lakeDir, id),
      ndjson(rows.match_teams),
    );
    await Bun.write(
      matchTeamBanStagingFilePath(lakeDir, id),
      ndjson(rows.match_team_bans),
    );
  }
}

async function writePersonalStore(
  ids: readonly RiotMatchId[],
  schemaFingerprint = personalLakeFingerprint(),
  buildId = "1-0001",
): Promise<string> {
  const storeDir = personalLakeDir(lakeDir);
  const buildDir = buildDirPath(storeDir, buildId);
  const rows = await tables(ids);
  for (const table of PERSONAL_LAKE_TABLES) {
    const sourcePath = path.join(buildDir, `${table}.ndjson`);
    const outputDirectory = path.join(buildDir, table);
    await mkdir(outputDirectory, { recursive: true });
    await Bun.write(sourcePath, ndjson(rows[table]));
    await withDuckDBConnection(async (session) => {
      await copyNdjsonToParquet(session, {
        sourcePath,
        outputDirectory,
        columns: PERSONAL_LAKE_COLUMNS[table],
        partitionByMonth: false,
      });
    });
  }
  await Bun.write(
    path.join(buildDir, "manifest.json"),
    JSON.stringify({ schemaFingerprint }),
  );
  await publishBuild(storeDir, buildId);
  return buildDir;
}

async function files(games: PersonalGames | undefined): Promise<LakeFiles> {
  const main = await resolveLakeFiles(lakeDir);
  return games === undefined
    ? main
    : {
        ...main,
        personal: await personalGamesReaderForTest(games, () =>
          Promise.resolve(erased),
        )(lakeDir),
      };
}

const RowSchema = z.looseObject({ match_id: z.string() });
type Row = z.infer<typeof RowSchema>;

async function read(source: SqlFragment | undefined): Promise<Row[]> {
  if (source === undefined) return [];
  return await runSource({
    source,
    sql: `SELECT * FROM (${source.sql})`,
    schema: RowSchema,
  });
}

function byPlayer(puuid: LeaguePuuid): SqlFragment {
  return { sql: "puuid = ?", params: [scalarParam(puuid)] };
}

function counts(rows: readonly Row[]): Record<string, number> {
  const found: Record<string, number> = {};
  for (const row of rows) {
    found[row.match_id] = (found[row.match_id] ?? 0) + 1;
  }
  return found;
}

function own(...ids: RiotMatchId[]): PersonalGames {
  return ownPersonalGames(ids.map((matchId) => ({ matchId, puuid: ANA })));
}

function whole(matchId: RiotMatchId): PersonalGames {
  const games = wholePersonalGame([{ matchId, puuid: ANA }], matchId);
  if (games === undefined) throw new Error("Not on the list");
  return games;
}

beforeEach(async () => {
  erased = [];
  lakeDir = await mkdtemp(path.join(tmpdir(), "personal-union-"));
  await writeMainStore([TRACKED, BOTH]);
  await writePersonalStore([SAVED, BOTH, SOMEONE_ELSES]);
});

afterEach(async () => {
  await rm(lakeDir, { recursive: true, force: true });
});

describe("a read with the viewer's own games", () => {
  test("finds their row in each, once, and no one else's", async () => {
    const source = buildMatchesSource(await files(own(SAVED, BOTH)), NOTHING);
    expect(counts(await read(source))).toEqual({
      [SAVED]: 1,
      [TRACKED]: PLAYERS,
      [BOTH]: PLAYERS,
    });
  });

  test("finds nothing of theirs for another player in the same game", async () => {
    const lake = await files(own(SAVED, BOTH));
    expect(counts(await read(buildMatchesSource(lake, byPlayer(BEN))))).toEqual(
      { [TRACKED]: 1, [BOTH]: 1 },
    );
    expect(counts(await read(buildMatchesSource(lake, byPlayer(ANA))))).toEqual(
      { [SAVED]: 1, [TRACKED]: 1, [BOTH]: 1 },
    );
  });

  test("keeps each account to its own games", async () => {
    // Two accounts of one person: Ana's in the first game, Ben's in the other.
    const games = ownPersonalGames([
      { matchId: SAVED, puuid: ANA },
      { matchId: SOMEONE_ELSES, puuid: BEN },
    ]);
    const rows = await read(
      buildMatchesSource(await files(games), {
        sql: "match_id IN (SELECT unnest(?))",
        params: [listParam([SAVED, SOMEONE_ELSES])],
      }),
    );
    expect(
      Object.fromEntries(rows.map((row) => [row.match_id, row["puuid"]])),
    ).toEqual({
      [SAVED]: ANA,
      [SOMEONE_ELSES]: BEN,
    });
    expect(rows).toHaveLength(2);
  });

  test("finds the teams and bans of those games only", async () => {
    const lake = await files(own(SAVED));
    for (const build of [buildMatchTeamsSource, buildMatchTeamBansSource]) {
      const found = counts(await read(build(lake, NOTHING)));
      expect(Object.keys(found).toSorted()).toEqual([SAVED, TRACKED, BOTH]);
      expect(found[SAVED]).toBe(found[TRACKED]);
    }
  });

  test("works before the main store has any game", async () => {
    await rm(matchStagingFilePath(lakeDir, TRACKED));
    await rm(matchStagingFilePath(lakeDir, BOTH));
    const source = buildMatchesSource(await files(own(SAVED)), NOTHING);
    expect(counts(await read(source))).toEqual({ [SAVED]: 1 });
  });
});

describe("a read of one whole game", () => {
  test("finds all its players, and no other saved game", async () => {
    const source = buildMatchesSource(await files(whole(SAVED)), NOTHING);
    expect(counts(await read(source))).toEqual({
      [SAVED]: PLAYERS,
      [TRACKED]: PLAYERS,
      [BOTH]: PLAYERS,
    });
  });

  test("isn't possible for a game that isn't on the list", () => {
    expect(
      wholePersonalGame([{ matchId: SAVED, puuid: ANA }], SOMEONE_ELSES),
    ).toBeUndefined();
  });

  test.each([SAVED, BOTH])(
    "hides an erased player at once, in either store (%s)",
    async (matchId) => {
      const onlyThis = {
        sql: "match_id = ?",
        params: [scalarParam(matchId)],
      };
      const before = await read(
        buildMatchesSource(await files(whole(matchId)), onlyThis),
      );
      expect(JSON.stringify(before, bigints)).toContain(personalTestName(3));

      erased = [puuidHash(CY)];
      const lake = await files(whole(matchId));
      const rows = await read(buildMatchesSource(lake, onlyThis));
      expect(rows).toHaveLength(PLAYERS);
      const text = JSON.stringify(rows, bigints);
      expect(text).not.toContain(personalTestName(3));
      expect(text).not.toContain(CY);
      expect(rows.filter((row) => row["puuid"] === null)).toEqual([
        expect.objectContaining({
          riot_id_game_name: REMOVED_PLAYER_NAME,
          riot_id_tagline: "",
          participant_kind: "unresolved",
        }),
      ]);
      const narrow = await read(buildMatchDimensionSource(lake, onlyThis));
      expect(JSON.stringify(narrow, bigints)).not.toContain(CY);
    },
  );
});

describe("a read of saved games", () => {
  test("never happens without a list", async () => {
    const source = buildMatchesSource(await files(undefined), NOTHING);
    expect(counts(await read(source))).toEqual({
      [TRACKED]: PLAYERS,
      [BOTH]: PLAYERS,
    });
  });

  test("adds nothing for an empty list", async () => {
    const source = buildMatchesSource(await files(own()), NOTHING);
    expect(Object.keys(counts(await read(source))).toSorted()).toEqual([
      TRACKED,
      BOTH,
    ]);
  });

  test("can't be mixed with the crawl", async () => {
    const lake = await files(own(SAVED));
    expect(() =>
      buildMatchesSource(lake, NOTHING, [], { population: ALL_POPULATION }),
    ).toThrow("can't read the crawl");
  });

  test("leaves the store out while it has another release's columns", async () => {
    await writePersonalStore([SAVED], "older");
    const source = buildMatchesSource(await files(own(SAVED)), NOTHING);
    expect(Object.keys(counts(await read(source))).toSorted()).toEqual([
      TRACKED,
      BOTH,
    ]);
  });

  test("starts again when the store's files are replaced during it", async () => {
    const replaced = await writePersonalStore([SAVED]);
    let attempts = 0;
    const found = await retryLakeQuery(
      lakeDir,
      async (lake) => {
        attempts += 1;
        if (attempts === 1) {
          await writePersonalStore([SAVED], undefined, "2-0001");
          await rm(replaced, { recursive: true });
        }
        return counts(await read(buildMatchesSource(lake, NOTHING)));
      },
      configuration.runtimeCapabilities,
      async () => await files(own(SAVED)),
    );
    expect(attempts).toBe(2);
    expect(found[SAVED]).toBe(1);
  });
});

function bigints(_key: string, value: unknown): unknown {
  return typeof value === "bigint" ? value.toString() : value;
}
