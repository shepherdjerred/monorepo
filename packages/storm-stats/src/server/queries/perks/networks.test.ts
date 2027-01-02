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
    for (const [name, kind, owner, town, gates] of [
      ["harbor", "public", null, null, 3],
      ["ridge", "town", null, "Exampleton", 9],
      ["Mill", "public", null, null, 3],
      ["den", "private", "Tester1", null, 20],
      ["vault", "something-new", null, null, 30],
      ...Array.from(
        { length: 10 },
        (_, index) =>
          [`line-${String(index)}`, "public", null, null, 1] as const,
      ),
    ] as const)
      db.run(
        `INSERT INTO stargate_networks (name, kind, owner_name, town_name,
           gate_count) VALUES (?, ?, ?, ?, ?)`,
        [name, kind, owner, town, gates],
      );
    for (const [network, owner, built] of [
      ["harbor", 1, "2026-12-01T20:00:00.000Z"],
      ["harbor", 2, "2026-12-09T20:00:00.000Z"],
      // Gone built this network's newest gate, so it has no row at all.
      ["ridge", 1, "2026-12-02T20:00:00.000Z"],
      ["ridge", 3, "2026-12-10T20:00:00.000Z"],
      ["den", 1, "2026-12-11T20:00:00.000Z"],
      ["line-0", 2, null],
      ["line-1", 1, "2025-06-01T20:00:00.000Z"],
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

test("the ten largest open networks; private and unknown kinds never", () => {
  const { networks, networkCount } = store.read(loadNetworks);
  expect(networkCount).toBe(13);
  expect(networks).toHaveLength(10);
  expect(networks[0]).toEqual({ name: "ridge", town: "Exampleton", gates: 9 });
  // A tie goes to the name, whatever its case.
  expect(networks.slice(1, 3).map(({ name }) => name)).toEqual([
    "harbor",
    "Mill",
  ]);
  expect(networks.map(({ name }) => name)).not.toContain("den");
  expect(networks.map(({ name }) => name)).not.toContain("vault");
});
