import { expect, test } from "vitest";
import { Delivery } from "#infrastructure/delivery.ts";
import { createTestApp } from "#testing/http-app.ts";
import { createTestDatabase } from "#testing/postgres.ts";
import { seedDelivery, testOperator } from "#testing/seed.ts";
import { shutdownParts } from "./shutdown-fixture.ts";
import { runShutdown, shutdownSteps } from "./shutdown.ts";

const OPERATOR = {
  "Tailscale-User-Login": testOperator.id,
  Origin: "http://delivery.test",
  "Content-Type": "application/json",
};

test("a deployment requested before shutdown is committed after the change streams end", async () => {
  const cluster = await createTestDatabase();
  const { database } = cluster;
  const delivery = new Delivery(database);
  const { environment, versionSet } = await seedDelivery(delivery);
  const streams = new AbortController();
  const asked = Promise.withResolvers<null>();
  const writesEnabled = Promise.withResolvers<boolean>();
  const app = createTestApp(
    delivery,
    {
      machineCredentials: [],
      writesEnabled: () => {
        asked.resolve(null);
        return writesEnabled.promise;
      },
    },
    undefined,
    { streamsEnd: streams.signal },
  );
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: app.fetch,
  });
  const origin = `http://127.0.0.1:${String(server.port)}`;
  const requested = { requestId: "requested-before-shutdown" };
  const committed = () => database.deployment.count({ where: requested });
  let committedBeforeClose = 0;
  try {
    const events = await fetch(`${origin}/api/v1/events`, {
      headers: OPERATOR,
    });
    const deployed = fetch(`${origin}/api/v1/deployments`, {
      method: "POST",
      headers: OPERATOR,
      body: JSON.stringify({
        ...requested,
        environmentId: environment.id,
        versionSetRevisionId: versionSet.id,
        expectedGeneration: 0,
        kind: "deploy",
      }),
    });
    await asked.promise;

    const shutdown = runShutdown(
      shutdownSteps(
        shutdownParts({
          streams,
          server,
          database: {
            $disconnect: async () => {
              committedBeforeClose = await committed();
              await database.$disconnect();
            },
          },
        }),
      ),
    );
    expect(await events.text()).toContain("event: ready");
    expect(await committed()).toBe(0);

    writesEnabled.resolve(true);
    const response = await deployed;
    expect(response.ok, await response.clone().text()).toBe(true);
    expect(await shutdown).toBe(true);
    expect(committedBeforeClose).toBe(1);
  } finally {
    writesEnabled.resolve(false);
    await server.stop(true);
    await cluster.close();
  }
}, 60_000);
