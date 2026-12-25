import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { BASE_MANIFEST } from "./__fixtures__/manifest-base.ts";
import fixture from "./__fixtures__/champion-meta.fixture.json";
import {
  buildChampionMetaSnapshot,
  buildChampionMetaSnapshotV2,
  type FetchLike,
} from "./refresh.ts";
import {
  SNAPSHOT_V2_BUDGET,
  SNAPSHOT_V2_DIRECTORY,
  SNAPSHOT_V2_MAX_CHANGED_FILES,
} from "@scout-for-lol/data/meta/snapshot-v2-budget.ts";
import {
  assertSnapshotWithinBudget,
  parseSnapshotV2,
  serializeSnapshotV2,
  snapshotBudgetViolations,
} from "./snapshot-v2-files.ts";
import {
  changedFileCount,
  readSnapshotDirectory,
  refreshSnapshotDirectory,
  snapshotChangeSet,
  writeSnapshotDirectory,
} from "./snapshot-v2-fs.ts";
import { matchupOf } from "./snapshot-v2.ts";
import { EMPTY_SNAPSHOT_V2 } from "./snapshot-v2-schema.ts";

const ORIGIN = "https://meta.test";
const QUERY = "patch=16.3&queue=420&bracket=all";
const SCOUT_ROOT = path.resolve(import.meta.dirname, "../../../../..");

function rate(value: number) {
  return { value, lower: value - 0.05, upper: value + 0.05 };
}

function json(body: unknown, init: ResponseInit = {}): Response {
  return Response.json(body, init);
}

function apiError(status: number, code: string) {
  return json({ error: { code, message: code } }, { status });
}

const MANIFEST = {
  ...BASE_MANIFEST,
  lane: { firstDay: "2026-01-05", lastDay: "2026-01-07", days: 3 },
  champions: [
    { id: 103, name: "Ahri" },
    { id: 145, name: "Kai'Sa" },
    { id: 238, name: "Zed" },
  ],
  caveats: ["Counts come from the crawl."],
};

function fixtureChampion(id: number) {
  const found = fixture.champions.find((champion) => champion.id === id);
  if (found === undefined)
    throw new Error(`no fixture champion ${id.toString()}`);
  return found;
}

const ahri = fixtureChampion(103);
const kaisa = fixtureChampion(145);

/** Zed is a second mid laner: Ahri and Zed list each other. */
const zed = { ...ahri, id: 238, name: "Zed", slug: "zed" };

function championBody(champion: typeof ahri) {
  return {
    schemaVersion: 1,
    buildId: "build-1",
    championId: champion.id,
    championName: champion.name,
    slices: champion.slices,
  };
}

const MID_CONTEXT = {
  patch: "16.3",
  queueId: 420,
  queue: "ranked_solo",
  bracket: "all",
  role: "MIDDLE",
};

function lane(games: number, ahead: number, of: number) {
  return {
    games,
    ahead,
    aheadRate: rate(ahead / games),
    share: rate(games / of),
    denominator: "matchup_games",
  };
}

function matchupsBody(
  championId: number,
  championName: string,
  opponents: object[],
  buildId = "build-1",
) {
  return {
    schemaVersion: 1,
    buildId,
    championId,
    championName,
    context: {
      patch: "16.3",
      queueId: 420,
      queue: "ranked_solo",
      bracket: "all",
    },
    slices: [{ context: MID_CONTEXT, opponents }],
  };
}

const AHRI_VS_ZED = {
  championId: 238,
  championName: "Zed",
  games: 80,
  wins: 50,
  winRate: rate(0.625),
  spells: [
    {
      spellIds: [4, 14],
      games: 50,
      wins: 34,
      winRate: rate(0.68),
      share: rate(0.625),
      denominator: "matchup_games",
    },
  ],
  lane: lane(36, 24, 80),
};
const AHRI_VS_ANNIE = {
  championId: 1,
  championName: "Annie",
  games: 40,
  wins: 18,
  winRate: rate(0.45),
};
const ZED_VS_AHRI = {
  championId: 103,
  championName: "Ahri",
  games: 80,
  wins: 30,
  winRate: rate(0.375),
  lane: lane(36, 12, 80),
};

type Routes = Record<string, () => Response>;

function api(overrides: Routes = {}, requested: string[] = []): FetchLike {
  const routes: Routes = {
    "/api/meta/v1/manifest": () => json(MANIFEST),
    [`/api/meta/v1/champions/103?${QUERY}`]: () => json(championBody(ahri)),
    [`/api/meta/v1/champions/145?${QUERY}`]: () => json(championBody(kaisa)),
    [`/api/meta/v1/champions/238?${QUERY}`]: () => json(championBody(zed)),
    [`/api/meta/v1/matchups/103?${QUERY}`]: () =>
      json(matchupsBody(103, "Ahri", [AHRI_VS_ZED, AHRI_VS_ANNIE])),
    [`/api/meta/v1/matchups/145?${QUERY}`]: () =>
      apiError(404, "matchup_not_found"),
    [`/api/meta/v1/matchups/238?${QUERY}`]: () =>
      json(matchupsBody(238, "Zed", [ZED_VS_AHRI])),
    ...overrides,
  };
  return async (url) => {
    requested.push(url);
    const route = routes[url.slice(ORIGIN.length)];
    if (route === undefined) throw new Error(`unexpected request ${url}`);
    return route();
  };
}

const noSleep = (): Promise<void> => Promise.resolve();

async function splitSnapshot(overrides: Routes = {}, requested: string[] = []) {
  return await buildChampionMetaSnapshotV2({
    origin: ORIGIN,
    fetch: api(overrides, requested),
    sleep: noSleep,
  });
}

function championIn(
  split: Awaited<ReturnType<typeof splitSnapshot>>,
  slug: string,
) {
  const champion = split.champions.get(`champions/${slug}.json`);
  if (champion === undefined) throw new Error(`no champion ${slug}`);
  return champion;
}

function sortedByPath(files: ReadonlyMap<string, string>) {
  return new Map(
    [...files].toSorted(([left], [right]) => left.localeCompare(right)),
  );
}

let directory: string;

beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), "champion-meta-v2-"));
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

describe("snapshot v2 from the meta API", () => {
  test("splits one answer into an index and one file per champion", async () => {
    const requested: string[] = [];
    const split = await splitSnapshot({}, requested);

    expect([...split.champions.keys()]).toEqual([
      "champions/ahri.json",
      "champions/kaisa.json",
      "champions/zed.json",
    ]);
    expect([...serializeSnapshotV2(split).keys()]).toEqual([
      "index.json",
      ...split.champions.keys(),
    ]);
    expect(split.index.context).toEqual({
      patch: "16.3",
      queueId: 420,
      queue: "ranked_solo",
      bracket: "all",
    });
    expect(split.index.source).toMatchObject({
      buildId: "build-1",
      minMatchupGames: 30,
      lane: { firstDay: "2026-01-05", lastDay: "2026-01-07", days: 3 },
    });
    expect(
      split.index.champions.map((champion) => [
        champion.slug,
        champion.roles.map((role) => [role.role, role.opponents]),
      ]),
    ).toEqual([
      ["ahri", [["MIDDLE", 2]]],
      [
        "kaisa",
        [
          ["BOTTOM", 0],
          ["MIDDLE", 0],
        ],
      ],
      ["zed", [["MIDDLE", 1]]],
    ]);
    // One champion and one matchups request per champion with a slice.
    expect(requested).toHaveLength(7);
  });

  test("a matchup holds both sides, their slices and the lane figure with its count", async () => {
    const split = await splitSnapshot();
    const ahriFile = championIn(split, "ahri");
    const zedFile = championIn(split, "zed");
    const matchup = matchupOf(ahriFile, zedFile, "MIDDLE", "zed");
    expect(matchup).toMatchObject({
      buildId: "build-1",
      context: { patch: "16.3", role: "MIDDLE" },
      champion: {
        id: 103,
        slug: "ahri",
        slice: { games: ahri.slices[0]?.sample.games, tier: "A" },
        record: { games: 80, wins: 50, lane: { games: 36, ahead: 24 } },
      },
      opponent: {
        id: 238,
        slug: "zed",
        slice: { tier: "A" },
        // Zed's own side of the same matchup, from its champion file.
        record: { games: 80, wins: 30, lane: { games: 36, ahead: 12 } },
      },
    });
    expect(matchup.champion.record.spells?.[0]?.spellIds).toEqual([4, 14]);

    // Annie met the floor against Ahri but has no slice or listing of her own.
    const annie = matchupOf(ahriFile, undefined, "MIDDLE", "annie");
    expect(annie.opponent).toMatchObject({
      id: 1,
      slug: "annie",
      slice: null,
      record: null,
    });
    expect(annie.champion.record.lane).toBeUndefined();

    expect(() => matchupOf(ahriFile, zedFile, "TOP", "zed")).toThrow(
      "lists no TOP matchup against zed",
    );
  });

  test("a champion file lists every opponent per role with its record", async () => {
    const split = await splitSnapshot();
    const champion = split.champions.get("champions/ahri.json");
    expect(champion?.slices.map((slice) => slice.context.role)).toEqual([
      "MIDDLE",
    ]);
    expect(
      champion?.matchups[0]?.opponents.map((opponent) => [
        opponent.slug,
        opponent.games,
        opponent.lane?.games,
        opponent.spells?.[0]?.spellIds,
      ]),
    ).toEqual([
      ["zed", 80, 36, [4, 14]],
      ["annie", 40, undefined, undefined],
    ]);
    expect(split.champions.get("champions/kaisa.json")?.matchups).toEqual([]);
  });

  test("lists the same champions as the single-file export", async () => {
    const split = await splitSnapshot();
    const single = await buildChampionMetaSnapshot({
      origin: ORIGIN,
      fetch: api(),
      sleep: noSleep,
    });
    expect(split.index.champions.map((champion) => champion.slug)).toEqual(
      single.champions.map((champion) => champion.slug),
    );
  });

  test("the v1 refresh does not fetch matchups", async () => {
    const requested: string[] = [];
    await buildChampionMetaSnapshot({
      origin: ORIGIN,
      fetch: api({}, requested),
      sleep: noSleep,
    });
    expect(requested.some((url) => url.includes("/matchups/"))).toBe(false);
  });

  test("is the empty snapshot while the API has published nothing", async () => {
    const split = await splitSnapshot({
      "/api/meta/v1/manifest": () => apiError(503, "meta_unavailable"),
    });
    expect(split).toEqual(EMPTY_SNAPSHOT_V2);
    expect([...serializeSnapshotV2(split).keys()]).toEqual(["index.json"]);
  });

  test("rejects matchups served from a different build than the manifest", async () => {
    await expect(
      splitSnapshot({
        [`/api/meta/v1/matchups/103?${QUERY}`]: () =>
          json(matchupsBody(103, "Ahri", [AHRI_VS_ZED], "build-2")),
      }),
    ).rejects.toThrow(/build changed/u);
  });

  test("rejects matchups made at another patch than the snapshot's", async () => {
    const body = matchupsBody(103, "Ahri", [AHRI_VS_ZED]);
    await expect(
      splitSnapshot({
        [`/api/meta/v1/matchups/103?${QUERY}`]: () =>
          json({
            ...body,
            slices: [
              { ...body.slices[0], context: { ...MID_CONTEXT, patch: "16.2" } },
            ],
          }),
      }),
    ).rejects.toThrow(/not the snapshot's/u);
  });

  test("rejects one opponent listed twice in a role", async () => {
    await expect(
      splitSnapshot({
        [`/api/meta/v1/matchups/103?${QUERY}`]: () =>
          json(matchupsBody(103, "Ahri", [AHRI_VS_ZED, AHRI_VS_ZED])),
      }),
    ).rejects.toThrow(/share an opponent/u);
  });

  test("fails loudly on an unexpected matchups answer", async () => {
    await expect(
      splitSnapshot({
        [`/api/meta/v1/matchups/103?${QUERY}`]: () => apiError(500, "internal"),
      }),
    ).rejects.toThrow(/500/u);
  });
});

describe("snapshot v2 files", () => {
  test("round-trips through the serialized files and the directory", async () => {
    const split = await splitSnapshot();
    const files = serializeSnapshotV2(split);
    expect(parseSnapshotV2(files)).toEqual(split);

    const target = path.join(directory, "champion-meta");
    await writeSnapshotDirectory(target, files);
    const read = await readSnapshotDirectory(target);
    expect(sortedByPath(read)).toEqual(sortedByPath(files));
    expect(parseSnapshotV2(read)).toEqual(split);

    // A second refresh over the same answers rewrites identical bytes.
    const again = serializeSnapshotV2(await splitSnapshot());
    expect([...again]).toEqual([...files]);
  });

  test("replaces the directory wholesale, so a dropped champion does not linger", async () => {
    const target = path.join(directory, "champion-meta");
    const split = await splitSnapshot();
    await writeSnapshotDirectory(target, serializeSnapshotV2(split));
    const without = await splitSnapshot({
      [`/api/meta/v1/champions/145?${QUERY}`]: () =>
        apiError(404, "slice_not_found"),
    });
    await writeSnapshotDirectory(target, serializeSnapshotV2(without));
    const read = await readSnapshotDirectory(target);
    expect(read.has("champions/kaisa.json")).toBe(false);
    expect(parseSnapshotV2(read)).toEqual(without);
  });

  test("only replaces a directory named champion-meta", async () => {
    await expect(
      writeSnapshotDirectory(path.join(directory, "other"), new Map()),
    ).rejects.toThrow(/Refusing/u);
    await expect(
      writeSnapshotDirectory("champion-meta", new Map()),
    ).rejects.toThrow(/Refusing/u);
  });

  test("a file the index does not reach, or one that is missing, is an error", async () => {
    const files = serializeSnapshotV2(await splitSnapshot());
    const stray = new Map(files);
    stray.set("champions/ghost.json", "{}\n");
    expect(() => parseSnapshotV2(stray)).toThrow(/does not reach/u);

    const missing = new Map(files);
    missing.delete("champions/zed.json");
    expect(() => parseSnapshotV2(missing)).toThrow(/missing/u);
  });

  test("a champion file from another build is an error", async () => {
    const files = new Map(serializeSnapshotV2(await splitSnapshot()));
    const original = files.get("champions/zed.json") ?? "";
    files.set("champions/zed.json", original.replace('"build-1"', '"build-0"'));
    expect(() => parseSnapshotV2(files)).toThrow(/is from build build-0/u);
  });
});

describe("snapshot v2 size budget", () => {
  test("the fixture snapshot is within every budget", async () => {
    const files = serializeSnapshotV2(await splitSnapshot());
    expect(snapshotBudgetViolations(files)).toEqual([]);
    expect(() => assertSnapshotWithinBudget(files)).not.toThrow();
  });

  test("names a file over its budget and a class over its total", () => {
    const big = "x".repeat(SNAPSHOT_V2_BUDGET.champion.maxBytes + 1);
    const violations = snapshotBudgetViolations(
      new Map([["champions/a.json", big]]),
    );
    expect(violations).toEqual([
      `champions/a.json: ${big.length.toString()} bytes exceeds ${SNAPSHOT_V2_BUDGET.champion.maxBytes.toString()}`,
    ]);
    expect(() =>
      assertSnapshotWithinBudget(new Map([["champions/a.json", big]])),
    ).toThrow(/over its size budget/u);
  });

  test("the committed snapshot directory parses, whatever the crawl has published", async () => {
    const committed = await readSnapshotDirectory(
      path.join(SCOUT_ROOT, "packages/frontend", SNAPSHOT_V2_DIRECTORY),
    );
    expect(() => parseSnapshotV2(committed)).not.toThrow();
    expect(snapshotBudgetViolations(committed)).toEqual([]);
  });
});

/** `count` distinct champion files, each holding `content`. */
function syntheticFiles(count: number, content = "{}\n", offset = 0) {
  return new Map(
    Array.from({ length: count }, (_, index) => [
      `champions/champion-${(index + offset).toString()}.json`,
      content,
    ]),
  );
}

/** Ten champions on `patch`, `secondRoles` of them with two roles. */
function withIndex(patch: string, secondRoles: number) {
  const files = syntheticFiles(10);
  const champions = Array.from({ length: 10 }, (_, index) => ({
    roles: index < secondRoles ? [{}, {}] : [{}],
  }));
  files.set("index.json", JSON.stringify({ context: { patch }, champions }));
  return files;
}

describe("snapshot v2 refresh guard", () => {
  // A small limit exercises the same guard as the production 2,500 in milliseconds.
  const LIMIT = 10;

  test("the production limit is 2,500, below the 3,000 files a GitHub pull request lists", () => {
    expect(SNAPSHOT_V2_MAX_CHANGED_FILES).toBe(2500);
  });

  test("counts added, rewritten and removed files, and not unchanged ones", () => {
    const existing = new Map([
      ["a.json", "1"],
      ["b.json", "2"],
      ["c.json", "3"],
    ]);
    const next = new Map([
      ["a.json", "1"],
      ["b.json", "changed"],
      ["d.json", "4"],
    ]);
    const changes = snapshotChangeSet(existing, next);
    expect(changes).toEqual({
      added: ["d.json"],
      modified: ["b.json"],
      removed: ["c.json"],
    });
    expect(changedFileCount(changes)).toBe(3);
  });

  test("refreshes a change set just under the limit and at it", async () => {
    const target = path.join(directory, "champion-meta");
    const under = await refreshSnapshotDirectory(
      target,
      syntheticFiles(LIMIT - 1),
      LIMIT,
    );
    expect(changedFileCount(under)).toBe(LIMIT - 1);
    // One more file added to the same directory reaches the limit exactly.
    const at = await refreshSnapshotDirectory(
      target,
      syntheticFiles(LIMIT),
      LIMIT,
    );
    expect(changedFileCount(at)).toBe(1);
    const full = await refreshSnapshotDirectory(
      target,
      syntheticFiles(LIMIT, '{"week":2}\n'),
      LIMIT,
    );
    expect(changedFileCount(full)).toBe(LIMIT);
    const written = await readSnapshotDirectory(target);
    expect(written.size).toBe(LIMIT);
  });

  test("refuses a change set over the limit, names AI-1031 and plan (b), and writes nothing", async () => {
    const target = path.join(directory, "champion-meta");
    const week1 = syntheticFiles(LIMIT);
    await refreshSnapshotDirectory(target, week1);

    // Every file rewritten and one more added: LIMIT + 1 changes.
    const week2 = syntheticFiles(LIMIT + 1, '{"week":2}\n');
    const refused = refreshSnapshotDirectory(target, week2, LIMIT);
    await expect(refused).rejects.toThrow(
      new RegExp(`${(LIMIT + 1).toString()} files`, "u"),
    );
    await expect(refused).rejects.toThrow(/AI-1031 plan \(b\)/u);
    await expect(refused).rejects.toThrow(/champion-meta-snapshot-guard/u);
    await expect(refused).rejects.toThrow(/Nothing was written/u);

    // The directory is exactly what week 1 left: nothing truncated, nothing partly written.
    expect(await readSnapshotDirectory(target)).toEqual(week1);
  });

  test("removed files count too: replacing a big snapshot with a small different one can trip it", async () => {
    const target = path.join(directory, "champion-meta");
    await refreshSnapshotDirectory(target, syntheticFiles(8), LIMIT);
    await expect(
      refreshSnapshotDirectory(target, syntheticFiles(3, "{}\n", 100), LIMIT),
    ).rejects.toThrow(/11 files \(3 added, 0 rewritten, 8 removed\)/u);
  });

  test.each([
    ["an empty snapshot", 0],
    ["far fewer champions", 7],
  ])("refuses %s and writes nothing", async (_case, count) => {
    const target = path.join(directory, "champion-meta");
    const committed = syntheticFiles(10);
    await refreshSnapshotDirectory(target, committed);
    const refused = refreshSnapshotDirectory(target, syntheticFiles(count));
    await expect(refused).rejects.toThrow(
      `has ${count.toString()} champions, and the committed snapshot has 10`,
    );
    await expect(refused).rejects.toThrow(/champion-meta-snapshot-guard/u);
    expect(await readSnapshotDirectory(target)).toEqual(committed);
  });

  test("refuses far fewer roles within a patch and writes nothing", async () => {
    const target = path.join(directory, "champion-meta");
    const committed = withIndex("16.24", 10);
    await refreshSnapshotDirectory(target, committed);
    await expect(
      refreshSnapshotDirectory(target, withIndex("16.24", 5)),
    ).rejects.toThrow("has 15 roles, and the committed snapshot has 20");
    expect(await readSnapshotDirectory(target)).toEqual(committed);
    // Exactly 80% is kept.
    await refreshSnapshotDirectory(target, withIndex("16.24", 6));
  });

  test("accepts far fewer roles on a new patch", async () => {
    const target = path.join(directory, "champion-meta");
    await refreshSnapshotDirectory(target, withIndex("16.24", 10));
    const next = withIndex("17.1", 0);
    await refreshSnapshotDirectory(target, next);
    expect(await readSnapshotDirectory(target)).toEqual(next);
  });

  test("accepts losing a few champions, and refuses an empty first snapshot", async () => {
    const target = path.join(directory, "champion-meta");
    await expect(
      refreshSnapshotDirectory(target, syntheticFiles(0)),
    ).rejects.toThrow("has 0 champions");
    await refreshSnapshotDirectory(target, syntheticFiles(10));
    await refreshSnapshotDirectory(target, syntheticFiles(8));
    const written = await readSnapshotDirectory(target);
    expect(written.size).toBe(8);
  });

  test("a refresh over the size budget names AI-1031 and plan (b) too", () => {
    const big = "x".repeat(SNAPSHOT_V2_BUDGET.champion.maxBytes + 1);
    expect(() =>
      assertSnapshotWithinBudget(new Map([["champions/a.json", big]])),
    ).toThrow(/AI-1031 plan \(b\)/u);
  });
});
