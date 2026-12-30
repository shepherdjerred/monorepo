import { tmpdir } from "node:os";
import path from "node:path";
import { CONSOLES } from "@shepherdjerred/ops-model/surfaces/console-telemetry-catalog.ts";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createInMemoryManualLinkRepository } from "#infrastructure/db.ts";
import { extractTailscaleHostsFromK8sResources } from "#infrastructure/k8s-discovery.ts";
import { createGolinkMetrics } from "#infrastructure/telemetry.ts";
import {
  AuditHistoryResponseSchema,
  LinkItemSchema,
  LinksDirectoryResponseSchema,
  type GolinkChangeEvent,
} from "#shared/contract.ts";
import { createGolinkServer } from "./app.ts";
import { GolinkChangeBus, golinkChangeStream } from "./change-bus.ts";
import { golinkRouter } from "./trpc-router.ts";

const TAILNET = "tailnet-1a49.ts.net";
const TrpcResultSchema = z.object({ result: z.object({ data: z.unknown() }) });
/** The Tailscale sidecar proxies from loopback inside the Pod. */
const VIA_SIDECAR = { peerAddress: "127.0.0.1" };

function createTestHarness(options?: {
  readonly dynamicAliasesEnabled?: boolean;
  readonly writesEnabled?: boolean;
  readonly healthy?: boolean;
  readonly clientRoot?: string;
  readonly changes?: GolinkChangeBus;
}) {
  let healthy = options?.healthy ?? true;
  const changes = options?.changes ?? new GolinkChangeBus();
  const repo = createInMemoryManualLinkRepository({
    initial: [
      {
        short: "ha",
        targetUrl: "https://homeassistant.tailnet-1a49.ts.net/lovelace",
        createdBy: "seed",
      },
    ],
    healthy: () => healthy,
  });
  const metrics = createGolinkMetrics();
  const { app } = createGolinkServer({
    repo,
    getIngressHosts: () => [`grafana.${TAILNET}`, `temporal-ui.${TAILNET}`],
    platformSites: [
      {
        short: "wiki",
        targetUrl: "https://wiki.sjer.red/",
        detail: "Static site (wiki.sjer.red)",
      },
      {
        short: "grafana",
        targetUrl: "https://grafana.sjer.red/",
        detail: "Public service (prometheus/grafana)",
      },
    ],
    tailnetDomain: TAILNET,
    dynamicAliasesEnabled: () =>
      Promise.resolve(options?.dynamicAliasesEnabled ?? true),
    writesEnabled: () => Promise.resolve(options?.writesEnabled ?? true),
    metrics,
    changes,
    ...(options?.clientRoot === undefined
      ? {}
      : { clientRoot: options.clientRoot }),
  });

  return {
    app,
    repo,
    changes,
    setHealthy: (next: boolean) => {
      healthy = next;
    },
  };
}

describe("createGolinkApp HTTP routes", () => {
  it("serves /healthz and /readyz reflecting database readiness", async () => {
    const { app, setHealthy } = createTestHarness();

    const health = await app.request("http://go.local/healthz");
    expect(health.status).toBe(200);
    expect(await health.text()).toBe("ok");

    const readyOk = await app.request("http://go.local/readyz");
    expect(readyOk.status).toBe(200);
    expect(await readyOk.text()).toBe("ready");

    setHealthy(false);
    const readyDown = await app.request("http://go.local/readyz");
    expect(readyDown.status).toBe(503);
    expect(await readyDown.text()).toBe("not ready");
  });

  it("returns directory catalog and viewer identity from Tailscale headers", async () => {
    const { app } = createTestHarness();

    const response = await app.request(
      "http://go.local/api/links",
      {
        headers: {
          "Tailscale-User-Login": "jerred@sjer.red",
          "Tailscale-User-Name": "Jerred Shepherd",
        },
      },
      VIA_SIDECAR,
    );
    expect(response.status).toBe(200);
    const body = LinksDirectoryResponseSchema.parse(await response.json());

    expect(body.viewer).toEqual({
      login: "jerred@sjer.red",
      displayName: "Jerred Shepherd",
    });
    expect(body.dynamicAliasesEnabled).toBe(true);
    expect(body.writesEnabled).toBe(true);
    expect(body.shortcuts.length).toBeGreaterThan(0);

    const shorts = new Map(body.links.map((item) => [item.short, item]));
    expect(shorts.get("ha")?.kind).toBe("manual");
    expect(shorts.get("grafana")?.kind).toBe("ingress");
    expect(shorts.get("grafana")?.targetUrl).toBe(
      "https://grafana.tailnet-1a49.ts.net/",
    );
    expect(shorts.get("temporal")?.kind).toBe("alias");
    expect(shorts.get("wiki")?.kind).toBe("site");
  });

  it("validates, upserts, exports, and deletes manual links while enforcing writesEnabled", async () => {
    const readOnly = createTestHarness({ writesEnabled: false });
    const forbiddenCreate = await readOnly.app.request(
      "http://go.local/api/links",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          short: "docs",
          targetUrl: "https://wiki.sjer.red/",
        }),
      },
    );
    expect(forbiddenCreate.status).toBe(403);

    const forbiddenDelete = await readOnly.app.request(
      "http://go.local/api/links/ha",
      { method: "DELETE" },
    );
    expect(forbiddenDelete.status).toBe(403);

    const { app } = createTestHarness({ writesEnabled: true });

    const invalidScheme = await app.request("http://go.local/api/links", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        short: "bad",
        targetUrl: ["javascript", "alert(1)"].join(":"),
      }),
    });
    expect(invalidScheme.status).toBe(400);

    const reservedSlug = await app.request("http://go.local/api/links", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        short: "metrics",
        targetUrl: "https://example.com/",
      }),
    });
    expect(reservedSlug.status).toBe(400);

    const createShadowing = await app.request(
      "http://go.local/api/links",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Tailscale-User-Login": "jerred@sjer.red",
        },
        body: JSON.stringify({
          short: "Grafana",
          targetUrl: "https://grafana.tailnet-1a49.ts.net/d/homelab",
        }),
      },
      VIA_SIDECAR,
    );
    expect(createShadowing.status).toBe(200);
    const createdItem = LinkItemSchema.parse(await createShadowing.json());
    expect(createdItem.short).toBe("grafana");
    expect(createdItem.createdBy).toBe("jerred@sjer.red");
    expect(createdItem.shadows?.kind).toBe("ingress");

    const exported = await app.request("http://go.local/.export");
    expect(exported.status).toBe(200);
    const exportedBody = await exported.text();
    const exportLines = exportedBody
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(exportLines).toHaveLength(2);
    expect(exportLines[0]).toMatchObject({
      Short: "grafana",
      Long: "https://grafana.tailnet-1a49.ts.net/d/homelab",
      Owner: "jerred@sjer.red",
    });

    const deleted = await app.request("http://go.local/api/links/grafana", {
      method: "DELETE",
    });
    expect(deleted.status).toBe(200);
    expect(await deleted.json()).toEqual({ deleted: true });
  });

  it("redirects matched slugs with 302 + Cache-Control: no-store, tracks manual clicks, and exposes Prometheus metrics", async () => {
    const { app, repo } = createTestHarness();

    const manualRedirect = await app.request(
      "http://go.local/ha/overview?room=office",
    );
    expect(manualRedirect.status).toBe(302);
    expect(manualRedirect.headers.get("Location")).toBe(
      "https://homeassistant.tailnet-1a49.ts.net/lovelace/overview?room=office",
    );
    expect(manualRedirect.headers.get("Cache-Control")).toBe("no-store");

    await Bun.sleep(10);
    const updatedHa = await repo.findByShort("ha");
    expect(updatedHa?.clicks).toBe(1);
    expect(updatedHa?.lastClickedAt).not.toBeNull();

    const shortcutRedirect = await app.request("http://go.local/pr/4782");
    expect(shortcutRedirect.status).toBe(302);
    expect(shortcutRedirect.headers.get("Location")).toBe(
      "https://github.com/shepherdjerred/monorepo/pull/4782",
    );

    const upsertUnicode = await app.request("http://go.local/api/links", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        short: "unicode",
        targetUrl: "https://例え.jp/日本語",
      }),
    });
    expect(upsertUnicode.status).toBe(200);

    const unicodeRedirect = await app.request("http://go.local/unicode");
    expect(unicodeRedirect.status).toBe(302);
    expect(unicodeRedirect.headers.get("Location")).toBe(
      "https://xn--r8jz45g.jp/%E6%97%A5%E6%9C%AC%E8%AA%9E",
    );

    const metricsRes = await app.request("http://go.local/metrics");
    expect(metricsRes.status).toBe(200);
    const metricsText = await metricsRes.text();
    expect(metricsText).toContain(
      'golink_redirects_total{kind="manual",service="golink"} 2',
    );
    expect(metricsText).toContain(
      'golink_redirects_total{kind="shortcut",service="golink"} 1',
    );
    expect(metricsText).toContain("golink_links_configured");
  });
});

describe("createGolinkApp client shell", () => {
  it("serves SPA index.html with 404 for browser misses and JSON 404 for API/CLI misses", async () => {
    const clientRoot = path.join(
      tmpdir(),
      `golink-client-test-${crypto.randomUUID()}`,
    );
    await Bun.write(
      path.join(clientRoot, "index.html"),
      '<!doctype html><html><head><meta name="console-release" content="__CONSOLE_RELEASE__" /></head><body><div id="root"></div><script type="module" src="/assets/app-123.js"></script></body></html>',
      { createPath: true },
    );
    await Bun.write(
      path.join(clientRoot, "assets/app-123.js"),
      "console.warn('bundle');",
      { createPath: true },
    );

    const { app } = createTestHarness({ clientRoot });

    const rootPage = await app.request("http://go.local/");
    expect(rootPage.status).toBe(200);
    expect(await rootPage.text()).toContain('<div id="root"></div>');

    const asset = await app.request("http://go.local/assets/app-123.js");
    expect(asset.status).toBe(200);
    expect(asset.headers.get("Cache-Control")).toContain("immutable");

    const browserMiss = await app.request("http://go.local/new-slug", {
      headers: { Accept: "text/html,application/xhtml+xml" },
    });
    expect(browserMiss.status).toBe(404);
    const html = await browserMiss.text();
    expect(html).toContain('<div id="root"></div>');
    expect(html).toContain(
      `name="console-release" content="${Bun.env["VERSION"] ?? "dev"}"`,
    );

    const jsonMiss = await app.request("http://go.local/new-slug", {
      headers: { Accept: "application/json" },
    });
    expect(jsonMiss.status).toBe(404);
    expect(await jsonMiss.json()).toEqual({
      error: "Link not found",
      short: "new-slug",
    });
  });
});

async function trpcBody(response: Response): Promise<unknown> {
  const body: unknown = await response.json();
  return TrpcResultSchema.parse(body).result.data;
}

describe("Go link on the console server kit", () => {
  it("ignores spoofed Tailscale headers that did not come through the sidecar", async () => {
    const { app } = createTestHarness();
    const spoofed = await app.request(
      "http://go.local/api/links",
      { headers: { "Tailscale-User-Login": "mallory@example.com" } },
      { peerAddress: "10.42.0.7" },
    );
    const body = LinksDirectoryResponseSchema.parse(await spoofed.json());
    expect(body.viewer).toEqual({ login: null, displayName: null });

    const created = await app.request(
      "http://go.local/api/links",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Tailscale-User-Login": "mallory@example.com",
        },
        body: JSON.stringify({
          short: "spoof",
          targetUrl: "https://e.example/",
        }),
      },
      { peerAddress: "10.42.0.7" },
    );
    expect(LinkItemSchema.parse(await created.json()).createdBy).toBe("manual");
  });

  it("serves the directory, upsert and delete as tRPC procedures beside REST", async () => {
    const { app, repo } = createTestHarness();
    const list = await app.request(
      "http://go.local/trpc/links.list",
      { headers: { "Tailscale-User-Login": "jerred@sjer.red" } },
      VIA_SIDECAR,
    );
    const directory = LinksDirectoryResponseSchema.parse(await trpcBody(list));
    expect(directory.viewer.login).toBe("jerred@sjer.red");
    expect(directory.links.some((item) => item.short === "ha")).toBe(true);

    const upsert = await app.request(
      "http://go.local/trpc/links.upsert",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Tailscale-User-Login": "jerred@sjer.red",
        },
        body: JSON.stringify({
          short: " Docs ",
          targetUrl: "https://d.example/",
        }),
      },
      VIA_SIDECAR,
    );
    const item = LinkItemSchema.parse(await trpcBody(upsert));
    expect([item.short, item.createdBy]).toEqual(["docs", "jerred@sjer.red"]);

    const invalid = await app.request("http://go.local/trpc/links.upsert", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        short: "metrics",
        targetUrl: ["javascript", "alert(1)"].join(":"),
      }),
    });
    expect(invalid.status).toBe(400);

    const deleted = await app.request("http://go.local/trpc/links.delete", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ short: "docs" }),
    });
    expect(await trpcBody(deleted)).toEqual({ deleted: true });
    expect(await repo.findByShort("docs")).toBeNull();
  });

  it("refuses tRPC writes while writes are disabled", async () => {
    const { app } = createTestHarness({ writesEnabled: false });
    const response = await app.request("http://go.local/trpc/links.delete", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ short: "ha" }),
    });
    expect(response.status).toBe(403);
  });

  it("labels request metrics by route so REST callers can be counted", async () => {
    const { app } = createTestHarness();
    await app.request("http://go.local/api/links");
    await app.request("http://go.local/ha");
    const metricsRes = await app.request("http://go.local/metrics");
    const text = await metricsRes.text();
    expect(text).toContain(
      'golink_http_request_duration_seconds_count{service="golink",method="GET",route="/api/links",status="200"} 1',
    );
    expect(text).toContain(
      'golink_http_request_duration_seconds_count{service="golink",method="GET",route="/:short",status="302"} 1',
    );
    expect(text).toContain("golink_process_cpu_seconds_total");
  });

  it("never redirects the reserved tRPC path", async () => {
    const { app } = createTestHarness();
    const response = await app.request("http://go.local/trpc", {
      headers: { Accept: "application/json" },
    });
    expect(response.status).not.toBe(302);
  });
});

describe("audit history and live SSE updates", () => {
  it("serves cursor-paginated audit history over REST and tRPC and publishes live change events on committed writes", async () => {
    const { app, changes } = createTestHarness({ writesEnabled: true });
    const received: GolinkChangeEvent[] = [];
    const unsubscribe = changes.subscribe((event) => {
      received.push(event);
    });

    // REST upsert
    const createRes = await app.request(
      "http://go.local/api/links",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Tailscale-User-Login": "jerred@sjer.red",
        },
        body: JSON.stringify({
          short: "docs",
          targetUrl: "https://wiki.sjer.red/v1",
        }),
      },
      VIA_SIDECAR,
    );
    expect(createRes.status).toBe(200);

    // tRPC upsert
    const updateRes = await app.request(
      "http://go.local/trpc/links.upsert",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Tailscale-User-Login": "alice@sjer.red",
        },
        body: JSON.stringify({
          short: "docs",
          targetUrl: "https://wiki.sjer.red/v2",
        }),
      },
      VIA_SIDECAR,
    );
    expect(updateRes.status).toBe(200);

    // No-op delete does not publish a change event or audit entry
    const noopDelete = await app.request(
      "http://go.local/trpc/links.delete",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Tailscale-User-Login": "alice@sjer.red",
        },
        body: JSON.stringify({ short: "nonexistent" }),
      },
      VIA_SIDECAR,
    );
    expect(noopDelete.status).toBe(200);

    // Committed delete publishes a change event
    const deleteRes = await app.request(
      "http://go.local/api/links/docs",
      {
        method: "DELETE",
        headers: { "Tailscale-User-Login": "bob@sjer.red" },
      },
      VIA_SIDECAR,
    );
    expect(deleteRes.status).toBe(200);

    unsubscribe();

    expect(received.map((e) => [e.sequence, e.kind, e.short, e.actor])).toEqual(
      [
        [1, "upsert", "docs", "jerred@sjer.red"],
        [2, "upsert", "docs", "alice@sjer.red"],
        [3, "delete", "docs", "bob@sjer.red"],
      ],
    );

    // REST history pagination with ?cursor= and ?before= alias
    const restPage1Res = await app.request(
      "http://go.local/api/links/history?short=docs&limit=2",
    );
    expect(restPage1Res.status).toBe(200);
    const restPage1 = AuditHistoryResponseSchema.parse(
      await restPage1Res.json(),
    );
    expect(restPage1.events.map((e) => e.action)).toEqual([
      "deleted",
      "updated",
    ]);
    expect(restPage1.nextCursor).toBeTypeOf("number");

    const restPage2Res = await app.request(
      `http://go.local/api/links/history?short=docs&limit=2&cursor=${String(restPage1.nextCursor)}`,
    );
    expect(restPage2Res.status).toBe(200);
    const restPage2 = AuditHistoryResponseSchema.parse(
      await restPage2Res.json(),
    );
    expect(restPage2.events.map((e) => e.action)).toEqual(["created"]);
    expect(restPage2.nextCursor).toBeNull();

    const bothCursorAndBefore = await app.request(
      "http://go.local/api/links/history?cursor=2&before=2",
    );
    expect(bothCursorAndBefore.status).toBe(400);

    // tRPC links.history pagination
    const trpcHistoryRes = await app.request(
      `http://go.local/trpc/links.history?input=${encodeURIComponent(JSON.stringify({ short: "docs", limit: 2 }))}`,
    );
    expect(trpcHistoryRes.status).toBe(200);
    const trpcHistoryBody = TrpcResultSchema.parse(await trpcHistoryRes.json());
    const trpcHistory = AuditHistoryResponseSchema.parse(
      trpcHistoryBody.result.data,
    );
    expect(trpcHistory.events.map((e) => e.action)).toEqual([
      "deleted",
      "updated",
    ]);
    expect(trpcHistory.nextCursor).toBe(restPage1.nextCursor);
  });

  it("does not publish live change events when writes are disabled", async () => {
    const { app, changes } = createTestHarness({ writesEnabled: false });
    const received: GolinkChangeEvent[] = [];
    changes.subscribe((event) => {
      received.push(event);
    });

    const refused = await app.request("http://go.local/trpc/links.upsert", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        short: "docs",
        targetUrl: "https://wiki.sjer.red/",
      }),
    });
    expect(refused.status).toBe(403);
    expect(received).toHaveLength(0);
  });

  it("gates /trpc/events.changes with HTTP 401 for anonymous callers and streams SSE for authenticated viewers", async () => {
    const { app, changes } = createTestHarness();

    // Anonymous caller (no Tailscale headers) gets 401 before any SSE stream opens.
    const anonRes = await app.request("http://go.local/trpc/events.changes", {
      headers: { Accept: "text/event-stream" },
    });
    expect(anonRes.status).toBe(401);
    expect(anonRes.headers.get("content-type")).toContain("application/json");

    // Forged Tailscale header from an untrusted non-loopback peer also gets 401.
    const untrustedRes = await app.request(
      "http://go.local/trpc/events.changes",
      {
        headers: {
          Accept: "text/event-stream",
          "Tailscale-User-Login": "spoofed@example.com",
        },
      },
      { peerAddress: "10.0.0.99" },
    );
    expect(untrustedRes.status).toBe(401);

    // Authenticated Tailscale viewer via loopback sidecar gets 200 text/event-stream.
    const controller = new AbortController();
    const authedRes = await app.request(
      "http://go.local/trpc/events.changes",
      {
        headers: {
          Accept: "text/event-stream",
          "Tailscale-User-Login": "jerred@sjer.red",
        },
        signal: controller.signal,
      },
      VIA_SIDECAR,
    );
    expect(authedRes.status).toBe(200);
    expect(authedRes.headers.get("content-type")).toContain(
      "text/event-stream",
    );

    const reader = authedRes.body?.getReader();
    expect(reader).toBeDefined();
    if (reader !== undefined) {
      const decoder = new TextDecoder();
      let buffer = "";
      changes.publish({
        kind: "upsert",
        short: "live-test",
        actor: "jerred@sjer.red",
        occurredAt: "2026-12-30T00:00:00.000Z",
      });
      while (!buffer.includes("live-test")) {
        const chunk = await reader.read();
        if (chunk.done) break;
        buffer += decoder.decode(chunk.value, { stream: true });
      }
      expect(buffer).toContain("live-test");
      controller.abort();
      await reader.cancel();
    }
  });
});

describe("GolinkChangeBus and golinkChangeStream", () => {
  it("fans out monotonic events to multiple listeners and honors unsubscribe", () => {
    const bus = new GolinkChangeBus();
    const first: GolinkChangeEvent[] = [];
    const second: GolinkChangeEvent[] = [];

    const unsubFirst = bus.subscribe((event) => {
      first.push(event);
    });
    const unsubSecond = bus.subscribe((event) => {
      second.push(event);
    });

    const e1 = bus.publish({
      kind: "upsert",
      short: "a",
      actor: "u1",
      occurredAt: "2026-12-30T00:00:00.000Z",
    });
    unsubFirst();
    const e2 = bus.publish({
      kind: "delete",
      short: "a",
      actor: "u2",
      occurredAt: "2026-12-30T00:01:00.000Z",
    });
    unsubSecond();

    expect(e1.sequence).toBe(1);
    expect(e2.sequence).toBe(2);
    expect(first).toEqual([e1]);
    expect(second).toEqual([e1, e2]);
  });

  it("streams buffered and live events in order and stops cleanly on abort", async () => {
    const bus = new GolinkChangeBus();
    const controller = new AbortController();
    const stream = golinkChangeStream(bus, controller.signal);

    const firstNext = stream.next();
    bus.publish({
      kind: "upsert",
      short: "one",
      actor: "u1",
      occurredAt: "2026-12-30T00:00:00.000Z",
    });
    bus.publish({
      kind: "delete",
      short: "one",
      actor: "u1",
      occurredAt: "2026-12-30T00:01:00.000Z",
    });

    const r1 = await firstNext;
    expect(r1.done).toBe(false);
    expect(r1.value).toMatchObject({
      sequence: 1,
      short: "one",
      kind: "upsert",
    });

    const r2 = await stream.next();
    expect(r2.done).toBe(false);
    expect(r2.value).toMatchObject({
      sequence: 2,
      short: "one",
      kind: "delete",
    });

    const pending = stream.next();
    controller.abort();
    const r3 = await pending;
    expect(r3.done).toBe(true);
  });
});

describe("extractTailscaleHostsFromK8sResources", () => {
  it("extracts Tailscale Ingress and LoadBalancer Service hostnames", () => {
    const ingresses = {
      items: [
        {
          spec: { ingressClassName: "tailscale" },
          status: {
            loadBalancer: {
              ingress: [{ hostname: "grafana.tailnet-1a49.ts.net" }],
            },
          },
        },
        {
          spec: {
            ingressClassName: "tailscale",
            tls: [{ hosts: ["argocd.tailnet-1a49.ts.net"] }],
          },
        },
        {
          spec: { ingressClassName: "cloudflare" },
          status: {
            loadBalancer: {
              ingress: [{ hostname: "ignored.sjer.red" }],
            },
          },
        },
      ],
    };

    const services = {
      items: [
        {
          metadata: {
            annotations: { "tailscale.com/hostname": "woodpecker-grpc" },
          },
          spec: { loadBalancerClass: "tailscale" },
        },
        {
          spec: { loadBalancerClass: "other" },
          status: {
            loadBalancer: { ingress: [{ hostname: "ignored-lb" }] },
          },
        },
      ],
    };

    expect(extractTailscaleHostsFromK8sResources(ingresses, services)).toEqual([
      "argocd.tailnet-1a49.ts.net",
      "grafana.tailnet-1a49.ts.net",
      "woodpecker-grpc",
    ]);
  });

  it("lists every Go link tRPC procedure in the console telemetry catalog", () => {
    const entry = CONSOLES.find(({ id }) => id === "golink");
    expect(
      [...(entry?.procedures ?? [])].toSorted(),
      "Update the golink entry in packages/ops-model/src/surfaces/console-telemetry-catalog.ts",
    ).toEqual(Object.keys(golinkRouter._def.procedures).toSorted());
  });
});
