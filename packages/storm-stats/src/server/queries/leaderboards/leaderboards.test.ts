import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { OWNER_PLAYER_UUID } from "@shepherdjerred/storm-stats/server/hygiene.ts";
import { openTestReads } from "./test-reads.ts";
import {
  BOARD_IDS,
  LeaderboardSchema,
} from "@shepherdjerred/storm-stats/shared/next/leaderboards.ts";

const ada = "a0000000-0000-4000-8000-000000000001";
const bex = "a0000000-0000-4000-8000-000000000002";
const cyd = "a0000000-0000-4000-8000-000000000003";
/** Last played before records began. */
const gone = "a0000000-0000-4000-8000-000000000004";

const PEOPLE = [
  { uuid: ada, name: "Ada", started: "2026-12-01T20:00:00.000Z" },
  { uuid: bex, name: "Bex", started: "2026-12-02T20:00:00.000Z" },
  { uuid: cyd, name: "Cyd", started: "2026-12-03T20:00:00.000Z" },
  { uuid: gone, name: "Gus", started: "2026-03-02T20:00:00.000Z" },
  {
    uuid: OWNER_PLAYER_UUID,
    name: "Owner",
    started: "2026-12-03T20:00:00.000Z",
  },
];

const { store, app, insert } = openTestReads();

function run(
  id: string,
  {
    mode,
    arena,
    wave,
    players,
  }: {
    readonly mode: "classic" | "survival";
    readonly arena: string;
    readonly wave: number;
    readonly players: readonly string[];
  },
) {
  const at = "2026-12-04T20:00:00.000Z";
  insert("arena_runs", {
    run_id: id,
    event_id: id,
    occurred_at: at,
    arena_id: arena,
    mode,
    started_at: at,
    ended_at: at,
    waves_cleared: wave,
    victory: 0,
    ominous_tier: 0,
  });
  for (const uuid of players) {
    insert("arena_run_players", {
      run_id: id,
      player_uuid: uuid,
      player_name: "Sample",
      kills: 1,
      deaths: 1,
      crystals_earned: 1,
      vaults_claimed: 0,
      survival_xp: 0,
    });
  }
}

/** Only a player's own total counts vaults; the runs here say none. */
function vaults(uuid: string, claimed: number) {
  insert("player_arena_detail", {
    player_uuid: uuid,
    captured_at: "2026-12-08T20:00:00.000Z",
    vaults_claimed: claimed,
  });
}

beforeAll(() => {
  for (const [index, person] of PEOPLE.entries()) {
    insert("players", {
      uuid: person.uuid,
      name: person.name,
      name_lower: person.name.toLowerCase(),
      first_seen_at: person.started,
      // The server's snapshots move this for players who are away.
      last_seen_at: "2026-12-09T00:00:00.000Z",
    });
    insert("sessions", {
      session_id: person.uuid,
      player_uuid: person.uuid,
      player_name: person.name,
      started_at: person.started,
      ended_at: person.started,
      ongoing: 0,
    });
    // Bex is connected longest and plays least.
    insert("session_intervals", {
      event_id: person.uuid,
      session_id: person.uuid,
      player_uuid: person.uuid,
      started_at: person.started,
      ended_at: person.started,
      pacific_day: person.started.slice(0, 10),
      pacific_dow: 1,
      pacific_hour: 12,
      world: "world",
      mode: "survival",
      connected_ms: person.uuid === bex ? 36_000_000 : 18_000_000,
      active_ms: person.uuid === bex ? 3_600_000 : 7_200_000,
    });
    insert("player_gameplay", {
      player_uuid: person.uuid,
      player_name: person.name,
      captured_at: person.started,
      crystals: index === 3 ? 9999 : 100,
      town_name: "Sampleton",
      // Bex is a level ahead of the others on less experience than Cyd.
      skills_json: JSON.stringify({ swords: person.uuid === bex ? 11 : 10 }),
    });
    insert("player_progression", {
      player_uuid: person.uuid,
      captured_at: person.started,
      skill_xp_json: JSON.stringify({ swords: person.uuid === cyd ? 900 : 50 }),
      // A career best from an unknown date.
      highest_mob_level_slain: 99,
    });
    insert("player_vanilla_stats", {
      player_uuid: person.uuid,
      captured_at: person.started,
      blocks_mined: person.uuid === gone ? 9999 : 500,
    });
  }
  vaults(ada, 4);
  run("colosseum", {
    mode: "classic",
    arena: "colosseum",
    wave: 12,
    players: [ada],
  });
  // Survival rounds, one of them with an arena id that isn't a survival one.
  const survival = { mode: "survival" } as const;
  run("rounds", {
    ...survival,
    arena: "settlement",
    wave: 90,
    players: [ada, bex],
  });
  run("odd", { ...survival, arena: "colosseum", wave: 80, players: [bex] });
  insert("combat_events", {
    event_id: "kill",
    occurred_at: "2026-12-04T20:00:00.000Z",
    combat_kind: "pvp",
    killer_uuid: ada,
    victim_uuid: bex,
    weapon: "iron_sword",
    world: "world",
  });
  // Ada kills Bex twice and Bex answers once.
  for (const [event, killer, victim] of [
    ["rematch", ada, bex],
    ["answer", bex, ada],
  ] as const) {
    insert("combat_events", {
      event_id: event,
      occurred_at: "2026-12-04T21:00:00.000Z",
      combat_kind: "pvp",
      killer_uuid: killer,
      victim_uuid: victim,
      weapon: "iron_sword",
      world: "world",
    });
  }
  insert("combat_events", {
    event_id: "mob",
    occurred_at: "2026-12-04T20:00:00.000Z",
    combat_kind: "pve_kill",
    killer_uuid: ada,
    mob_level: 7,
    weapon: "iron_sword",
    world: "world",
  });
});

afterAll(() => {
  store.close();
});

async function board(path: string) {
  const response = await app.request(`/api/v1/leaderboards/${path}`);
  expect(response.status).toBe(200);
  return LeaderboardSchema.parse(await response.json()).rows;
}

async function names(path: string) {
  const rows = await board(path);
  return rows.map((row) => row.name);
}

describe("leaderboards", () => {
  test.each(BOARD_IDS)("the %s board answers", async (id) => {
    const rows = await board(id);
    expect(rows.every((row) => row.value > 0)).toBe(true);
  });

  test("playtime ranks hours played, not hours connected", async () => {
    const rows = await board("playtime");
    expect(rows.map((row) => [row.name, row.value])).toEqual([
      ["Ada", 2],
      ["Cyd", 2],
      ["Bex", 1],
    ]);
    expect(rows[2]?.details).toMatchObject({ connected: 10, sessions: 1 });
    expect(rows[0]?.town).toBe("Sampleton");
  });

  test("drops people who no longer play without leaving a gap", async () => {
    // Equal values go by name.
    expect(await names("blocks")).toEqual(["Ada", "Bex", "Cyd"]);
    expect(await names("crystals")).toEqual(["Ada", "Bex", "Cyd"]);
  });

  test("a skill ranks by level and then experience", async () => {
    expect(await names("skills?skill=swords")).toEqual(["Bex", "Cyd", "Ada"]);
    expect(await names("skills?skill=mining")).toEqual([]);
    expect(await names("skills")).toEqual([]);
  });

  test("survival rounds never count as Colosseum waves", async () => {
    const rows = await board("colosseum");
    expect(rows.map((row) => [row.name, row.value])).toEqual([["Ada", 12]]);
    expect(rows[0]?.details).toEqual({ runs: 1, clears: 0, vaults: 4 });
  });

  test("player kills count each side once", async () => {
    expect(await board("kills")).toMatchObject([
      {
        name: "Ada",
        value: 2,
        details: { deaths: 1, kdr: 2, weapon: "iron_sword" },
      },
      { name: "Bex", value: 1, details: { deaths: 2, kdr: 0.5 } },
    ]);
  });

  test("the toughest mob counts only kills since records began", async () => {
    expect(await board("mobs")).toMatchObject([
      { name: "Ada", value: 7, details: { slain: 1 } },
    ]);
  });

  test.each([
    ["nothing", 404],
    ["skills?skill=flying", 400],
  ])("%s is refused", async (path, status) => {
    const response = await app.request(`/api/v1/leaderboards/${path}`);
    expect(response.status).toBe(status);
  });
});
