import { listenForServerErrors } from "@shepherdjerred/bugsink-config/testing";
import { Hono } from "hono";
import { expect, onTestFinished, test } from "vitest";
import { createMergeHubServer } from "./hub-server.ts";

test("a database outage and a refused worker are reported with their route", async () => {
  const errors = listenForServerErrors();
  onTestFinished(errors.stop);
  const merge = createMergeHubServer({
    // Port 1 refuses connections.
    databaseUrl: "postgresql://merge:merge@127.0.0.1:1/merge",
    workerToken: "w".repeat(32),
    verifyOperator: () => Promise.resolve({ login: "jerred" }),
  });
  onTestFinished(() => merge.close());
  const app = new Hono();
  merge.register(app);

  const outage = await app.request("/v1/trains");
  expect(outage.status).toBe(503);
  expect(await outage.json()).toEqual({ error: "Merge unavailable" });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const refused = await app.request("/internal/v1/trains", {
      headers: { authorization: "Bearer wrong" },
    });
    expect(refused.status).toBe(401);
  }

  expect(await errors.sent()).toMatchObject([
    { tags: { module: "merge", method: "GET", route: "/v1/trains" } },
    { tags: { operation: "merge-worker-auth" } },
  ]);
});
