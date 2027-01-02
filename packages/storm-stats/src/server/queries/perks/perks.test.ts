import { afterAll, expect, test } from "vitest";
import { StormStatsStore } from "@shepherdjerred/storm-stats/server/store.ts";
import { SKILLS_CATALOG } from "@shepherdjerred/storm-stats/shared/next/perks/skills-catalog.ts";
import { loadPerkSkill, loadPerkSkills } from "./skills.ts";
import { loadPerkStargates } from "./stargates.ts";
import { loadPerkTracks } from "./tracks.ts";
import { loadPerkUsage } from "./usage.ts";

const NOW = new Date("2026-12-20T20:00:00Z");
const id = (n: number) =>
  `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`;

const store = StormStatsStore.open(":memory:");
afterAll(() => {
  store.close();
});

/** Tester1 and Tester2 still play; Gone last did before records began. */
store.read((db) => {
  const player = db.query(
    `INSERT INTO players (uuid, name, name_lower, first_seen_at, last_seen_at)
     VALUES (?1, ?2, lower(?2), ?3, ?3)`,
  );
  const session = db.query(
    `INSERT INTO sessions (session_id, player_uuid, player_name, started_at, ongoing)
     VALUES (?1, ?1, ?2, ?3, 0)`,
  );
  const gameplay = db.query(
    `INSERT INTO player_gameplay (player_uuid, player_name, captured_at, tracks_json)
     VALUES (?, ?, ?, ?)`,
  );
  const extras = db.query(
    `INSERT INTO player_world_extras (player_uuid, captured_at, stargate_count)
     VALUES (?, ?, ?)`,
  );
  for (const [uuid, name, played, tracks, gates] of [
    [id(1), "Tester1", "2026-12-10", { mechanic: 3, governor: 2 }, 2],
    [id(2), "Tester2", "2026-12-11", { governor: 1 }, 0],
    [id(3), "Gone", "2026-03-01", { mechanic: 5 }, 6],
    [id(9), "Tester4", "2026-12-12", {}, 1],
    [id(8), id(8), "2026-12-12", {}, 4],
  ] as const) {
    const at = `${played}T20:00:00.000Z`;
    player.run(uuid, name, at);
    session.run(uuid, name, at);
    gameplay.run(uuid, name, at, JSON.stringify(tracks));
    extras.run(uuid, at, gates);
  }
  db.query(
    `INSERT INTO player_progression (player_uuid, captured_at, primary_track)
     VALUES (?, ?, 'mechanic')`,
  ).run(id(1), NOW.toISOString());

  const flow = db.query(
    `INSERT INTO economy_daily_flows (day, reason, inflows, outflows, net)
     VALUES (?1, ?2, ?3, ?4, ?3 - ?4)`,
  );
  flow.run("2025-12-30", "track:governor:1", 0, 999);
  flow.run("2026-12-01", "track:governor:1", 0, 200);
  flow.run("2026-12-19", "track:mechanic:3", 0, 1000);
  flow.run("2026-12-19", "track-refund:mechanic:3", 400, 0);
  flow.run("2026-12-19", "shop:chest", 0, 5000);

  const town = db.query(
    `INSERT INTO towns_directory (name, members, claims, kind, governor_level)
     VALUES (?, 1, ?, ?, ?)`,
  );
  town.run("Harbor", 20, "town", 2);
  town.run("Tent", 4, "camp", 0);
  town.run("Imported", 0, "town", 5);

  const trade = db.query(
    `INSERT INTO shop_trades
     (trade_id, occurred_at, source, direction, material, quantity, price)
     VALUES (?, ?, ?, 'buy', 'stone', 1, ?)`,
  );
  trade.run(1, "2026-12-19T12:00:00.000Z", "chest", 30);
  trade.run(2, "2026-12-19T12:00:00.000Z", "admin", 70);
  trade.run(3, "2026-10-01T12:00:00.000Z", "chest", 90);

  const trip = db.query(
    `INSERT INTO world_changes (event_id, occurred_at, pacific_day, player_uuid,
       player_name, from_world, to_world, cause, route, unexpected)
     VALUES (?, ?, ?, ?, 'Tester1', 'frontier', 'world', 'plugin', ?, 0)`,
  );
  for (const [event, day, route] of [
    ["a", "2026-12-19", "stargate"],
    ["b", "2026-12-13", "stargate"],
    ["today", "2026-12-20", "stargate"],
    ["old", "2026-12-12", "stargate"],
    ["home", "2026-12-19", "home"],
  ] as const) {
    trip.run(event, `${day}T20:00:00.000Z`, day, id(1), route);
  }
});

test("tracks list those who still play, and spending less refunds", () => {
  const { players, spend } = store.read((db) => loadPerkTracks(db, NOW));
  expect(
    players.map(({ player, primary, levels }) => [
      player.name,
      primary,
      levels.mechanic,
      levels.governor,
    ]),
  ).toEqual([
    ["Tester1", "mechanic", 3, 2],
    ["Tester2", null, 0, 1],
  ]);
  expect(spend.total).toBe(800);
  expect(spend.days).toHaveLength(14);
  expect(spend.days.at(-1)).toEqual({ day: "2026-12-19", spent: 600 });
});

test("usage counts chest shop trades and towns with land", () => {
  expect(store.read((db) => loadPerkUsage(db, NOW))).toEqual({
    shops: { trades: 1, crystals: 30 },
    land: { towns: 2, claimed: 24 },
  });
});

test("Stargates count every current owner's gates", () => {
  const data = store.read((db) => loadPerkStargates(db, NOW));
  // Tester4 owns a gate without Mechanic. An owner with no known name counts
  // but isn't listed. Gone's six don't count.
  expect(data.total).toBe(7);
  expect(data.trips).toEqual([{ from: "frontier", to: "world", trips: 2 }]);
  expect(
    data.builders.map(({ player, gates }) => [player.name, gates]),
  ).toEqual([
    ["Tester1", 2],
    ["Tester4", 1],
  ]);
});

test("skills rank and count those who still play", () => {
  store.read((db) => {
    const levels = db.query(
      "UPDATE player_gameplay SET skills_json = ? WHERE player_uuid = ?",
    );
    levels.run('{"mining":260}', id(1));
    levels.run('{"mining":40}', id(2));
    levels.run('{"mining":900}', id(3));
  });
  const { skills } = store.read(loadPerkSkills);
  expect(
    skills.find(({ skill }) => skill === "mining")?.best?.player.name,
  ).toBe("Tester1");
  expect(skills.find(({ skill }) => skill === "cooking")?.best).toBeNull();

  const mining = SKILLS_CATALOG.skills.find((skill) => skill.id === "mining");
  if (mining === undefined) throw new Error("No mining in the catalog");
  const data = store.read((db) => loadPerkSkill(db, mining));
  expect(data.best.map(({ level }) => level)).toEqual([260, 40]);
  // Tester4 has played but never mined, which is still a first-tier rank.
  expect(data.mastery).toEqual({ players: 3, tiers: [2, 0, 0, 1, 0, 0, 0] });
  expect(data.reached.slice(0, 2)).toEqual([
    { level: 25, players: 2 },
    { level: 50, players: 1 },
  ]);
});
