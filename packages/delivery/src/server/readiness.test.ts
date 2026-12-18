import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import type { Drain } from "./drain.ts";
import { registerReadinessRoute } from "./readiness.ts";

function readyz(ping: () => Promise<unknown>, draining = false) {
  const app = new Hono();
  const drain: Drain = {
    draining: () => draining,
    observe: () => {
      // Readiness never records arrivals.
    },
    untilDrained: async () => {
      // Not exercised here.
    },
  };
  registerReadinessRoute(app, { ping, drain, timeoutMs: 50 });
  return async () => {
    const response = await app.request("/readyz");
    return { status: response.status, body: await response.json() };
  };
}

describe("/readyz", () => {
  it("is ready while PostgreSQL answers", async () => {
    const probe = readyz(async () => [{ "?column?": 1 }]);
    expect(await probe()).toEqual({ status: 200, body: { status: "ok" } });
  });

  it("is unready when the query fails", async () => {
    const probe = readyz(async () => {
      throw new Error("connection refused");
    });
    expect(await probe()).toEqual({
      status: 503,
      body: { status: "unavailable" },
    });
  });

  it("is unready when the pool never answers", async () => {
    const probe = readyz(
      () =>
        new Promise(() => {
          // A wedged pool hands out a dead socket and never settles.
        }),
    );
    expect(await probe()).toEqual({
      status: 503,
      body: { status: "unavailable" },
    });
  });

  it("asks again on every probe, so a pool that wedges after startup turns unready", async () => {
    let healthy = true;
    const probe = readyz(async () => {
      if (!healthy) throw new Error("query read timeout");
      return [];
    });
    const statuses: number[] = [];
    for (const answers of [true, false, true]) {
      healthy = answers;
      const { status } = await probe();
      statuses.push(status);
    }
    expect(statuses).toEqual([200, 503, 200]);
  });

  it("reports a draining API unready before touching the database", async () => {
    let pinged = false;
    const probe = readyz(async () => {
      pinged = true;
      return [];
    }, true);
    expect(await probe()).toEqual({
      status: 503,
      body: { status: "draining" },
    });
    expect(pinged).toBe(false);
  });
});
