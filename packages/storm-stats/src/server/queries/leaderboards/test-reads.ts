/** The redesigned reads over an empty database, for tests that fill it. */
import { Hono } from "hono";
import { registerNextReads } from "@shepherdjerred/storm-stats/server/next/reads.ts";
import { StormStatsStore } from "@shepherdjerred/storm-stats/server/store.ts";

export function openTestReads() {
  const store = StormStatsStore.open(":memory:");
  const app = new Hono();
  registerNextReads(app, {
    store,
    now: () => new Date("2026-12-09T12:00:00Z"),
    viewer: "public",
    enabled: () => Promise.resolve(true),
  });
  const insert = (
    table: string,
    row: Readonly<Record<string, string | number | null>>,
  ) => {
    const columns = Object.keys(row);
    store.read((db) => {
      db.query(
        `INSERT INTO ${table} (${columns.join(", ")})
         VALUES (${columns.map(() => "?").join(", ")})`,
      ).run(...Object.values(row));
    });
  };
  return { store, app, insert };
}
