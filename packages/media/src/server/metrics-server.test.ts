import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createMediaApp } from "./app.ts";
import { fixture } from "./http.test-support.ts";
import {
  createMetricsApp,
  registerServiceRoutes,
  serveMediaHttp,
  startMetricsServer,
} from "./http/service-routes.ts";
import { mountMediaClient } from "./static/client.ts";

let root: string;

beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "media-metrics-iso-"));
  await mkdir(path.join(root, "assets"));
  await writeFile(
    path.join(root, "index.html"),
    "<!doctype html><title>Media</title>",
  );
});

afterAll(async () => {
  await rm(root, { recursive: true });
});

describe("metrics port isolation", () => {
  test("public app returns 404 on /metrics even with client shell mounted, while serving /readyz", async () => {
    let dbOk = true;
    const app = createMediaApp(fixture().dependencies);
    registerServiceRoutes(app, {
      pingDatabase: () =>
        dbOk ? Promise.resolve(1) : Promise.reject(new Error("db down")),
    });
    mountMediaClient(app, root);

    const metrics = await app.request("/metrics");
    expect(metrics.status).toBe(404);
    expect(metrics.headers.get("Cache-Control")).toBe("no-store");
    expect(await metrics.json()).toEqual({
      error: { code: "not_found", message: "Endpoint does not exist" },
    });

    const subMetrics = await app.request("/metrics/anything");
    expect(subMetrics.status).toBe(404);

    const ready = await app.request("/readyz");
    expect(ready.status).toBe(200);
    expect(await ready.json()).toEqual({ status: "ready" });

    dbOk = false;
    const unready = await app.request("/readyz");
    expect(unready.status).toBe(503);
    expect(await unready.json()).toEqual({
      status: "unavailable",
      dependency: "database",
    });
  });

  test("createMetricsApp serves Prometheus metrics only at GET /metrics", async () => {
    const metricsApp = createMetricsApp(() =>
      Promise.resolve("# TYPE media_up gauge\nmedia_up 1\n"),
    );

    const ok = await metricsApp.request("/metrics");
    expect(ok.status).toBe(200);
    expect(ok.headers.get("Content-Type")).toContain("text/plain");
    expect(ok.headers.get("Cache-Control")).toBe("no-store");
    expect(await ok.text()).toBe("# TYPE media_up gauge\nmedia_up 1\n");

    for (const other of ["/", "/health", "/readyz", "/api/v1/me"]) {
      const res = await metricsApp.request(other);
      expect(res.status, other).toBe(404);
    }
  });

  test("startMetricsServer omits listener when port is undefined and serves on dedicated port when set", async () => {
    expect(
      startMetricsServer("127.0.0.1", undefined, () => Promise.resolve("")),
    ).toBeUndefined();

    const server = startMetricsServer("127.0.0.1", 0, () =>
      Promise.resolve("media_test_metric 42\n"),
    );
    expect(server).toBeDefined();
    try {
      const response = await fetch(`${server!.url.origin}/metrics`);
      expect(response.status).toBe(200);
      expect(await response.text()).toBe("media_test_metric 42\n");
      const notFound = await fetch(`${server!.url.origin}/readyz`);
      expect(notFound.status).toBe(404);
    } finally {
      await server?.stop(true);
    }
  });

  test("serveMediaHttp isolates /metrics onto metricsPort while keeping public port at 404", async () => {
    const http = serveMediaHttp({
      app: createMediaApp(fixture().dependencies),
      hostname: "127.0.0.1",
      port: 0,
      metricsPort: 0,
      pingDatabase: () => Promise.resolve(1),
      metrics: () => Promise.resolve("media_isolated_metric 1\n"),
      clientRoot: root,
    });
    expect(http.metricsServer).toBeDefined();
    try {
      const publicMetrics = await fetch(`${http.server.url.origin}/metrics`);
      expect(publicMetrics.status).toBe(404);
      const publicReady = await fetch(`${http.server.url.origin}/readyz`);
      expect(publicReady.status).toBe(200);

      const internalMetrics = await fetch(
        `${http.metricsServer!.url.origin}/metrics`,
      );
      expect(internalMetrics.status).toBe(200);
      expect(await internalMetrics.text()).toBe("media_isolated_metric 1\n");
      const internalReady = await fetch(
        `${http.metricsServer!.url.origin}/readyz`,
      );
      expect(internalReady.status).toBe(404);
    } finally {
      await http.stop();
    }
  });
});
