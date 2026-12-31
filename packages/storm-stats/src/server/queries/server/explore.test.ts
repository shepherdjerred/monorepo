import { describe, expect, test } from "vitest";
import {
  SERVER_EXPLORE_API_PATH,
  ServerExploreResponseSchema,
} from "@shepherdjerred/storm-stats/shared/next/server-explore.ts";
import { openSeededTestApps } from "@shepherdjerred/storm-stats/server/test-harness.ts";
import {
  addCalendarDays,
  toPacificDay,
} from "@shepherdjerred/storm-stats/server/time.ts";

const NOW = new Date("2026-12-31T20:00:00Z");
const PRIVATE_KEYS =
  /"(?:address|addresses|sources|bounces|joinAddress|countryCode|country|clientBrand|ip)"/;

function open() {
  const apps = openSeededTestApps(NOW);
  apps.setRedesignEnabled(true);
  return apps;
}

async function read(search: string) {
  const { publicApp } = open();
  const response = await publicApp.request(
    `${SERVER_EXPLORE_API_PATH}${search}`,
  );
  expect(response.status).toBe(200);
  const text = await response.text();
  expect(text).not.toMatch(PRIVATE_KEYS);
  expect(text).not.toContain("ts-mc.net");
  return ServerExploreResponseSchema.parse(JSON.parse(text));
}

describe("server page explore", () => {
  test("presets end yesterday, today included in none of them", async () => {
    const yesterday = addCalendarDays(toPacificDay(NOW), -1);
    for (const [search, days] of [
      ["", 7],
      ["?range=7d", 7],
      ["?range=30d", 30],
    ] as const) {
      const body = await read(search);
      expect(body.current.to).toBe(yesterday);
      expect(body.current.from).toBe(addCalendarDays(yesterday, 1 - days));
    }
  });

  test("nothing before the records is compared or charted", async () => {
    const body = await read("?range=90d");
    expect(body.previous).toBeNull();
    expect(body.previousRates).toBeNull();
    for (const pair of body.days) {
      expect(pair.current.from >= body.recordsSince).toBe(true);
      expect(pair.previous).toBeNull();
    }
  });

  test("joins are totals, and only the community section reads them", async () => {
    const community = await read("?section=community");
    expect(community.players).toEqual({ total: 0, rows: [] });
    expect(community.community).not.toBeNull();
    expect(Object.keys(community.joins ?? {}).sort()).toEqual([
      "firstJoins",
      "sessions",
    ]);
    const activity = await read("");
    expect(activity.joins).toBeNull();
  });

  test.each([
    "?from=2026-12-01",
    "?range=7d&range=30d",
    "?from=2026-12-30&to=2027-01-05",
    "?section=community&platform=java",
    "?section=retention&cohort=2026-12-29",
    "?nonsense=1",
  ])("refuses %s", async (search) => {
    const { publicApp } = open();
    const response = await publicApp.request(
      `${SERVER_EXPLORE_API_PATH}${search}`,
    );
    expect(response.status).toBe(400);
  });

  test("the public listener has it only with the redesign on", async () => {
    const { publicApp, staffApp } = openSeededTestApps(NOW);
    const hidden = await publicApp.request(SERVER_EXPLORE_API_PATH);
    const shown = await staffApp.request(SERVER_EXPLORE_API_PATH);
    expect([hidden.status, shown.status]).toEqual([404, 200]);
  });
});
