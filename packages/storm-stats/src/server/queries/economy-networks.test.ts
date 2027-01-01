import { expect, test } from "vitest";
import {
  openSeededTestApps,
  requestJson,
} from "@shepherdjerred/storm-stats/server/test-harness.ts";
import { EconomyOverviewResponseSchema } from "@shepherdjerred/storm-stats/shared/domain-contracts.ts";

// A private network is for its owner and invited players, so the public answer
// carries nothing of one, and nothing of a kind the site doesn't know.
test("private and unknown networks appear nowhere in the public economy", async () => {
  const { store, publicApp } = openSeededTestApps(
    new Date("2026-12-31T12:00:00Z"),
  );
  store.read((db) => {
    db.run("DELETE FROM stargate_networks");
    for (const [name, kind, owner, gates] of [
      ["open-line", "public", null, 4],
      ["town-line", "town", null, 3],
      ["hidden-line", "private", "HiddenOwner", 90],
      ["future-line", "something-new", "FutureOwner", 80],
    ] as const)
      db.run(
        `INSERT INTO stargate_networks (name, kind, owner_name, town_name,
           gate_count) VALUES (?, ?, ?, NULL, ?)`,
        [name, kind, owner, gates],
      );
  });
  const body = await requestJson(publicApp, "/api/v1/economy");
  store.close();

  const sent = JSON.stringify(body);
  for (const secret of [
    "hidden-line",
    "HiddenOwner",
    "future-line",
    "FutureOwner",
  ])
    expect(sent).not.toContain(secret);
  const { stargateNetworks, supply } =
    EconomyOverviewResponseSchema.parse(body);
  expect(stargateNetworks.map(({ name }) => name)).toEqual([
    "open-line",
    "town-line",
  ]);
  // A total with hidden gates in it would give their number away.
  expect(supply.totalStargates).toBe(7);
});
