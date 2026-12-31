/** Every staff read and page, on both listeners. */
import { describe, expect, test } from "vitest";
import { openSeededTestApps } from "@shepherdjerred/storm-stats/server/test-harness.ts";

const NOW = new Date("2026-12-31T20:00:00Z");
const ID = "00000000-0000-4000-8000-000000000000";

const READS = [
  "/api/staff/network",
  "/api/staff/bounces",
  "/api/staff/query",
  "/api/staff/query?town=Sample&hasBounce=true",
  "/api/staff/connection-reports/recent",
  "/api/staff/players/Sample",
  "/api/staff/players/Sample/raw",
  "/api/staff/players/Sample/moderation",
  "/api/staff/moderation",
  `/api/staff/evidence/${ID}/chunks/0`,
  "/api/staff/world-changes/unexpected",
];

/** The ones the staff pages call, which must answer staff. */
const PAGE_READS = [
  "/api/staff/network",
  "/api/staff/bounces",
  "/api/staff/query",
  "/api/staff/connection-reports/recent",
];

describe.each([false, true])("with the redesign %s", (redesign) => {
  function open() {
    const apps = openSeededTestApps(NOW);
    apps.setRedesignEnabled(redesign);
    return apps;
  }

  test.each(READS)("the public listener has no %s", async (path) => {
    const { publicApp, staffApp } = open();
    // Asking staff first must not leave an answer the public could get.
    await staffApp.request(path);
    const response = await publicApp.request(path);
    expect(response.status).toBe(404);
  });

  test.each(PAGE_READS)("staff get %s", async (path) => {
    const { staffApp } = open();
    const response = await staffApp.request(path);
    expect(response.status).toBe(200);
  });

  test("report codes are looked up for staff only", async () => {
    const { publicApp, staffApp } = open();
    const lookup = {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: "000000000000" }),
    };
    const staff = await staffApp.request(
      "/api/staff/connection-reports/lookup",
      lookup,
    );
    const visitor = await publicApp.request(
      "/api/staff/connection-reports/lookup",
      lookup,
    );
    expect([staff.status, visitor.status]).toEqual([404, 404]);
    expect(await staff.json()).not.toEqual(await visitor.json());
  });
});
