import { Hono } from "hono";
import { afterAll, expect, test } from "vitest";
import { StormStatsStore } from "@shepherdjerred/storm-stats/server/store.ts";
import { nextReadRoute, registerNextReads } from "./reads.ts";
import type { NextRead } from "./read.ts";

const store = StormStatsStore.open(":memory:");
afterAll(() => {
  store.close();
});

const reads: readonly NextRead[] = [
  {
    path: "/api/v1/samples/:name",
    read: ({ db, params, query, viewer }) =>
      params["name"] === "missing"
        ? { status: 404, error: "Unknown sample" }
        : {
            status: 200,
            body: {
              name: params["name"],
              days: query.get("days"),
              viewer,
              row: db.query("SELECT 1 AS one").get(),
            },
          },
  },
];

function openApp(enabled: boolean): Hono {
  const app = new Hono();
  registerNextReads(
    app,
    {
      store,
      now: () => new Date("2026-12-09T12:00:00Z"),
      viewer: "public",
      enabled: () => Promise.resolve(enabled),
    },
    reads,
  );
  return app;
}

test("a read gets the database, its parameters and the viewer", async () => {
  const app = openApp(true);
  const response = await app.request("/api/v1/samples/a%20b?days=7");
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    name: "a b",
    days: "7",
    viewer: "public",
    row: { one: 1 },
  });
  const missing = await app.request("/api/v1/samples/missing");
  expect(missing.status).toBe(404);
  expect(await missing.json()).toEqual({ error: "Unknown sample" });
});

test("a read doesn't exist while the redesign is off", async () => {
  const response = await openApp(false).request("/api/v1/samples/a");
  expect(response.status).toBe(404);
  expect(await response.json()).toEqual({ error: "Not found" });
});

test("metrics name a read by its route", () => {
  expect(nextReadRoute("/api/v1/samples/a%20b", reads)).toBe(
    "/api/v1/samples/:name",
  );
  expect(nextReadRoute("/api/v1/other", reads)).toBeNull();
});
