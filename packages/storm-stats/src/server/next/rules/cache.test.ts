import { Hono } from "hono";
import { afterAll, expect, test } from "vitest";
import type { ViewerRole } from "@shepherdjerred/storm-stats/shared/contract.ts";
import { StormStatsStore } from "@shepherdjerred/storm-stats/server/store.ts";
import type { NextRead } from "@shepherdjerred/storm-stats/server/next/read.ts";
import { registerNextReads } from "@shepherdjerred/storm-stats/server/next/reads.ts";
import { ANSWER_LIFETIME_MS, ANSWER_LIMIT } from "./cache.ts";

const store = StormStatsStore.open(":memory:");
afterAll(() => {
  store.close();
});

/** Each answer carries how many times the read has run. */
function openApp(viewer: ViewerRole, options: { live?: true } = {}) {
  const state = { time: 0, enabled: true, runs: 0 };
  const read: NextRead = {
    path: "/api/v1/samples/:name",
    ...options,
    read: ({ params, viewer: role }) => {
      state.runs += 1;
      return params["name"] === "missing"
        ? { status: 404, error: "Unknown sample" }
        : { status: 200, body: { role, run: state.runs } };
    },
  };
  const app = new Hono();
  registerNextReads(
    app,
    {
      store,
      now: () => new Date(state.time),
      viewer,
      enabled: () => Promise.resolve(state.enabled),
    },
    [read],
  );
  const get = async (address: string): Promise<unknown> => {
    const response = await app.request(`/api/v1/samples/${address}`);
    return response.json();
  };
  return { app, state, get };
}

test("an answer is reused until it expires", async () => {
  const { app, state, get } = openApp("public");
  await get("a");
  state.time = ANSWER_LIFETIME_MS - 1;
  const cached = await app.request("/api/v1/samples/a");
  expect(cached.headers.get("content-type")).toBe("application/json");
  expect(await cached.json()).toEqual({ role: "public", run: 1 });
  state.time = ANSWER_LIFETIME_MS;
  expect(await get("a")).toEqual({ role: "public", run: 2 });
});

test("another parameter or query is another answer", async () => {
  const { state, get } = openApp("public");
  await get("a");
  await get("b");
  await get("a?days=7");
  expect(state.runs).toBe(3);
});

test("staff and public don't share an answer", async () => {
  const staff = openApp("staff");
  const visitor = openApp("public");
  expect(await staff.get("a")).toEqual({ role: "staff", run: 1 });
  expect(await visitor.get("a")).toEqual({ role: "public", run: 1 });
});

test("turning the redesign off hides a cached answer at once", async () => {
  const { app, state, get } = openApp("public");
  await get("a");
  state.enabled = false;
  const response = await app.request("/api/v1/samples/a");
  expect(response.status).toBe(404);
  expect(await response.json()).toEqual({ error: "Not found" });
});

test("a 404 is not cached", async () => {
  const { state, get } = openApp("public");
  await get("missing");
  await get("missing");
  expect(state.runs).toBe(2);
});

test("a live read runs every time", async () => {
  const { state, get } = openApp("public", { live: true });
  await get("a");
  await get("a");
  expect(state.runs).toBe(2);
});

test("the oldest answer leaves when the cache is full", async () => {
  const { state, get } = openApp("public");
  for (let page = 0; page <= ANSWER_LIMIT; page += 1) {
    await get(`a?page=${String(page)}`);
  }
  const full = state.runs;
  await get(`a?page=${String(ANSWER_LIMIT)}`);
  await get("a?page=1");
  expect(state.runs).toBe(full);
  await get("a?page=0");
  expect(state.runs).toBe(full + 1);
});
