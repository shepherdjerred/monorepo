import { afterEach, expect, it } from "vitest";
import { Hono } from "hono";
import { registerPromotionRoutes } from "./promotion-routes.ts";

const servers: ReturnType<typeof Bun.serve>[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) await server.stop(true);
});

it("forwards only read-only promotion routes with the parent credential", async () => {
  const requests: { path: string; auth: string | null }[] = [];
  const upstream = Bun.serve({
    port: 0,
    fetch: (request) => {
      const url = new URL(request.url);
      requests.push({
        path: url.pathname + url.search,
        auth: request.headers.get("authorization"),
      });
      return Response.json({ ok: true });
    },
  });
  servers.push(upstream);
  const app = new Hono();
  registerPromotionRoutes(app, upstream.url.href, "fixture-token");
  const read = await app.request(
    "/api/v1/promotion/history?targetId=pmc&limit=10",
  );
  expect(read.status).toBe(200);
  const postRead = await app.request(
    "/api/v1/promotion/reddit-posts?runId=workflow%2Frun&offset=50",
  );
  expect(postRead.status).toBe(200);
  expect(requests).toEqual([
    {
      path: "/api/v1/promotion/history?targetId=pmc&limit=10",
      auth: "Bearer fixture-token",
    },
    {
      path: "/api/v1/promotion/reddit-posts?runId=workflow%2Frun&offset=50",
      auth: "Bearer fixture-token",
    },
  ]);
  const mutation = await app.request("/api/v1/promotion/reddit-posts", {
    method: "POST",
  });
  expect(mutation.status).toBe(405);
  expect(await app.request("/api/v1/promotion/other")).toHaveProperty(
    "status",
    404,
  );
  expect(requests).toHaveLength(2);
});

it("shows unavailable status when the producer has not been configured", async () => {
  const app = new Hono();
  registerPromotionRoutes(app, undefined, "fixture-token");
  const response = await app.request("/api/v1/promotion");
  expect(response.status).toBe(503);
});

it("gates private news review and sends the trusted caller identity upstream", async () => {
  const requests: { operator: string | null; method: string }[] = [];
  const upstream = Bun.serve({
    port: 0,
    fetch: (request) => {
      requests.push({
        operator: request.headers.get("x-storm-news-operator"),
        method: request.method,
      });
      return Response.json({ ok: true });
    },
  });
  servers.push(upstream);
  const app = new Hono();
  registerPromotionRoutes(
    app,
    upstream.url.href,
    "fixture-token",
    async (request) =>
      request.headers.get("test-approved-ingress") === "true"
        ? { login: "verified@example.test" }
        : { status: 403, error: "Forbidden" },
  );
  const review = "/api/v1/promotion/news/review";
  const body = JSON.stringify({ action: "list" });
  const headers = {
    "content-type": "application/json",
    "x-storm-news-operator": "spoofed@example.test",
  };
  const spoofed = await app.request(review, { method: "POST", headers, body });
  expect(spoofed.status).toBe(403);
  const anonymous = await app.request("/api/v1/promotion/news/2026-11-24");
  expect(anonymous.status).toBe(403);
  const allowed = await app.request(review, {
    method: "POST",
    body,
    headers: { ...headers, "test-approved-ingress": "true" },
  });
  expect(allowed.status).toBe(200);
  expect(allowed.headers.get("cache-control")).toBe("no-store");
  expect(requests).toEqual([
    { method: "POST", operator: "verified@example.test" },
  ]);
});
