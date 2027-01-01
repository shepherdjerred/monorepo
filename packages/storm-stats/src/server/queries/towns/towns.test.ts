import type { Database } from "bun:sqlite";
import { expect, test } from "vitest";
import {
  TOWNS_API_PATH,
  TownResponseSchema,
  TownsResponseSchema,
  townApiAddress,
} from "@shepherdjerred/storm-stats/shared/next/towns.ts";
import {
  openSeededTestApps,
  requestJson,
} from "@shepherdjerred/storm-stats/server/test-harness.ts";

const NOW = new Date("2026-12-31T12:00:00Z");
const RECENT = "2026-12-20T20:00:00.000Z";
const LONG_AGO = "2026-03-01T20:00:00.000Z";

const uuid = (n: number) =>
  `70170000-0000-4000-8000-${String(n).padStart(12, "0")}`;

function addTown(
  db: Database,
  town: {
    readonly name: string;
    readonly kind?: string;
    readonly members?: number;
    readonly claims?: number;
    readonly owner?: string | null;
    readonly createdAt?: string;
    /** Its land's middle, in the Frontier. */
    readonly at?: readonly [number, number];
  },
): void {
  const { claims = town.at === undefined ? 0 : 10 } = town;
  db.run(
    `INSERT INTO towns_directory (name, members, claims, kind, governor_level,
       treasury, created_at, owner_name, home_world, home_x, home_z,
       active_leases, stargates)
     VALUES (?, ?, ?, ?, 2, 75, ?, ?, ?, ?, ?, 1, 3)`,
    [
      town.name,
      town.members ?? 1,
      claims,
      town.kind ?? "town",
      town.createdAt ?? "2026-12-07T07:30:00.000Z",
      town.owner ?? null,
      town.at === undefined ? null : "frontier",
      town.at?.[0] ?? null,
      town.at?.[1] ?? null,
    ],
  );
}

function addResident(
  db: Database,
  player: {
    readonly id: number;
    readonly name: string;
    readonly town: string;
    readonly playedAt: string;
    readonly power?: number;
    readonly crystals?: number;
    readonly skills?: Readonly<Record<string, number>>;
  },
): void {
  const id = uuid(player.id);
  db.run(
    `INSERT INTO players (uuid, name, name_lower, first_seen_at, last_seen_at)
     VALUES (?, ?, ?, ?, ?)`,
    [id, player.name, player.name.toLowerCase(), LONG_AGO, RECENT],
  );
  db.run(
    `INSERT INTO sessions (session_id, player_uuid, player_name, started_at,
       ended_at) VALUES (?, ?, ?, ?, ?)`,
    [`session-${id}`, id, player.name, player.playedAt, player.playedAt],
  );
  db.run(
    `INSERT INTO player_gameplay (player_uuid, player_name, captured_at,
       crystals, power_level, skills_json, town_name, town_kind)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'town')`,
    [
      id,
      player.name,
      RECENT,
      player.crystals ?? 0,
      player.power ?? 0,
      JSON.stringify(player.skills ?? {}),
      player.town,
    ],
  );
}

function fill(db: Database): void {
  db.run("DELETE FROM towns_directory");
  db.run("DELETE FROM player_gameplay");
  db.run("DELETE FROM creative_plots");
  // The import dated this one after records began, with land.
  addTown(db, {
    name: "Old Keep",
    kind: "heritage",
    createdAt: RECENT,
    at: [0, 0],
  });
  addTown(db, { name: "Empty Shell", createdAt: RECENT });
  addTown(db, { name: "Landless", owner: "Cyd" });
  addTown(db, {
    name: "Sample <Town> & 50%/?#",
    members: 4,
    claims: 40,
    owner: "Bea",
    at: [1000, 1000],
  });
  addTown(db, { name: "Nearby", owner: "Away", at: [1000, 2234] });
  addTown(db, { name: "Farther", at: [4000, 5000] });
  const town = "Sample <Town> & 50%/?#";
  addResident(db, {
    id: 1,
    name: "Bea",
    town,
    playedAt: RECENT,
    power: 30,
    crystals: 7,
    skills: { mining: 20, swords: 0 },
  });
  addResident(db, {
    id: 2,
    name: "Alice",
    town,
    playedAt: RECENT,
    power: 90,
    crystals: 5,
    skills: { mining: 5, fishing: 40 },
  });
  addResident(db, {
    id: 3,
    name: "Away",
    town: "Nearby",
    playedAt: LONG_AGO,
    power: 500,
    crystals: 900,
    skills: { mining: 99 },
  });
  addResident(db, { id: 4, name: "Cyd", town: "Landless", playedAt: RECENT });
  for (const [x, owner, id, name] of [
    [1, "Away", 3, "Old plot"],
    [2, "Bea", 1, "Garden"],
    [3, "Bea", 1, null],
  ] as const)
    db.run(
      `INSERT INTO creative_plots (plot_x, plot_z, owner_uuid, owner_name, name,
         world_x, world_z) VALUES (?, 0, ?, ?, ?, 0, 0)`,
      [x, uuid(id), owner, name],
    );
}

async function answer(path: string): Promise<unknown> {
  const { store, publicApp, setRedesignEnabled } = openSeededTestApps(NOW);
  setRedesignEnabled(true);
  store.read(fill);
  const body = await requestJson(publicApp, path);
  store.close();
  return body;
}

const town = async (name: string) =>
  TownResponseSchema.parse(await answer(townApiAddress(name))).town;

test("older maps' towns are left out, whatever their date says", async () => {
  const { towns } = TownsResponseSchema.parse(await answer(TOWNS_API_PATH));
  expect(towns.map(({ name }) => name)).toEqual([
    "Sample <Town> & 50%/?#",
    "Farther",
    "Nearby",
    "Landless",
  ]);
  expect(await town("Old Keep")).toBeNull();
  expect(await town("Empty Shell")).toBeNull();
});

test("sums take only members who have played; the count takes everyone", async () => {
  const { towns } = TownsResponseSchema.parse(await answer(TOWNS_API_PATH));
  expect(towns[0]).toMatchObject({
    members: 4,
    listedMembers: 2,
    skillPower: 120,
    crystals: 12,
    founded: "2026-12-06",
    owner: { name: "Bea" },
  });
  expect(towns.find(({ name }) => name === "Nearby")).toMatchObject({
    members: 1,
    listedMembers: 0,
    skillPower: 0,
    crystals: 0,
    owner: null,
  });
});

test("plots are listed by their current owner, if that owner still plays", async () => {
  const { plotOwners } = TownsResponseSchema.parse(
    await answer(TOWNS_API_PATH),
  );
  // Strict parsing fails if a plot name is sent.
  expect(plotOwners).toEqual([
    {
      owner: { uuid: uuid(1), name: "Bea", skinHash: null },
      plots: 2,
    },
  ]);
});

test("a town's page has its members, skills and rounded neighbours", async () => {
  const found = await town("sample <town> & 50%/?#");
  expect(found?.name).toBe("Sample <Town> & 50%/?#");
  expect(found?.roster.map(({ name }) => name)).toEqual(["Alice", "Bea"]);
  expect(found?.skills).toEqual([
    { skill: "fishing", levels: 40 },
    { skill: "mining", levels: 25 },
  ]);
  expect(found?.neighbours).toEqual([
    { name: "Nearby", kind: "town", blocks: 1200 },
    { name: "Farther", kind: "town", blocks: 5000 },
  ]);
  expect(found).toMatchObject({ treasury: 75, stargates: 3, leases: 1 });
});

/** Every key in an answer, except those under `landMiddle`. */
function keys(value: unknown): string[] {
  if (value === null || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, inner]) =>
    key === "landMiddle" || key === "land" ? [] : [key, ...keys(inner)],
  );
}

// Allowed: the middle of claimed land, which the LiveMap shows. Not allowed: a
// position for a town without land, for a neighbour or for a player.
test("the only positions are a town's claimed land and its middle", async () => {
  const { towns } = TownsResponseSchema.parse(await answer(TOWNS_API_PATH));
  expect(
    Object.fromEntries(towns.map(({ name, landMiddle }) => [name, landMiddle])),
  ).toEqual({
    "Sample <Town> & 50%/?#": { x: 1000, z: 1000 },
    Farther: { x: 4000, z: 5000 },
    Nearby: { x: 1000, z: 2234 },
    Landless: null,
  });
  for (const path of [TOWNS_API_PATH, townApiAddress("Sample <Town> & 50%/?#")])
    expect(
      keys(await answer(path)).filter((key) => /^[xyz]$|home/iu.test(key)),
    ).toEqual([]);
});

test("a town carries its claimed chunks, a camp none", async () => {
  const { store, publicApp, setRedesignEnabled } = openSeededTestApps(NOW);
  setRedesignEnabled(true);
  store.read((db) => {
    fill(db);
    db.run("DELETE FROM town_details");
    db.run("DELETE FROM town_land");
    addTown(db, { name: "Bedroll", kind: "camp", at: [0, 0] });
    for (const [id, name, kind] of [
      ["1", "Farther", "town"],
      ["2", "Bedroll", "camp"],
    ] as const) {
      db.run(
        "INSERT INTO town_details (town_id, name, kind) VALUES (?, ?, ?)",
        [id, name, kind],
      );
      db.run(
        "INSERT INTO town_land (town_id, world, chunks_json) VALUES (?, 'frontier', ?)",
        [id, '[{"x":1,"z":-2}]'],
      );
    }
  });
  const { towns } = TownsResponseSchema.parse(
    await requestJson(publicApp, TOWNS_API_PATH),
  );
  store.close();
  const land = new Map(towns.map((entry) => [entry.name, entry.land]));
  expect(land.get("Farther")).toEqual([
    { world: "frontier", chunks: [{ x: 1, z: -2 }] },
  ]);
  expect(land.get("Bedroll")).toEqual([]);
});
