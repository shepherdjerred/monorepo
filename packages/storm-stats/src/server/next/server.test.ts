import { afterAll, expect, test } from "vitest";
import { seedDemoData } from "@shepherdjerred/storm-stats/seed-demo.ts";
import { ServerExploreResponseSchema } from "@shepherdjerred/storm-stats/shared/next/server-explore.ts";
import { StormStatsStore } from "@shepherdjerred/storm-stats/server/store.ts";
import { serverReads } from "./server.ts";

const NOW = new Date("2026-12-20T20:00:00.000Z");
const store = StormStatsStore.open(":memory:");
seedDemoData(store, NOW);
afterAll(() => {
  store.close();
});

function explore(query: string) {
  const [route] = serverReads;
  if (route === undefined) throw new Error("No server read");
  return store.read((db) =>
    route.read({
      db,
      now: NOW,
      params: {},
      query: new URLSearchParams(query),
      viewer: "public",
    }),
  );
}

test("no first step says who has left Spawn", () => {
  const result = explore("section=retention");
  if (result.status !== 200) throw new Error("The report did not answer");
  const { comparisons } = ServerExploreResponseSchema.parse(result.body);
  expect(new Set(comparisons.map(({ milestone }) => milestone))).toEqual(
    new Set(["ten", "town", "quest"]),
  );
  expect(explore("section=retention&milestone=spawn&outcome=no").status).toBe(
    400,
  );
});
