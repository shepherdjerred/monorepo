import type { Database } from "bun:sqlite";
import { expect, test } from "vitest";
import { openSeededTestApps } from "@shepherdjerred/storm-stats/server/test-harness.ts";
import type { Settlement } from "@shepherdjerred/storm-stats/shared/next/towns.ts";
import { loadMostVisited, loadTownVisits } from "./visits.ts";

const NOW = new Date("2026-12-31T12:00:00Z");
const BUSY = "71000000-0000-4000-8000-000000000001";
const QUIET = "71000000-0000-4000-8000-000000000002";

const settlement = (
  name: string,
  extra: Partial<Settlement> = {},
): Settlement => ({
  name,
  kind: "town",
  world: null,
  landMiddle: null,
  owner: null,
  members: 1,
  claims: 1,
  land: [],
  founded: null,
  listedMembers: 0,
  skillPower: 0,
  crystals: 0,
  ...extra,
});

/** Counting began on a Wednesday; the last report was for the week of Dec 21. */
function fill(db: Database): void {
  db.run("DELETE FROM town_details; DELETE FROM town_visits");
  db.run(
    `INSERT OR REPLACE INTO stats_collection_coverage
       (stream, tracked_since, updated_at)
     VALUES ('town_visits', '2026-12-02T20:00:00.000Z',
             '2026-12-28T09:00:00.000Z')`,
  );
  for (const [id, name] of [
    [BUSY, "Busy"],
    [QUIET, "Quiet"],
  ] as const)
    db.run(
      "INSERT INTO town_details (town_id, name, kind) VALUES (?, ?, 'town')",
      [id, name],
    );
  for (const [week, visitors] of [
    ["2026-11-30", 30],
    ["2026-12-21", 12],
    ["2026-12-07", 7],
  ] as const)
    db.run(
      "INSERT INTO town_visits (town_id, week_start, visitors) VALUES (?, ?, ?)",
      [BUSY, week, visitors],
    );
}

function read<T>(query: (db: Database) => T): T {
  const { store } = openSeededTestApps(NOW);
  store.read(fill);
  const result = store.read(query);
  store.close();
  return result;
}

test("counts whole finished weeks, with no number where few came", () => {
  expect(read((db) => loadTownVisits(db, settlement("Busy")))).toEqual([
    { weekStart: "2026-12-21", visitors: 12 },
    { weekStart: "2026-12-14", visitors: null },
    { weekStart: "2026-12-07", visitors: 7 },
  ]);
});

test("says nothing of a camp, an undescribed town or a town's earlier weeks", () => {
  expect(
    read((db) => [
      loadTownVisits(db, settlement("Busy", { kind: "camp" })),
      loadTownVisits(db, settlement("Unknown")),
      loadTownVisits(db, settlement("Quiet", { founded: "2026-12-23" })),
    ]),
  ).toEqual([null, null, [{ weekStart: "2026-12-21", visitors: null }]]);
});

test("ranks only shown towns that have a number", () => {
  expect(
    read((db) => [
      loadMostVisited(db, [settlement("Busy"), settlement("Quiet")], NOW),
      loadMostVisited(db, [settlement("Quiet")], NOW),
    ]),
  ).toEqual([
    {
      weekStart: "2026-12-21",
      isLastWeek: true,
      towns: [{ name: "Busy", visitors: 12 }],
    },
    null,
  ]);
});

// The week of Dec 28 is over, but the game hasn't reported it: saying few came
// would be a claim nobody has made.
test("a finished week without a report is left out, not called quiet", () => {
  const later = new Date("2027-01-05T12:00:00Z");
  const [visits, ranked] = read(
    (db) =>
      [
        loadTownVisits(db, settlement("Busy")),
        loadMostVisited(db, [settlement("Busy")], later),
      ] as const,
  );
  expect(visits?.[0]).toEqual({ weekStart: "2026-12-21", visitors: 12 });
  expect(ranked).toMatchObject({ weekStart: "2026-12-21", isLastWeek: false });
});

test("towns with the same number are ranked by name, whatever its case", () => {
  const ranked = read((db) => {
    db.run("UPDATE town_details SET name = 'alpha' WHERE town_id = ?", [BUSY]);
    db.run("UPDATE town_details SET name = 'Bravo' WHERE town_id = ?", [QUIET]);
    db.run(
      "INSERT INTO town_visits (town_id, week_start, visitors) VALUES (?, '2026-12-21', 12)",
      [QUIET],
    );
    return loadMostVisited(db, [settlement("Bravo"), settlement("alpha")], NOW);
  });
  expect(ranked?.towns.map(({ name }) => name)).toEqual(["alpha", "Bravo"]);
});
