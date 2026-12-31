import { expect, test } from "vitest";
import {
  COVERAGE_API_PATH,
  CoverageResponseSchema,
} from "@shepherdjerred/storm-stats/shared/next/coverage.ts";
import {
  openSeededTestApps,
  requestJson,
} from "@shepherdjerred/storm-stats/server/test-harness.ts";

test("coverage lists when each stream began", async () => {
  const { store, publicApp, setRedesignEnabled } = openSeededTestApps(
    new Date("2026-12-09T12:00:00Z"),
  );
  setRedesignEnabled(true);
  store.read((db) => {
    db.run("DELETE FROM stats_collection_coverage");
    db.run(
      "INSERT INTO stats_collection_coverage VALUES ('trades', '2026-11-03T20:00:00.000Z', '2026-12-09T11:00:00Z')",
    );
  });
  const body = CoverageResponseSchema.parse(
    await requestJson(publicApp, COVERAGE_API_PATH),
  );
  expect(body).toEqual({
    countedSince: { trades: "2026-11-03T20:00:00.000Z" },
  });
  store.close();
});
