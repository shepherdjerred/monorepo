import { mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { z } from "zod";
import {
  countPartialRows,
  groupChampions,
  MAX_ROLLUP_SLICE_ROWS,
  readRollupRows,
  ROLLUP_SLICE_FILTER,
  rollupSliceCount,
} from "#src/meta/meta-rollup-query.ts";
import { rollUpMeta } from "#src/meta/meta-rollup.ts";
import {
  META_PARTIALS_TABLE,
  META_PARTIALS_VERSION,
} from "#src/report-lake/crawl/meta-partials.ts";
import { withDuckDBConnection } from "#src/reports/duckdb/instance.ts";

/**
 * The grouped roll-up against synthetic partials. With no row limit every
 * champion is read at once, so any other limit must reproduce its output.
 */

const NOW = new Date("2027-01-21T02:00:00.000Z");
const THRESHOLDS = { minSliceGames: 1, minEntryGames: 3, minMatchupGames: 3 };
const ONE_SLICE = Number.MAX_SAFE_INTEGER;
const SMALL_GROUPS = 200;
/** Has about twenty times the item rows of any other champion. */
const POPULAR = 1;

let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "meta-rollup-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/**
 * Writes one day's partials. `seed` varies the counts between days, and
 * `erasedChampion` leaves out what one player's games on it had added.
 */
async function writeDay(
  build: string,
  day: string,
  options: {
    champions: number;
    seed: number;
    erasedChampion?: number;
    patches?: number;
    /** An opponent that no champion row names. */
    unnamedOpponent?: number;
  },
): Promise<string> {
  const directory = path.join(
    root,
    build,
    META_PARTIALS_TABLE,
    `ingest_day=${day}`,
  );
  await mkdir(directory, { recursive: true });
  const file = path.join(
    directory,
    `partials-v${META_PARTIALS_VERSION.toString()}-test.parquet`,
  );
  const erased = (options.erasedChampion ?? -1).toString();
  const seed = options.seed.toString();
  const unnamed = options.unnamedOpponent?.toString() ?? "";
  await withDuckDBConnection(async (session) => {
    await session.run(`COPY (
      WITH picks AS (
        SELECT c::INTEGER AS champion_id, tier, patch,
          CASE WHEN c % 2 = 0 THEN 'TOP' ELSE 'MIDDLE' END AS role
        FROM range(1, ${(options.champions + 1).toString()}) AS champions(c),
          (VALUES ('gold'), ('diamond'), ('unranked')) AS tiers(tier),
          (SELECT '16.' || p AS patch FROM range(9, ${(9 + (options.patches ?? 2)).toString()}) AS numbers(p)) AS patches
      ), counted AS (
        SELECT 'matches' AS kind, patch, tier, '' AS role, 0 AS champion_id,
          '' AS key1, '' AS key2, 500 AS games
        FROM picks GROUP BY ALL
        UNION ALL
        SELECT 'champion', patch, tier, role, champion_id,
          'Champion' || champion_id, '', 40 + (champion_id * ${seed}) % 7
        FROM picks
        UNION ALL
        SELECT 'ban', patch, tier, '', champion_id, '', '', 5 FROM picks
        UNION ALL
        SELECT 'item', patch, tier, role, champion_id, item::VARCHAR, '',
          1 + (item * ${seed}) % 4
        FROM picks, range(1000, 1400) AS items(item)
        WHERE champion_id = ${POPULAR.toString()} OR item < 1020
        UNION ALL
        SELECT 'matchup', p.patch, p.tier, p.role, p.champion_id,
          o.champion_id::VARCHAR, '', 1 + (o.champion_id * ${seed}) % 5
        FROM picks p JOIN picks o USING (patch, tier, role)
        UNION ALL
        SELECT 'matchup', patch, tier, role, champion_id, '${unnamed}', '', 9
        FROM picks WHERE champion_id = 2 AND '${unnamed}' <> ''
      )
      SELECT kind, patch, 420::INTEGER AS queue_id, tier, role, champion_id,
        key1, key2,
        (games - (champion_id = ${erased})::INTEGER)::BIGINT AS games,
        (games // 2)::BIGINT AS wins
      FROM counted
      WHERE games > (champion_id = ${erased})::INTEGER
    ) TO '${file.replaceAll("'", "''")}' (FORMAT parquet)`);
  });
  return file;
}

async function servingFiles(
  build: string,
  maxRowsPerSlice?: number,
): Promise<Map<string, string>> {
  const buildDir = path.join(root, build);
  await rollUpMeta({
    buildDir,
    buildId: "same",
    now: NOW,
    thresholds: THRESHOLDS,
    ...(maxRowsPerSlice === undefined ? {} : { maxRowsPerSlice }),
  });
  return await readServingFiles(build);
}

async function readServingFiles(build: string): Promise<Map<string, string>> {
  const buildDir = path.join(root, build);
  const names = [
    ...new Bun.Glob("meta/v1/**/*.json").scanSync({ cwd: buildDir }),
  ].toSorted();
  return new Map(
    await Promise.all(
      names.map(
        async (name) =>
          [
            name.replaceAll(path.sep, "/"),
            await readFile(path.join(buildDir, name), "utf8"),
          ] as const,
      ),
    ),
  );
}

const SliceSizeSchema = z.object({ rows: z.bigint().transform(Number) });

async function sliceSizes(files: string[], slices: number): Promise<number[]> {
  return await withDuckDBConnection(async (session) => {
    const sizes: number[] = [];
    for (let slice = 0; slice < slices; slice++) {
      const [row] = await session.run(
        `SELECT count(*) AS rows FROM read_parquet($1) WHERE ${ROLLUP_SLICE_FILTER}`,
        [session.list(files), slices, slice],
      );
      sizes.push(SliceSizeSchema.parse(row).rows);
    }
    return sizes;
  });
}

async function summedRows(files: string[], maxRowsPerSlice: number) {
  const options = { thresholds: THRESHOLDS, maxRowsPerSlice };
  const { rows, groups } = await withDuckDBConnection(async (session) => {
    const counts = await countPartialRows(session, files);
    const shared = groupChampions(
      [...counts.detailByChampion.keys()],
      counts.detailByChampion,
      maxRowsPerSlice,
    );
    const summed = await readRollupRows(session, files, {
      ...options,
      part: { overviewRows: counts.overview },
    });
    for (const part of shared) {
      summed.push(
        ...(await readRollupRows(session, files, { ...options, part })),
      );
    }
    return { rows: summed, groups: shared.length };
  });
  return { rows: rows.map((row) => JSON.stringify(row)).toSorted(), groups };
}

describe("groupChampions", () => {
  const rows = new Map([
    [1, 25],
    [2, 6],
    [3, 5],
    [4, 4],
    [5, 1],
  ]);

  test("keeps groups within the limit and gives a larger champion its own", () => {
    expect(groupChampions([1, 2, 3, 4, 5], rows, 10)).toEqual([
      { championIds: [1], rows: 25 },
      { championIds: [2, 4], rows: 10 },
      { championIds: [3, 5], rows: 6 },
    ]);
  });

  test("places every champion once, also one without detail rows", () => {
    expect(groupChampions([], rows, 10)).toEqual([]);
    expect(groupChampions([3, 9], rows, 10)).toEqual([
      { championIds: [3, 9], rows: 5 },
    ]);
  });
});

describe("rollupSliceCount", () => {
  test("adds slices as rows are added, so a slice stays within the limit", () => {
    expect(rollupSliceCount(0, 10)).toBe(1);
    expect(rollupSliceCount(10, 10)).toBe(1);
    expect(rollupSliceCount(11, 10)).toBe(2);
  });

  test("splits the full 42 days finely enough to stay in memory", () => {
    // 15 production days held 18.5 million rows, so 42 hold about 52 million.
    // The number is fixed so that raising the limit fails here: one query
    // started to spill at about 9 million rows.
    expect(
      rollupSliceCount(52_000_000, MAX_ROLLUP_SLICE_ROWS),
    ).toBeGreaterThanOrEqual(26);
  });
});

describe("grouped roll-up", () => {
  test("gives the same rows and the same files as one query over every day", async () => {
    const files = [
      await writeDay("all", "2027-01-18", { champions: 12, seed: 1 }),
      await writeDay("all", "2027-01-19", { champions: 12, seed: 2 }),
      await writeDay("all", "2027-01-20", { champions: 12, seed: 3 }),
    ];

    const oneQuery = await summedRows(files, ONE_SLICE);
    expect(oneQuery.groups).toBe(1);
    expect(oneQuery.rows.length).toBeGreaterThan(1000);
    expect(new Set(oneQuery.rows).size).toBe(oneQuery.rows.length);
    const grouped = await summedRows(files, SMALL_GROUPS);
    expect(grouped.groups).toBeGreaterThan(3);
    expect(grouped.rows).toEqual(oneQuery.rows);

    const whole = await servingFiles("all", ONE_SLICE);
    expect(whole.size).toBeGreaterThan(12);
    expect(await servingFiles("all", SMALL_GROUPS)).toEqual(whole);
    expect(await servingFiles("all")).toEqual(whole);
  });

  test("a champion with most of the rows is spread over the slices", async () => {
    const file = await writeDay("skew", "2027-01-20", {
      champions: 12,
      seed: 1,
      patches: 12,
    });
    const slices = 4;
    const sizes = await sliceSizes([file], slices);
    const total = sizes.reduce((sum, size) => sum + size, 0);
    const [popular] = await withDuckDBConnection(
      async (session) =>
        await session.run(
          "SELECT count(*) AS rows FROM read_parquet($1) WHERE champion_id = $2",
          [session.list([file]), POPULAR],
        ),
    );
    const popularShare = SliceSizeSchema.parse(popular).rows / total;
    expect(popularShare).toBeGreaterThan(0.5);
    // Sliced by champion alone, one slice would hold all of them.
    expect(Math.max(...sizes) / total).toBeLessThan(popularShare);
  });

  test("a failure part-way leaves the previous files and nothing half-written", async () => {
    const day = "2027-01-20";
    await writeDay("failing", day, { champions: 12, seed: 1 });
    const before = await servingFiles("failing", SMALL_GROUPS);

    // Champion 2 isn't in the first group, so files are already written.
    await writeDay("failing", day, {
      champions: 12,
      seed: 2,
      unnamedOpponent: 999,
    });
    await expect(servingFiles("failing", SMALL_GROUPS)).rejects.toThrow(
      "Champion 999 has no name",
    );
    expect(await readServingFiles("failing")).toEqual(before);
    const left = await readdir(path.join(root, "failing"));
    expect(left.toSorted()).toEqual([META_PARTIALS_TABLE, "meta"].toSorted());
  });

  test("a day rewritten after an erasure is summed without the erased games", async () => {
    const day = "2027-01-20";
    await writeDay("erasure", "2027-01-19", { champions: 6, seed: 1 });
    await writeDay("erasure", day, { champions: 6, seed: 2 });
    const before = await servingFiles("erasure", SMALL_GROUPS);

    await writeDay("erasure", day, {
      champions: 6,
      seed: 2,
      erasedChampion: 2,
    });
    const after = await servingFiles("erasure", SMALL_GROUPS);
    expect(after).toEqual(await servingFiles("erasure", ONE_SLICE));
    const champion = "meta/v1/champions/2.json";
    const gamesIn = (files: Map<string, string>) =>
      z
        .object({
          slices: z.array(
            z.object({
              context: z.object({ bracket: z.string() }),
              sample: z.object({ games: z.number() }),
            }),
          ),
        })
        .parse(JSON.parse(files.get(champion) ?? "null"))
        .slices.filter((slice) => slice.context.bracket === "all")
        .map((slice) => slice.sample.games);
    // One game fewer in each of the three tiers, on both patches.
    expect(gamesIn(after)).toEqual(gamesIn(before).map((games) => games - 3));
  });

  test("no days, one day and a single champion", async () => {
    await mkdir(path.join(root, "none"));
    expect(await servingFiles("none", SMALL_GROUPS)).toEqual(new Map());

    await writeDay("day", "2027-01-20", { champions: 12, seed: 1 });
    expect(await servingFiles("day", SMALL_GROUPS)).toEqual(
      await servingFiles("day", ONE_SLICE),
    );

    await writeDay("single", "2027-01-20", { champions: 1, seed: 1 });
    const single = await servingFiles("single", SMALL_GROUPS);
    expect(single.has("meta/v1/champions/1.json")).toBe(true);
    expect(single).toEqual(await servingFiles("single", ONE_SLICE));
    // Far more slices than keys to share out: the empty ones add nothing.
    expect(await servingFiles("single", 20)).toEqual(single);
  });
});
