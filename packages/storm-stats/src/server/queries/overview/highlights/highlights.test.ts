import type { Database } from "bun:sqlite";
import { afterEach, expect, test } from "vitest";
import { StormStatsStore } from "@shepherdjerred/storm-stats/server/store.ts";
import { HighlightSchema } from "@shepherdjerred/storm-stats/shared/next/overview-highlights.ts";
import {
  NOW,
  addArenaRun,
  addForge,
  addPlayer,
  addTown,
} from "@shepherdjerred/storm-stats/server/queries/overview/test-world.ts";
import { recordHighlight, winHighlight } from "./arena.ts";
import type { Candidate } from "./candidate.ts";
import { eventHighlight } from "./event.ts";
import { forgeHighlight } from "./forge.ts";
import { arrange, loadHighlights } from "./highlights.ts";
import { matchHighlight } from "./match.ts";
import { peakHighlight } from "./peak.ts";
import { biggestTownHighlight, newTownHighlight } from "./town.ts";

const stores: StormStatsStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

function emptyDb(fill?: (db: Database) => void): Database {
  const store = StormStatsStore.open(":memory:");
  stores.push(store);
  return store.read((db) => {
    fill?.(db);
    return db;
  });
}

test("a highlight can't link off the site", () => {
  const href = HighlightSchema.shape.href;
  expect(href.safeParse("/events").success).toBe(true);
  for (const away of [
    "//example.com/a",
    String.raw`/\example.com`,
    "/\t/example.com",
    "/\n/example.com",
    "https://x.test",
  ])
    expect(href.safeParse(away).success).toBe(false);
});

test("an empty server has nothing to say", () => {
  const db = emptyDb();
  expect(loadHighlights(db, NOW)).toEqual({ highlights: [] });
});

test("a running event is told, with its reached goal", () => {
  const db = emptyDb((database) => {
    database.run(
      `INSERT INTO seasonal_state (id, captured_at, time_zone,
         active_events_json, upcoming_events_json) VALUES (1, ?, 'x', ?, '[]')`,
      [
        NOW.toISOString(),
        JSON.stringify([
          {
            id: "vigil",
            title: "Vigil",
            theme: "snow",
            currency: "flakes",
            firstDay: "2026-12-20",
            lastDay: "2027-01-01",
            inGracePeriod: false,
            activities: [
              {
                id: "lights",
                name: "Light the Lamps",
                kind: "goal",
                total: 1600,
                target: 1500,
                participants: 4,
                leaders: [],
              },
            ],
          },
        ]),
      ],
    );
  });
  expect(eventHighlight(db, NOW)?.highlight).toMatchObject({
    title: "Vigil is on until Jan 1",
    text: "Join in: Light the Lamps. Light the Lamps has reached its goal of 1,500.",
    href: "/events",
  });
});

test("a forge is told only with someone who may be named", () => {
  const db = emptyDb((database) => {
    const gone = addPlayer(database, 1, "Gone", { playedAt: null });
    addForge(database, gone, 4, "2026-12-26T20:00:00.000Z");
  });
  expect(forgeHighlight(db, NOW)).toBeNull();
  const alice = addPlayer(db, 2, "Alice");
  addForge(db, alice, 3, "2026-12-27T20:00:00.000Z");
  expect(forgeHighlight(db, NOW)?.highlight).toMatchObject({
    title: "Alice forged a tier III netherite sword",
    item: "netherite_sword",
    backdrop: { kind: "world", world: "world_nether" },
    text: "On Dec 27. Tier III or better has been forged 2 times.",
  });
});

test("the top tier has nothing better than it", () => {
  const db = emptyDb((database) => {
    const alice = addPlayer(database, 1, "Alice");
    addForge(database, alice, 4, "2026-12-26T20:00:00.000Z");
    addForge(database, alice, 5, "2026-12-27T20:00:00.000Z");
  });
  expect(forgeHighlight(db, NOW)?.highlight.text).toBe(
    "On Dec 27. Tier V has been forged 1 time.",
  );
});

test("the record is the furthest run, and another win is told apart", () => {
  const db = emptyDb((database) => {
    const alice = addPlayer(database, 1, "Alice");
    const bob = addPlayer(database, 2, "Bob");
    addArenaRun(database, {
      id: "far",
      at: "2026-12-23T20:00:00.000Z",
      waves: 72,
      victory: true,
      team: [alice, bob],
    });
  });
  expect(recordHighlight(db, NOW)?.highlight.text).toBe(
    "A team of 2 reached wave 72 on Dec 23 and won.",
  );
  expect(winHighlight(db, NOW)).toBeNull();
  const carol = addPlayer(db, 3, "Carol");
  addArenaRun(db, {
    id: "near",
    at: "2026-12-28T20:00:00.000Z",
    waves: 40,
    victory: true,
    team: [carol],
  });
  expect(winHighlight(db, NOW)?.highlight.title).toBe(
    "Carol beat the Colosseum",
  );
});

test("survival rounds never take the Colosseum record", () => {
  const db = emptyDb((database) => {
    const alice = addPlayer(database, 1, "Alice");
    const bob = addPlayer(database, 2, "Bob");
    addArenaRun(database, {
      id: "waves",
      at: "2026-12-23T20:00:00.000Z",
      waves: 30,
      victory: false,
      team: [alice],
    });
    addArenaRun(database, {
      id: "rounds",
      arena: "settlement",
      mode: "survival",
      at: "2026-12-28T20:00:00.000Z",
      waves: 90,
      victory: true,
      team: [bob],
    });
  });
  expect(recordHighlight(db, NOW)?.highlight).toMatchObject({
    title: "Alice holds the Colosseum record",
    text: "A solo run reached wave 30 on Dec 23.",
    href: "/games#colosseum",
    backdrop: { kind: "world", world: "world", fromAbove: false },
  });
  expect(winHighlight(db, NOW)?.highlight).toMatchObject({
    text: "Alone, 90 rounds, on Dec 28.",
    href: "/games#settlement",
  });
});

test("a peak needs more than one player", () => {
  const db = emptyDb((database) => {
    database.run(
      "UPDATE server_state SET peak_online_all_time = 1, peak_online_at = ?",
      [NOW.toISOString()],
    );
  });
  expect(peakHighlight(db, NOW)).toBeNull();
  db.run("UPDATE server_state SET peak_online_all_time = 12");
  expect(peakHighlight(db, NOW)?.highlight.title).toBe(
    "12 players online at once",
  );
});

test("a town is new for two weeks, and only one with land counts", () => {
  const db = emptyDb((database) => {
    addPlayer(database, 1, "Alice");
    addTown(database, { name: "Oldtown", claims: 0, owner: "Alice" });
    addTown(database, {
      name: "Elder",
      claims: 9,
      owner: "Alice",
      createdAt: "2026-12-01T20:00:00.000Z",
    });
  });
  expect(newTownHighlight(db, NOW)).toBeNull();
  addTown(db, { name: "Far Side", claims: 3, owner: "Alice" });
  expect(newTownHighlight(db, NOW)?.highlight).toMatchObject({
    title: "Far Side is a new town",
    text: "Founded on Dec 20 and led by Alice. It holds 3 chunks.",
    href: "/towns/Far%20Side",
  });
});

test("the biggest town needs a smaller one to beat", () => {
  const db = emptyDb((database) => {
    addTown(database, { name: "Elder", claims: 9, owner: "Nobody" });
  });
  expect(biggestTownHighlight(db, NOW)).toBeNull();
  addTown(db, { name: "Small", claims: 2, owner: "Nobody" });
  expect(biggestTownHighlight(db, NOW)?.highlight).toMatchObject({
    title: "Elder is the biggest town",
    text: "It holds 9 chunks. Small is next with 2.",
    player: null,
  });
});

test("a match is close when its teams end a kill apart", () => {
  const db = emptyDb((database) => {
    database.run(
      `INSERT INTO rwf_matches (match_id, event_id, occurred_at, map_id,
         started_at, ended_at, duration_ms, winner_team, end_reason,
         humans_count, bots_count)
       VALUES ('m', 'm', ?1, 'dock_yard', ?1, ?1, 1, 'RED', 'x', 2, 0)`,
      ["2026-12-30T20:00:00.000Z"],
    );
    for (const [team, kills] of [
      ["RED", 5],
      ["BLUE", 2],
    ] as const)
      database.run(
        `INSERT INTO rwf_match_players (match_id, player_name, team, outcome,
           kills, deaths, assists, damage_dealt, damage_taken, arms, defuses,
           explosions, streaks_earned, ability_uses, shots_fired, shots_hit,
           steaks, time_alive_ms, credits_paid)
         VALUES ('m', 'x', ?, 'x', ?, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0)`,
        [team, kills],
      );
  });
  expect(matchHighlight(db, NOW)).toBeNull();
  db.run("UPDATE rwf_match_players SET kills = 4 WHERE team = 'BLUE'");
  expect(matchHighlight(db, NOW)?.highlight).toMatchObject({
    title: "A close match on Dock yard",
    text: "Red won on Dec 30; kills finished 5 to 4.",
    href: "/games?match=m#search-and-destroy",
    backdrop: { kind: "season" },
  });
});

const candidate = (
  kind: Candidate["kind"],
  day: string,
  href = `/${kind}`,
): Candidate => ({
  kind,
  day,
  highlight: {
    id: kind,
    title: kind,
    text: "",
    href,
    action: "",
    player: null,
    item: null,
    backdrop: { kind: "season" },
  },
});

test("the event leads, then newest and rarest, never two alike in a row", () => {
  const list = [
    candidate("biggestTown", "2026-12-30", "/towns/a"),
    candidate("newTown", "2026-12-30", "/towns/b"),
    candidate("peak", "2026-12-20"),
    candidate("forge", "2026-12-30"),
    candidate("event", "2026-12-01"),
  ];
  const order = arrange(list).map(({ kind }) => kind);
  expect(order).toEqual(["event", "forge", "newTown", "peak", "biggestTown"]);
  expect(arrange(list.toReversed()).map(({ kind }) => kind)).toEqual(order);
});

test("every slide says what to show behind it", () => {
  const db = emptyDb((database) => {
    addTown(database, { name: "Exampleton", claims: 9, owner: "Alex" });
    addTown(database, { name: "Riverbend", claims: 4, owner: "Robin" });
  });
  expect(loadHighlights(db, NOW).highlights[0]?.backdrop).toMatchObject({
    kind: "town",
    name: "Exampleton",
  });
});
