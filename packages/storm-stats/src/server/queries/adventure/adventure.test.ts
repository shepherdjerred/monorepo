import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { OWNER_PLAYER_UUID } from "@shepherdjerred/storm-stats/server/hygiene.ts";
import { openTestReads } from "@shepherdjerred/storm-stats/server/queries/leaderboards/test-reads.ts";
import {
  ADVENTURE_API,
  FirstsResponseSchema,
  MobsResponseSchema,
  QuestsResponseSchema,
  RecordsResponseSchema,
  ShardsResponseSchema,
  SpellsResponseSchema,
  UnlocksResponseSchema,
} from "@shepherdjerred/storm-stats/shared/next/adventure.ts";

import { querySpells } from "./casting.ts";
import { queryMobs } from "./mobs.ts";
import { queryUnlocks } from "./unlocks.ts";

const ada = "a0000000-0000-4000-8000-000000000001";
const bex = "a0000000-0000-4000-8000-000000000002";
/** Last played before records began. */
const gus = "a0000000-0000-4000-8000-000000000003";

const PEOPLE = [
  { uuid: ada, name: "Ada", started: "2026-12-01T20:00:00.000Z" },
  { uuid: bex, name: "Bex", started: "2026-12-02T20:00:00.000Z" },
  { uuid: gus, name: "Gus", started: "2026-03-02T20:00:00.000Z" },
  {
    uuid: OWNER_PLAYER_UUID,
    name: "Owner",
    started: "2026-12-03T20:00:00.000Z",
  },
];
const nameOf = new Map(PEOPLE.map(({ uuid, name }) => [uuid, name]));

const { store, app, insert } = openTestReads();

let events = 0;
const nextId = () => `event-${String((events += 1))}`;
const at = (day: number) => `2026-12-0${String(day)}T20:00:00.000Z`;

function fight(
  kind: "pvp" | "pve_kill" | "pve_death" | "env_death",
  {
    killer = null,
    victim = null,
    mob = null,
    weapon = "IRON_SWORD",
    day = 4,
  }: {
    readonly killer?: string | null;
    readonly victim?: string | null;
    readonly mob?: string | null;
    readonly weapon?: string;
    readonly day?: number;
  },
) {
  insert("combat_events", {
    event_id: nextId(),
    occurred_at: at(day),
    combat_kind: kind,
    killer_uuid: killer,
    killer_name: killer === null ? null : (nameOf.get(killer) ?? null),
    victim_uuid: victim,
    victim_name: victim === null ? null : (nameOf.get(victim) ?? null),
    mob_type: mob,
    weapon,
    world: "world_nether",
  });
}

function forge(uuid: string, tier: number, day: number, outcome = "upgraded") {
  insert("shard_events", {
    event_id: nextId(),
    occurred_at: at(day),
    player_uuid: uuid,
    player_name: nameOf.get(uuid) ?? "",
    item_material: "NETHERITE_SWORD",
    from_tier: tier - 1,
    to_tier: tier,
    outcome,
    shards_spent: 1,
    world: "world",
  });
}

function unlock(uuid: string, key: string, day: number) {
  insert("advancement_events", {
    event_id: nextId(),
    occurred_at: at(day),
    player_uuid: uuid,
    player_name: nameOf.get(uuid) ?? "",
    advancement_key: key,
    namespace: key.split(":")[0] ?? "",
    tab: key.startsWith("minecraft:") ? "vanilla" : "a_survival",
    title: key,
  });
}

function seedPerson({ uuid, name, started }: (typeof PEOPLE)[number]) {
  insert("players", {
    uuid,
    name,
    name_lower: name.toLowerCase(),
    first_seen_at: started,
    last_seen_at: "2026-12-09T00:00:00.000Z",
  });
  insert("sessions", {
    session_id: uuid,
    player_uuid: uuid,
    player_name: name,
    started_at: started,
    ended_at: started,
    ongoing: 0,
  });
  // Bex is connected longest and plays least.
  insert("session_intervals", {
    event_id: uuid,
    session_id: uuid,
    player_uuid: uuid,
    started_at: started,
    ended_at: started,
    pacific_day: started.slice(0, 10),
    pacific_dow: 1,
    pacific_hour: 12,
    world: "world",
    mode: "survival",
    connected_ms: uuid === bex ? 36_000_000 : 18_000_000,
    active_ms: uuid === bex ? 3_600_000 : 7_200_000,
  });
  seedRecords(uuid, name, started);
}

/** Gus and the excluded account have the biggest numbers. */
const MOST = {
  points: 900,
  quests: 90,
  casts: { mark: 50 },
  unlocks: 90,
  fish: 999,
  bosses: {},
};
const RECORDS = new Map([
  [
    ada,
    {
      points: 20,
      quests: 3,
      casts: { recall: 4 },
      unlocks: 7,
      fish: 5,
      bosses: {},
    },
  ],
  [
    bex,
    {
      points: 10,
      quests: 3,
      casts: { recall: 6 },
      unlocks: 2,
      fish: 8,
      bosses: { wither: 2 },
    },
  ],
]);

function seedRecords(uuid: string, name: string, started: string) {
  const own = RECORDS.get(uuid) ?? MOST;
  insert("player_gameplay", {
    player_uuid: uuid,
    player_name: name,
    captured_at: started,
    quests_completed: own.quests,
    tracks_json: JSON.stringify({ mechanic: uuid === ada ? 3 : 1 }),
  });
  insert("player_progression", {
    player_uuid: uuid,
    captured_at: started,
    quest_points: own.points,
    spell_casts_total: Object.values(own.casts)[0] ?? 0,
    spell_cast_breakdown_json: JSON.stringify(own.casts),
    advancements_storm_count: own.unlocks,
    advancements_by_tab_json: JSON.stringify({ a_survival: 2 }),
  });
  insert("player_vanilla_stats", {
    player_uuid: uuid,
    captured_at: started,
    fish_caught: own.fish,
    bosses_slain_json: JSON.stringify(own.bosses),
  });
}

function seedHistory() {
  // Gus forged tier I first, but may not be named, so nobody is credited.
  forge(gus, 1, 1);
  forge(ada, 1, 2);
  forge(bex, 2, 3);
  forge(ada, 3, 4, "failed");
  unlock(ada, "thestorm:a_survival/home", 2);
  unlock(ada, "thestorm:a_survival/creative_plot", 2);
  // Joining grants the advancement that opens each tab.
  unlock(bex, "thestorm:d_spells", 6);
  unlock(bex, "thestorm:e_arena", 6);
  unlock(ada, "thestorm:a_survival/worlds/frontier", 3);
  unlock(ada, "thestorm:a_survival/journal/notes_sewers", 3);
  unlock(ada, "thestorm:a_survival/journal/notes_10", 3);
  unlock(bex, "minecraft:story/enter_the_nether", 4);
  unlock(bex, "thestorm:c_skills/swords/1000", 5);
  fight("pve_kill", { killer: ada, mob: "ZOMBIE" });
  fight("pve_kill", { killer: ada, mob: "ZOMBIFIED_PIGLIN" });
  fight("pve_kill", { killer: OWNER_PLAYER_UUID, mob: "ZOMBIE" });
  fight("pve_death", { victim: bex, mob: "SKELETON" });
  fight("env_death", { victim: bex, weapon: "LAVA" });
  fight("env_death", { victim: ada, weapon: "FALL" });
  fight("pvp", { killer: ada, victim: bex, day: 5 });
}

function seedArenaRuns() {
  // A survival run with the Colosseum's id is not a clear.
  for (const [id, mode] of [
    ["rounds", "survival"],
    ["clear", "classic"],
  ] as const) {
    const day = at(mode === "survival" ? 3 : 6);
    insert("arena_runs", {
      run_id: id,
      event_id: id,
      occurred_at: day,
      arena_id: "colosseum",
      mode,
      started_at: day,
      ended_at: day,
      waves_cleared: 20,
      victory: 1,
      ominous_tier: 0,
    });
    for (const uuid of mode === "survival" ? [ada] : [ada, bex]) {
      insert("arena_run_players", {
        run_id: id,
        player_uuid: uuid,
        player_name: nameOf.get(uuid) ?? "",
        kills: uuid === bex ? 30 : 10,
        deaths: 0,
        crystals_earned: 0,
        vaults_claimed: 0,
        survival_xp: 0,
      });
    }
  }
}

beforeAll(() => {
  for (const person of PEOPLE) seedPerson(person);
  seedHistory();
  seedArenaRuns();
});

afterAll(() => {
  store.close();
});

async function read(path: string): Promise<unknown> {
  const response = await app.request(path);
  expect(response.status).toBe(200);
  return response.json();
}

describe("the Adventure page's reads", () => {
  test("a first is credited to whoever did it, or left out", async () => {
    const { firsts } = FirstsResponseSchema.parse(
      await read(ADVENTURE_API.firsts),
    );
    const shards = firsts.flatMap((first) =>
      first.kind === "shard"
        ? [[first.tier, first.claim?.player.name ?? null]]
        : [],
    );
    expect(shards).toEqual([
      [2, "Bex"],
      [3, null],
      [4, null],
      [5, null],
    ]);
    const colosseum = firsts.find((first) => first.kind === "colosseum");
    expect(colosseum?.claim).toMatchObject({
      player: { name: "Bex" },
      day: "2026-12-06",
      others: 1,
    });
    expect(firsts.find(({ kind }) => kind === "skill")?.claim).toMatchObject({
      skill: "swords",
    });
    expect(firsts.find(({ kind }) => kind === "track")).toMatchObject({
      claim: null,
      best: 3,
    });
  });

  test("records rank only people who may be listed", async () => {
    const { records } = RecordsResponseSchema.parse(
      await read(ADVENTURE_API.records),
    );
    const holders = Object.fromEntries(
      records.map(({ id, player, value }) => [id, [player.name, value]]),
    );
    expect(holders["playtime"]).toEqual(["Ada", 2]);
    expect(holders["fish"]).toEqual(["Bex", 8]);
    expect(holders["advancements"]).toEqual(["Ada", 7]);
    expect(holders["elytra"]).toBeUndefined();
  });

  test("unlocks never say where someone has been", async () => {
    const unlocks = UnlocksResponseSchema.parse(
      await read(ADVENTURE_API.unlocks),
    );
    expect(unlocks.latest.map(({ title }) => title)).toEqual([
      "thestorm:c_skills/swords/1000",
      "thestorm:a_survival/journal/notes_10",
      "thestorm:a_survival/home",
    ]);
    // Ada's two from one day are one line.
    expect(unlocks.latest.map(({ more }) => more)).toEqual([0, 0, 1]);
    // Totals count everyone but excluded accounts; the leader is a listed one.
    expect(unlocks.total).toBe(99);
    expect(unlocks.players).toBe(3);
    expect(unlocks.top).toMatchObject({ player: { name: "Ada" }, count: 7 });
  });

  test("shards count forges and failures apart", async () => {
    const shards = ShardsResponseSchema.parse(await read(ADVENTURE_API.shards));
    expect(shards).toMatchObject({ upgrades: 3, unsuccessful: 1, best: 2 });
    expect(shards.tiers.map(({ count }) => count)).toEqual([2, 1, 0, 0, 0]);
    expect(shards.lately.map(({ player }) => player.name)).toEqual([
      "Bex",
      "Ada",
      "Gus",
    ]);
  });

  test("spells and quests total and rank", async () => {
    const spells = SpellsResponseSchema.parse(await read(ADVENTURE_API.spells));
    expect(spells.casts).toBe(60);
    expect(spells.spells).toEqual([
      { spell: "mark", casts: 50 },
      { spell: "recall", casts: 10 },
    ]);
    expect(spells.busiest.map(({ player }) => player.name)).toEqual([
      "Bex",
      "Ada",
    ]);
    const { rows } = QuestsResponseSchema.parse(
      await read(ADVENTURE_API.quests),
    );
    expect(rows.map(({ player, points }) => [player.name, points])).toEqual([
      ["Ada", 20],
      ["Bex", 10],
    ]);
  });

  test("fights give totals and duels, never a place", async () => {
    const body = await read(ADVENTURE_API.mobs);
    const mobs = MobsResponseSchema.parse(body);
    expect(mobs).toMatchObject({ slain: 2, deaths: 4, piglins: 1 });
    expect(mobs.most).toEqual([{ mob: "zombie", count: 1 }]);
    expect(mobs.deadliest).toEqual([{ mob: "skeleton", count: 1 }]);
    expect(
      Object.fromEntries(mobs.causes.map((row) => [row.cause, row.count])),
    ).toEqual({ mobs: 1, players: 1, falling: 1, fire: 1 });
    expect(mobs.weapons).toEqual([{ weapon: "iron_sword", count: 1 }]);
    expect(mobs.fights).toMatchObject([
      { killer: { name: "Ada" }, victim: { name: "Bex" } },
    ]);
    expect(mobs.bosses).toMatchObject([{ player: { name: "Bex" }, wither: 2 }]);
    expect(JSON.stringify(body)).not.toContain("world");
  });

  // Last, because it ties Ada and Bex in the shared rows.
  test("ties go the way the Leaderboards break them", async () => {
    store.read((db) => {
      // Bex comes second by name and first by every board's tie-break.
      const progress = db.query(
        `UPDATE player_progression SET advancements_storm_count = ?2,
           advancements_vanilla_count = ?3, spell_casts_total = 6,
           spells_unlocked = ?4 WHERE player_uuid = ?1`,
      );
      progress.run(ada, 2, 5, 1);
      progress.run(bex, 7, 0, 2);
      const slain = db.query(
        `UPDATE player_vanilla_stats SET bosses_slain_json = ?2
         WHERE player_uuid = ?1`,
      );
      slain.run(ada, JSON.stringify({ wither: 2 }));
      slain.run(bex, JSON.stringify({ ENDER_DRAGON: 2 }));
    });
    // Read directly: the routes keep their last answer for a while.
    const unlocks = store.read(queryUnlocks);
    expect(unlocks.top?.player.name).toBe("Bex");
    const spells = store.read(querySpells);
    expect(spells.busiest.map(({ player }) => player.name)).toEqual([
      "Bex",
      "Ada",
    ]);
    const mobs = store.read(queryMobs);
    expect(mobs.bosses).toMatchObject([
      { player: { name: "Bex" }, dragon: 2 },
      { player: { name: "Ada" }, wither: 2 },
    ]);
  });
});
