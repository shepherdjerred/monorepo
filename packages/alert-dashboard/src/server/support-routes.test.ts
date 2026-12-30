import { Hono } from "hono";
import { expect, test, vi } from "vitest";
import { registerSupportRoutes } from "./support-routes.ts";

const counts = {
  needsReply: 3,
  draftsToReview: 1,
  overdue: 2,
  deliveryProblems: 0,
  updatedAt: "2026-12-28T20:00:00.000Z",
};

test("rejects a denied operator before calling Support", async () => {
  const app = new Hono();
  const upstream = vi.fn();
  registerSupportRoutes(
    app,
    "fixture",
    async () => ({ status: 403, error: "Denied" }),
    upstream,
  );

  const response = await app.request("/api/support/counts");
  expect(response.status).toBe(403);
  expect(upstream).not.toHaveBeenCalled();
});

test("returns only aggregate fields without a shared cache", async () => {
  const app = new Hono();
  const upstream = vi.fn(async () =>
    Response.json({
      result: { data: { ...counts, title: "Private case title" } },
    }),
  );
  registerSupportRoutes(
    app,
    "fixture",
    async () => ({ login: "operator" }),
    upstream,
  );

  const response = await app.request("/api/support/counts");
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(await response.json()).toEqual(counts);
  expect(upstream).toHaveBeenCalledWith(
    "http://support.support.svc.cluster.local:7486/trpc/hubCounts",
    expect.objectContaining({ headers: { Authorization: "Bearer fixture" } }),
  );
});
