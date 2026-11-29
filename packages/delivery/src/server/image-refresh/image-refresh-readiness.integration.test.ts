import { expect, test } from "vitest";
import { useDeliveryHttp } from "#testing/delivery-http-fixture.ts";

let live = false;
const context = useDeliveryHttp({
  machineCredentials: [
    {
      token: "x".repeat(32),
      principal: { id: "reader", kind: "machine", scopes: ["read"] },
    },
  ],
  writesEnabled: false,
  defaultToken: "unused",
  imageRefresh: {
    sourcePolicy: "verified-ancestor",
    verifySource: () => Promise.resolve(),
    freeze: () => Promise.resolve({}),
    verifyJob: () => Promise.resolve(),
  },
  imageRefreshReady: () => live,
});

test("readiness is authenticated, read-only and tracks service availability", async () => {
  const path = "/api/v1/image-refresh/readiness";
  const anonymous = await context.app.request(path);
  expect(anonymous.status).toBe(401);
  const headers = { Authorization: `Bearer ${"x".repeat(32)}` };
  const before = await context.app.request(path, { headers });
  expect(await before.json()).toEqual({ ready: false });
  live = true;
  try {
    const after = await context.app.request(path, { headers });
    expect(await after.json()).toEqual({
      ready: true,
      sourcePolicy: "verified-ancestor",
    });
    expect(await context.cluster.database.imageRefreshIntent.count()).toBe(0);
  } finally {
    live = false;
  }
});
