import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { createTestDatabase } from "#testing/postgres.ts";
import { Delivery } from "#infrastructure/delivery.ts";
import { createTestApp } from "#testing/http-app.ts";
import { createDrain } from "./drain.ts";

let cluster: Awaited<ReturnType<typeof createTestDatabase>> | undefined;
let database: Awaited<ReturnType<typeof createTestDatabase>>["database"];

beforeAll(async () => {
  const created = await createTestDatabase();
  cluster = created;
  database = created.database;
}, 60_000);

afterAll(async () => {
  await cluster?.close();
});

/**
 * The drain waits on requests the app actually serves: an API request that
 * arrives while it drains extends the drain, a probe does not. Requests are
 * sent through the real app while the drain sleeps on a controlled clock.
 */
test("a request the app serves while draining extends the drain; a probe does not", async () => {
  let clock = 0;
  const arrivals = [
    { at: 1000, path: "/api/v1/overview" },
    { at: 2500, path: "/readyz" },
  ];
  const statuses: Record<string, number> = {};
  const served: { app?: ReturnType<typeof createTestApp> } = {};
  const drain = createDrain({
    // Routing has already moved; only requests the app serves extend it.
    unrouted: async () => true,
    quietMs: 2000,
    maxMs: 25_000,
    now: () => clock,
    sleep: async (ms) => {
      const until = clock + ms;
      for (const arrival of arrivals) {
        if (
          served.app === undefined ||
          arrival.at <= clock ||
          arrival.at > until
        )
          continue;
        clock = arrival.at;
        const response = await served.app.request(arrival.path);
        statuses[arrival.path] = response.status;
      }
      clock = until;
    },
  });
  served.app = createTestApp(
    new Delivery(database),
    {
      machineCredentials: [],
      writesEnabled: async () => true,
    },
    undefined,
    { drain },
  );

  await drain.untilDrained();
  // The API request at 1s restarts the 2s quiet window; the probe at 2.5s
  // does not, so the drain ends at 3s rather than 2s or 4.5s.
  expect(clock).toBe(3000);
  expect(statuses).toEqual({ "/api/v1/overview": 403, "/readyz": 503 });
});

test("readiness asks PostgreSQL through the pool on every probe, so a pool that fails after startup turns unready", async () => {
  const delivery = new Delivery(database);
  const querySpy = vi.spyOn(delivery.database, "$queryRaw");
  try {
    const app = createTestApp(delivery, {
      machineCredentials: [],
      writesEnabled: async () => true,
    });
    const ready = await app.request("/readyz");
    expect(ready.status).toBe(200);
    expect(await ready.json()).toEqual({ status: "ok" });

    // INC-147: the pool wedged hours after startup while readiness stayed 200.
    querySpy.mockRejectedValueOnce(new Error("Query read timeout"));
    const wedged = await app.request("/readyz");
    expect(wedged.status).toBe(503);
    expect(await wedged.json()).toEqual({ status: "unavailable" });

    const recovered = await app.request("/readyz");
    expect(recovered.status).toBe(200);
    expect(querySpy).toHaveBeenCalledTimes(3);
  } finally {
    querySpy.mockRestore();
  }
});
