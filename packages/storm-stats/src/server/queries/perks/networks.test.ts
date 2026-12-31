import { afterAll, beforeAll, expect, test } from "vitest";
import { StormStatsStore } from "@shepherdjerred/storm-stats/server/store.ts";
import { loadNetworks, loadNewestGates } from "./networks.ts";

const id = (n: number) =>
  `70170000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const listed = (n: number, name: string) => ({
  player: { uuid: id(n), name, skinHash: null },
  tracks: {},
  skills: {},
});
const PEOPLE = [listed(1, "Tester1"), listed(2, "Tester2")];

const store = StormStatsStore.open(":memory:");
afterAll(() => {
  store.close();
});

beforeAll(() => {
  store.read((db) => {
    for (const [name, owner, gates] of [
      ["harbor", "Tester1", 3],
      ["ridge", "Gone", 9],
      ["spawn", null, 4],
    ] as const)
      db.run(
        `INSERT INTO stargate_networks (name, kind, owner_name, town_name,
           gate_count) VALUES (?, 'private', ?, NULL, ?)`,
        [name, owner, gates],
      );
    for (const [network, owner, built] of [
      ["harbor", 1, "2026-12-01T20:00:00.000Z"],
      ["harbor", 2, "2026-12-09T20:00:00.000Z"],
      // Gone built this network's newest gate, so it has no row at all.
      ["ridge", 1, "2026-12-02T20:00:00.000Z"],
      ["ridge", 3, "2026-12-10T20:00:00.000Z"],
      ["spawn", 2, null],
      ["old", 1, "2025-06-01T20:00:00.000Z"],
    ] as const)
      db.run(
        `INSERT INTO stargate_gate_owners (network_name, owner_uuid, gates,
           newest_built_at, captured_at)
         VALUES (?, ?, 1, ?, '2026-12-20T20:00:00.000Z')`,
        [network, id(owner), built],
      );
  });
});

test("one newest gate per network, never an older one in its place", () => {
  const newest = store.read((db) => loadNewestGates(db, PEOPLE));
  expect(newest.map(({ network, builder }) => [network, builder.name])).toEqual(
    [["harbor", "Tester2"]],
  );
});

test("a network is listed only with a listed owner", () => {
  const networks = store.read((db) => loadNetworks(db, PEOPLE));
  expect(networks.map(({ name }) => name)).toEqual(["harbor"]);
});
