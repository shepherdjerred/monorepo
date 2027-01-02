import { Database } from "bun:sqlite";
import { beforeEach, expect, test } from "vitest";
import samples from "#contracts/ingest-samples.json" with { type: "json" };
import {
  IngestBatchSchema,
  type IngestEvent,
} from "@shepherdjerred/storm-stats/shared/ingest-events.ts";
import { ingestBatchInTransaction } from "@shepherdjerred/storm-stats/server/ingest/batch.ts";
import { initializeSchema } from "@shepherdjerred/storm-stats/server/schema.ts";

// Alice and Bob are the players in contracts/ingest-samples.json.
const ALICE = "6f1c2a4e-1b2d-4c3e-8f4a-5b6c7d8e9f01";
const BOB = "0a9b8c7d-6e5f-4a3b-9c2d-1e0f9a8b7c6d";
const CARA = "7d2e3f4a-5b6c-4d7e-8f90-a1b2c3d4e5f6";
const NOBODY = "00000000-0000-0000-0000-000000000000";
const BEFORE = "2026-12-09T12:00:00.000Z";
const RESET = "2026-12-09T15:00:00.000Z";
const AFTER = "2026-12-10T12:00:00.000Z";

const POPULATED = IngestBatchSchema.parse(samples.populated);

/** Tables that name players and keep them, with the reason. */
const KEPT: Readonly<Record<string, string>> = {
  player_resets: "says which late events to refuse",
  staff_evidence_chunks: "cleared by staff_safety_reset",
  staff_mining: "cleared by staff_mining_reset",
  staff_mining_resets: "says which late staff records to refuse",
  staff_moderation_chunks: "cleared by staff_moderation_reset",
  staff_moderation_resets: "says which late staff records to refuse",
  staff_records: "cleared by the staff reset events",
  staff_safety_resets: "says which late staff records to refuse",
  staff_standing: "cleared by staff_standing_reset",
};

/** The latest snapshots. The game replaces them within minutes of a reset. */
const REPLACED_SOON: ReadonlySet<string> = new Set([
  "seasonal_state.active_events_json",
  "server_state.online_players_json",
  "server_state.towns_json",
  "stargate_networks.owner_name",
  "towns_directory.owner_name",
]);

let db: Database;
beforeEach(() => {
  db = new Database(":memory:");
  db.run("PRAGMA foreign_keys = ON");
  initializeSchema(db);
});

function send(
  events: readonly unknown[],
  extra: Partial<typeof POPULATED> = {},
): void {
  ingestBatchInTransaction(
    db,
    IngestBatchSchema.parse({
      ...POPULATED,
      batchId: crypto.randomUUID(),
      playerSnapshots: [],
      serverSnapshot: null,
      domainSnapshots: null,
      ...extra,
      events,
    }),
  );
}

function event<T extends IngestEvent["type"]>(
  type: T,
  fields: Record<string, unknown>,
) {
  return { type, eventId: crypto.randomUUID(), occurredAt: BEFORE, ...fields };
}

const NAMES = new Map([
  [ALICE, "Alice"],
  [BOB, "Bob"],
  [CARA, "Cara"],
]);

function person(uuid: string) {
  return { playerUuid: uuid, playerName: NAMES.get(uuid) };
}

/** One of each event about a player that isn't in the samples. */
function activity(uuid: string, at: string): unknown[] {
  const who = { ...person(uuid), occurredAt: at };
  const sessionId = crypto.randomUUID();
  const fight = {
    occurredAt: at,
    sessionId,
    killerUuid: uuid,
    killerName: who.playerName,
    victimUuid: null,
    victimName: null,
    mobType: "zombie",
    mobLevel: null,
    weapon: "SWORD",
    world: "world",
  };
  return [
    event("session_started", {
      ...who,
      sessionId,
      firstSeenAt: at,
      platform: "java",
      clientVersion: "26.3",
      clientBrand: null,
      joinAddress: "play.example.com",
      countryCode: null,
      countryName: null,
    }),
    event("session_interval", {
      ...who,
      sessionId,
      intervalEnd: at,
      world: "world",
      mode: "survival",
      connectedMs: 60_000,
      activeMs: 30_000,
      pingMs: 40,
    }),
    event("combat_event", { ...fight, combatKind: "pve_kill" }),
    event("combat_event", {
      ...fight,
      combatKind: "pvp",
      mobType: null,
      victimUuid: BOB,
      victimName: "Bob",
    }),
    event("connection_bounce", {
      ...who,
      category: "kicked",
      reason: "Example",
      joinAddress: null,
    }),
    event("shard_upgrade", {
      ...who,
      itemMaterial: "NETHERITE_SWORD",
      fromTier: 1,
      toTier: 2,
      outcome: "upgraded",
      shardsSpent: 1,
      world: "world",
    }),
    event("advancement_unlocked", {
      ...who,
      advancementKey: "minecraft:story/root",
      namespace: "minecraft",
      tab: "vanilla",
      title: "Example",
    }),
    event("feature_action", {
      playerUuid: uuid,
      occurredAt: at,
      feature: "survival",
      action: "home_set",
    }),
    event("insights_snapshot", {
      occurredAt: at,
      friendships: [{ playerLow: BOB, playerHigh: ALICE, since: at }],
      trades: null,
      moreTrades: false,
    }),
    match(at, [uuid, null]),
    run(at, [uuid]),
    duel(at, [uuid, CARA]),
  ];
}

function fighter(uuid: string, team: "red" | "blue") {
  return {
    uuid,
    name: person(uuid).playerName,
    team,
    stats: { kills: 1 },
  };
}

function duel(endedAt: string, [red, blue]: [string, string]) {
  const startedAt = Date.parse(endedAt) - 30_000;
  return event("duel_match_completed", {
    occurredAt: endedAt,
    match: {
      court: "the-pit",
      format: "1v1",
      gear: "fair",
      kit: "sword",
      host: red,
      startedAt,
      durationMs: 30_000,
      winner: "red",
      red: 1,
      blue: 0,
      reason: "win",
      rules: { wins: "1", visibility: "public" },
      spectators: 0,
      peakSpectators: 0,
      players: [fighter(red, "red"), fighter(blue, "blue")],
      rounds: [{ round: 1, winner: "red", durationMs: 30_000 }],
      events: [
        { actor: red, target: blue, kind: "hit", round: 1, ms: 1, x: 0, z: 0 },
      ],
    },
  });
}

function match(startedAt: string, players: (string | null)[]) {
  const zero = {
    kit: null,
    outcome: "WIN",
    kills: 1,
    deaths: 0,
    assists: 0,
    damageDealt: 0,
    damageTaken: 0,
    arms: 0,
    defuses: 0,
    explosions: 0,
    streaksEarned: 0,
    abilityUses: 0,
    shotsFired: 0,
    shotsHit: 0,
    steaks: 0,
    timeAliveMs: 0,
    creditsPaid: 0,
  };
  return event("rwf_match_completed", {
    occurredAt: startedAt,
    matchId: crypto.randomUUID(),
    mapId: "dust",
    startedAt,
    endedAt: startedAt,
    durationMs: 1,
    winnerTeam: "red",
    endReason: "ELIMINATION",
    humansCount: 1,
    botsCount: 1,
    players: players.map((uuid) => ({
      ...zero,
      uuid,
      name: uuid === null ? "Bot" : person(uuid).playerName,
      team: "red",
    })),
  });
}

function run(startedAt: string, players: string[]) {
  return event("arena_run_completed", {
    occurredAt: startedAt,
    runId: crypto.randomUUID(),
    arenaId: "settlement",
    mode: "survival",
    startedAt,
    endedAt: startedAt,
    wavesCleared: 4,
    victory: false,
    ominousTier: 0,
    players: players.map((uuid) => ({
      uuid,
      name: person(uuid).playerName,
      arenaClass: null,
      kills: 3,
      deaths: 0,
      crystalsEarned: 0,
      vaultsClaimed: 0,
      survivalXp: 0,
    })),
  });
}

function reset(playerUuid: string) {
  return event("player_reset", { playerUuid, occurredAt: RESET });
}

function rows(sql: string): unknown[] {
  return db.query(sql).all();
}

/** Every column that can hold a player's id, read from the schema itself. */
function playerColumns(): { table: string; column: string }[] {
  return db
    .query<{ table: string; column: string }, []>(
      `SELECT m.name AS "table", c.name AS "column"
       FROM sqlite_master m, pragma_table_info(m.name) c
       WHERE m.type = 'table'
         AND (c.name LIKE '%uuid%' OR c.name IN ('player_low', 'player_high'))
       ORDER BY m.name, c.name`,
    )
    .all();
}

function tablesWith(uuid: string): Set<string> {
  return new Set(
    playerColumns()
      .filter(
        ({ table, column }) =>
          db.query(`SELECT 1 FROM ${table} WHERE ${column} = ?`).get(uuid) !==
          null,
      )
      .map(({ table }) => table),
  );
}

/**
 * Every column with this text anywhere in it, so JSON and names count too. Event
 * ids are random; one in the samples happens to be Alice's id.
 */
function columnsHolding(text: string): string[] {
  return db
    .query<{ table: string; column: string }, []>(
      `SELECT m.name AS "table", c.name AS "column"
       FROM sqlite_master m, pragma_table_info(m.name) c
       WHERE m.type = 'table' AND c.type = 'TEXT' AND c.name <> 'event_id'
       ORDER BY m.name, c.name`,
    )
    .all()
    .filter(
      ({ table, column }) =>
        db
          .query(`SELECT 1 FROM ${table} WHERE instr(${column}, ?) > 0`)
          .get(text) !== null,
    )
    .map(({ table, column }) => `${table}.${column}`);
}

function populate(): void {
  send([...POPULATED.events, ...activity(ALICE, BEFORE)], {
    playerSnapshots: POPULATED.playerSnapshots,
    serverSnapshot: POPULATED.serverSnapshot,
    domainSnapshots: POPULATED.domainSnapshots,
  });
  // Dated by the clock, so ingest would prune a sample from the past.
  db.query(
    `INSERT INTO connection_diagnostics
       (event_id, code, occurred_at, player_uuid, session_id, player_name, samples_json)
     VALUES ('1', 'AAAA', ?, ?, '1', 'Alice', '[]')`,
  ).run(BEFORE, ALICE);
}

test("a reset clears a player from every table that isn't kept on purpose", () => {
  populate();
  const tables = new Set(playerColumns().map(({ table }) => table));
  const cleared = [...tables].filter((table) => !(table in KEPT));
  expect([...tablesWith(ALICE)].sort()).toEqual(cleared.sort());
  expect([...tables]).toEqual(expect.arrayContaining(Object.keys(KEPT)));

  send([reset(ALICE)]);
  expect([...tablesWith(ALICE)]).toEqual(["player_resets"]);
  expect(
    rows("SELECT top_merchants_json AS top FROM shop_market_state"),
  ).toEqual([{ top: "[]" }]);
  const left = [...columnsHolding(ALICE), ...columnsHolding("Alice")];
  expect(left.filter((column) => !REPLACED_SOON.has(column))).toEqual([
    "player_resets.player_uuid",
  ]);
});

test("a duel goes completely, and one from before a reset is refused", () => {
  const duels = "SELECT ended_at FROM duel_matches";
  send([duel(BEFORE, [ALICE, BOB]), duel(AFTER, [BOB, ALICE])]);
  send([reset(ALICE), duel(BEFORE, [BOB, ALICE])]);
  expect(rows(duels)).toEqual([{ ended_at: AFTER }]);
});

test("records shared with others keep a nameless row, and the rest go", () => {
  send([
    ...activity(ALICE, BEFORE),
    match(BEFORE, [ALICE, BOB, null]),
    run(BEFORE, [ALICE, BOB]),
  ]);
  send([reset(ALICE)]);
  const players = [
    { player_uuid: NOBODY, player_name: "Unknown player" },
    { player_uuid: BOB, player_name: "Bob" },
  ];
  expect(
    rows("SELECT player_uuid, player_name FROM arena_run_players ORDER BY 1"),
  ).toEqual(players);
  expect(
    rows(
      "SELECT player_uuid, player_name FROM rwf_match_players WHERE player_uuid IS NOT NULL ORDER BY 1",
    ),
  ).toEqual(players);
  expect(rows("SELECT 1 FROM rwf_matches")).toHaveLength(1);
  expect(rows("SELECT 1 FROM arena_runs")).toHaveLength(1);
  expect(
    rows(
      "SELECT combat_kind, session_id, killer_uuid, killer_name, victim_uuid FROM combat_events",
    ),
  ).toEqual([
    {
      combat_kind: "pvp",
      session_id: null,
      killer_uuid: null,
      killer_name: null,
      victim_uuid: BOB,
    },
  ]);
  expect(rows("SELECT pvp_deaths FROM players")).toEqual([{ pvp_deaths: 1 }]);

  send([reset(BOB)]);
  for (const table of ["combat_events", "rwf_matches", "arena_runs"]) {
    expect(rows(`SELECT 1 FROM ${table}`), table).toEqual([]);
  }
});

test.each(["stored", "late"])(
  "two reset players in one %s run and match each keep a nameless row",
  (order) => {
    const games = [
      match(BEFORE, [ALICE, BOB, CARA, null]),
      run(BEFORE, [ALICE, BOB, CARA]),
    ];
    const resets = [reset(ALICE), reset(BOB)];
    if (order === "stored") {
      send(games);
      send(resets);
    } else {
      send(resets);
      send(games);
    }
    for (const table of ["arena_run_players", "rwf_match_players"]) {
      expect(
        rows(
          `SELECT player_uuid, player_name, kills FROM ${table}
           WHERE player_uuid IS NOT NULL ORDER BY player_uuid`,
        ),
        table,
      ).toEqual([
        ...[1, 2].map(() => ({
          player_uuid: NOBODY,
          player_name: "Unknown player",
          kills: table === "arena_run_players" ? 3 : 1,
        })),
        {
          player_uuid: CARA,
          player_name: "Cara",
          kills: table === "arena_run_players" ? 3 : 1,
        },
      ]);
    }
    expect([...tablesWith(ALICE), ...tablesWith(BOB)]).toEqual([
      "player_resets",
      "player_resets",
    ]);

    send([reset(CARA)]);
    expect(rows("SELECT 1 FROM arena_runs")).toEqual([]);
    expect(rows("SELECT 1 FROM rwf_matches")).toEqual([]);
  },
);

test("what the player did after a reset stays, and totals count only that", () => {
  send([...activity(ALICE, BEFORE), ...activity(ALICE, AFTER)]);
  send([reset(ALICE)]);
  expect(
    rows(
      `SELECT first_seen_at, last_seen_at, connected_ms, active_ms,
              sessions_count, longest_session_ms, ping_sum_ms, ping_count,
              pvp_kills, mob_kills, bounces_count
       FROM players WHERE name = 'Alice'`,
    ),
  ).toEqual([
    {
      first_seen_at: AFTER,
      last_seen_at: AFTER,
      connected_ms: 60_000,
      active_ms: 30_000,
      sessions_count: 1,
      longest_session_ms: 60_000,
      ping_sum_ms: 40,
      ping_count: 1,
      pvp_kills: 1,
      mob_kills: 1,
      bounces_count: 1,
    },
  ]);
  expect(rows("SELECT started_at FROM arena_runs")).toEqual([
    { started_at: AFTER },
  ]);
});

test("events from before a reset that arrive after it are refused", () => {
  send([reset(ALICE)]);
  send(
    [
      ...activity(ALICE, BEFORE),
      match(BEFORE, [ALICE, BOB]),
      run(BEFORE, [ALICE, BOB]),
    ],
    {
      playerSnapshots: POPULATED.playerSnapshots,
      domainSnapshots: POPULATED.domainSnapshots,
    },
  );
  expect([...tablesWith(ALICE)]).toEqual(["player_resets"]);
  expect(tablesWith(NOBODY)).toEqual(
    new Set(["arena_run_players", "rwf_match_players"]),
  );
  expect(rows("SELECT victim_uuid, session_id FROM combat_events")).toEqual([
    { victim_uuid: BOB, session_id: null },
  ]);
});

test("a reset stored by an older build clears the rest once, at startup", () => {
  populate();
  for (const [table, column] of [
    ["player_resets", "cleared_all"],
    ["arena_runs", "ending"],
    ["arena_run_players", "emeralds_earned"],
  ] as const) {
    db.run(`ALTER TABLE ${table} DROP COLUMN ${column}`);
  }
  db.query(
    "INSERT INTO player_resets (player_uuid, reset_at) VALUES (?, ?)",
  ).run(ALICE, RESET);
  initializeSchema(db);
  expect(
    rows("SELECT ending FROM arena_runs WHERE ending IS NOT NULL"),
  ).toEqual([]);
  expect(tablesWith(ALICE).has("sessions")).toBe(false);
  // That build cleared details itself, and the game won't send these again.
  expect(tablesWith(ALICE).has("town_members")).toBe(true);

  const friends = "SELECT COUNT(*) AS c FROM friendships";
  db.query("INSERT INTO friendships VALUES (?, ?, ?)").run(BOB, ALICE, AFTER);
  initializeSchema(db);
  expect(rows(friends)).toEqual([{ c: 1 }]);
});
