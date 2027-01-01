import { createConsoleClient } from "@shepherdjerred/console-server/caller";
import { afterEach, describe, expect, test, vi } from "vitest";
import { z } from "zod";
import { DECLARED_FEEDS } from "@shepherdjerred/feeds/catalog/catalog.ts";
import type { AppRouter } from "@shepherdjerred/feeds/trpc-contract";
import {
  PollRunSummarySchema,
  SummaryResponseSchema,
} from "./shared/contract.ts";
import {
  CONSOLE_SERVER_IDLE_TIMEOUT_SECONDS,
  READER_SERVER_IDLE_TIMEOUT_SECONDS,
  startServer,
  type FeedsServer,
} from "./server.ts";
import { createCatalogTestRepository } from "./server/test-catalog-repository.ts";
import type { FeedsRepository } from "./server/types.ts";

const SubscriptionsBodySchema = z.object({
  subscriptions: z.array(z.object({ id: z.string() })),
});

const activeServers: FeedsServer[] = [];

/** The code catalog in memory; PostgreSQL behaviour is covered by the store contract. */
function memoryStore(): FeedsRepository {
  return createCatalogTestRepository();
}

afterEach(async () => {
  while (activeServers.length > 0) {
    const server = activeServers.pop();
    if (server !== undefined) {
      await server.stop(true);
    }
  }
});

async function bootDualListenerServer(): Promise<FeedsServer> {
  const server = await startServer(0, "127.0.0.1", {
    env: {
      FEEDS_READER_PORT: "0",
      FEEDS_PUBLIC_ORIGIN: "https://feeds.tailnet-1a49.ts.net",
      FEEDS_TRUSTED_PROXIES: "127.0.0.1",
      FEEDS_OPERATOR_LOGINS: "shepherdjerred@gmail.com",
      FEEDS_MACHINE_TOKEN: "machine-secret-token",
      FEEDS_ASSISTANT_TOKEN: "assistant-secret-token",
      FEEDS_READER_USER: "sjerred",
      FEEDS_READER_PASSWORD: "reader-secret-password",
      FEEDS_WRITE_TOKEN_SECRET: "write-token-secret",
      FEATURE_FLAGS_MODE: "disabled",
    },
    shouldRefresh: async () => false,
    store: memoryStore(),
  });
  activeServers.push(server);
  return server;
}

describe("feeds dual-listener isolation and end-to-end HTTP surfaces", () => {
  test("isolates public reader port from console UI, metrics, v1 API, and internal refresh", async () => {
    const server = await bootDualListenerServer();
    expect(server.readerPort).toBeDefined();
    const readerOrigin = `http://127.0.0.1:${String(server.readerPort)}`;
    const consoleOrigin = `http://127.0.0.1:${String(server.port)}`;

    // Reader port serves /healthz and /api/greader.php/* only
    const readerHealth = await fetch(`${readerOrigin}/healthz`);
    expect(readerHealth.status).toBe(200);
    expect(await readerHealth.text()).toBe("ok");

    for (const forbiddenPath of [
      "/",
      "/metrics",
      "/api/v1/summary",
      "/api/v1/entries",
      "/api/v1/feeds",
    ]) {
      const res = await fetch(`${readerOrigin}${forbiddenPath}`, {
        headers: {
          "tailscale-user-login": "shepherdjerred@gmail.com",
          authorization: "Bearer machine-secret-token",
        },
      });
      expect(res.status, forbiddenPath).toBe(404);
    }

    const readerInternalRefresh = await fetch(
      `${readerOrigin}/internal/refresh`,
      {
        method: "POST",
        headers: { authorization: "Bearer machine-secret-token" },
      },
    );
    expect(readerInternalRefresh.status).toBe(404);

    // Reader port authenticates NetNewsWire ClientLogin and lists seeded catalog feeds
    const loginRes = await fetch(
      `${readerOrigin}/api/greader.php/accounts/ClientLogin`,
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: "Email=sjerred&Passwd=reader-secret-password",
      },
    );
    expect(loginRes.status).toBe(200);
    const loginBody = await loginRes.text();
    const authToken = loginBody
      .split("\n")
      .find((line) => line.startsWith("Auth="))
      ?.slice(5);
    expect(authToken).toMatch(/^[0-9a-f]{64}$/u);

    const subsRes = await fetch(
      `${readerOrigin}/api/greader.php/reader/api/0/subscription/list?output=json`,
      {
        headers: { authorization: `GoogleLogin auth=${String(authToken)}` },
      },
    );
    expect(subsRes.status).toBe(200);
    const subsJson = SubscriptionsBodySchema.parse(await subsRes.json());
    expect(subsJson.subscriptions).toHaveLength(DECLARED_FEEDS.length);

    // Console port enforces Tailscale operator login and CSRF Origin on /api/v1/*
    const unauthSummary = await fetch(`${consoleOrigin}/api/v1/summary`);
    expect(unauthSummary.status).toBe(403);

    const summaryRes = await fetch(`${consoleOrigin}/api/v1/summary`, {
      headers: { "tailscale-user-login": "shepherdjerred@gmail.com" },
    });
    expect(summaryRes.status).toBe(200);
    const summary = SummaryResponseSchema.parse(await summaryRes.json());
    expect(summary.stats.codeFeeds).toBe(DECLARED_FEEDS.length);
    expect(summary.stats.userFeeds).toBe(0);

    // Cross-origin POST is rejected even with valid Tailscale login
    const badOriginPost = await fetch(`${consoleOrigin}/api/v1/refresh`, {
      method: "POST",
      headers: {
        "tailscale-user-login": "shepherdjerred@gmail.com",
        origin: "https://evil.example.com",
      },
    });
    expect(badOriginPost.status).toBe(403);

    // Machine Bearer token triggers /internal/refresh on console port
    const badMachine = await fetch(`${consoleOrigin}/internal/refresh`, {
      method: "POST",
      headers: { authorization: "Bearer wrong-token" },
    });
    expect(badMachine.status).toBe(401);

    const okMachine = await fetch(`${consoleOrigin}/internal/refresh`, {
      method: "POST",
      headers: { authorization: "Bearer machine-secret-token" },
    });
    expect(okMachine.status).toBe(200);
    const pollSummary = PollRunSummarySchema.parse(await okMachine.json());
    expect(pollSummary.skippedByFlag).toBe(true);

    // Metrics endpoint renders request and subscription counters across both surfaces
    const metricsRes = await fetch(`${consoleOrigin}/metrics`);
    expect(metricsRes.status).toBe(200);
    const metricsText = await metricsRes.text();
    expect(metricsText).toContain(
      `feeds_subscriptions_total{source="code"} ${String(DECLARED_FEEDS.length)}`,
    );
    expect(metricsText).toContain(
      'surface="reader",route="greader_login",status="200"',
    );
    expect(metricsText).toContain(
      'surface="console",route="internal_refresh",status="200"',
    );
    expect(metricsText).toContain("feeds_http_request_duration_seconds_count");
  });

  test("serves typed tRPC procedures beside REST with strict viewer/machine isolation and /readyz", async () => {
    const server = await bootDualListenerServer();
    const consoleOrigin = `http://127.0.0.1:${String(server.port)}`;
    const readerOrigin = `http://127.0.0.1:${String(server.readerPort)}`;

    const readyRes = await fetch(`${consoleOrigin}/readyz`);
    expect(readyRes.status).toBe(200);
    expect(await readyRes.text()).toBe("ready");

    // Reader port never exposes /trpc or /readyz.
    const readerTrpc = await fetch(`${readerOrigin}/trpc/summary.get`, {
      headers: { "tailscale-user-login": "shepherdjerred@gmail.com" },
    });
    expect(readerTrpc.status).toBe(404);

    // Typed machine caller invokes internal.refresh over tRPC.
    const machineClient = createConsoleClient<AppRouter>({
      url: consoleOrigin,
      token: "machine-secret-token",
    });
    const refreshSummary = await machineClient.internal.refresh.mutate();
    expect(refreshSummary.skippedByFlag).toBe(true);

    // Machine token cannot invoke viewer procedures.
    await expect(machineClient.summary.get.query()).rejects.toThrow(
      /Tailscale identity required/u,
    );

    // Wrong machine token is rejected on tRPC internal.refresh.
    const badMachineClient = createConsoleClient<AppRouter>({
      url: consoleOrigin,
      token: "wrong-token",
    });
    await expect(badMachineClient.internal.refresh.mutate()).rejects.toThrow(
      /invalid machine credential/u,
    );

    // Viewer calls summary.get and entries.list via tRPC with Tailscale header.
    const viewerClient = createConsoleClient<AppRouter>({
      url: consoleOrigin,
      fetch: (input, init) => {
        const headers = new Headers(init?.headers);
        headers.set("tailscale-user-login", "shepherdjerred@gmail.com");
        headers.set("origin", "https://feeds.tailnet-1a49.ts.net");
        return fetch(input, { ...init, headers });
      },
    });
    const summary = await viewerClient.summary.get.query();
    expect(summary.stats.codeFeeds).toBe(DECLARED_FEEDS.length);

    const entries = await viewerClient.entries.list.query({
      view: "unread",
      cursor: null,
      direction: "forward",
    });
    expect(entries.items).toEqual([]);

    const manualRefresh = await viewerClient.refresh.run.mutate();
    expect(manualRefresh.skippedByFlag).toBe(true);

    // Viewer cannot call machine-only internal.refresh.
    await expect(viewerClient.internal.refresh.mutate()).rejects.toThrow(
      /Machine credential required/u,
    );

    // Cross-origin tRPC mutation is rejected with FORBIDDEN.
    const crossOriginClient = createConsoleClient<AppRouter>({
      url: consoleOrigin,
      fetch: (input, init) => {
        const headers = new Headers(init?.headers);
        headers.set("tailscale-user-login", "shepherdjerred@gmail.com");
        headers.set("origin", "https://evil.example.com");
        return fetch(input, { ...init, headers });
      },
    });
    await expect(crossOriginClient.refresh.run.mutate()).rejects.toThrow(
      /same-origin browser request required/u,
    );

    const metricsRes = await fetch(`${consoleOrigin}/metrics`);
    const metricsText = await metricsRes.text();
    expect(metricsText).toContain(
      'surface="console",route="trpc",status="200"',
    );
    expect(metricsText).toContain('route="/trpc/*"');
  });

  test("configures Bun.serve idleTimeout for console refresh and public reader listeners", async () => {
    const serveSpy = vi.spyOn(Bun, "serve");
    try {
      await bootDualListenerServer();
      expect(CONSOLE_SERVER_IDLE_TIMEOUT_SECONDS).toBe(255);
      expect(READER_SERVER_IDLE_TIMEOUT_SECONDS).toBe(60);
      expect(serveSpy).toHaveBeenCalledTimes(2);
      expect(serveSpy.mock.calls[0]?.[0]).toEqual(
        expect.objectContaining({
          idleTimeout: CONSOLE_SERVER_IDLE_TIMEOUT_SECONDS,
        }),
      );
      expect(serveSpy.mock.calls[1]?.[0]).toEqual(
        expect.objectContaining({
          idleTimeout: READER_SERVER_IDLE_TIMEOUT_SECONDS,
        }),
      );
    } finally {
      serveSpy.mockRestore();
    }
  });
});

function baseConsoleEnv(
  overrides: Record<string, string | undefined>,
): NodeJS.ProcessEnv {
  return {
    FEEDS_PUBLIC_ORIGIN: "https://feeds.tailnet-1a49.ts.net",
    FEEDS_TRUSTED_PROXIES: "127.0.0.1",
    FEEDS_OPERATOR_LOGINS: "shepherdjerred@gmail.com",
    FEEDS_MACHINE_TOKEN: "machine-secret-token",
    ...overrides,
  };
}

async function bootFlaggedConsoleServer(
  overrides: Record<string, string | undefined>,
): Promise<{ server: FeedsServer; getFetchCalls: () => number }> {
  let fetchCalls = 0;
  const server = await startServer(0, "127.0.0.1", {
    env: baseConsoleEnv(overrides),
    store: memoryStore(),
    fetchFeed: (url) => {
      fetchCalls += 1;
      return Promise.resolve({
        status: 304,
        finalUrl: url,
        headers: new Headers(),
        body: "",
      });
    },
  });
  activeServers.push(server);
  return { server, getFetchCalls: () => fetchCalls };
}

async function postInternalRefresh(port: number): Promise<Response> {
  return fetch(`http://127.0.0.1:${String(port)}/internal/refresh`, {
    method: "POST",
    headers: { authorization: "Bearer machine-secret-token" },
  });
}

describe("Iris's limited token", () => {
  test("lets Iris's token read and mark entries, and nothing else", async () => {
    const server = await bootDualListenerServer();
    const origin = `http://127.0.0.1:${String(server.port)}`;
    const call = async (path: string, body?: unknown) => {
      const response = await fetch(`${origin}${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          authorization: "Bearer assistant-secret-token",
          "content-type": "application/json",
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return response.status;
    };

    expect(await call("/trpc/summary.get")).toBe(200);
    expect(await call("/trpc/feeds.list")).toBe(200);
    expect(
      await call("/trpc/entries.updateState", { ids: [1], isRead: true }),
    ).toBe(200);

    expect(await call("/trpc/feeds.delete", { id: 1 })).toBe(401);
    expect(await call("/trpc/retention.run", {})).toBe(401);
    expect(await call("/trpc/internal.refresh", {})).toBe(403);
    expect(await call("/internal/refresh", {})).toBe(401);
    expect(await call("/internal/retention", {})).toBe(401);
    expect(await call("/api/v1/summary")).toBe(403);
  });
});

describe("feeds storage", () => {
  test("refuses to start without DATABASE_URL", async () => {
    await expect(
      startServer(0, "127.0.0.1", {
        env: baseConsoleEnv({ FEATURE_FLAGS_MODE: "disabled" }),
      }),
    ).rejects.toThrow("DATABASE_URL is required");
  });
});

describe("feeds-refresh-enabled feature-flag evaluation", () => {
  test("skips polling when feeds-refresh-enabled resolves to explicit false", async () => {
    const { server, getFetchCalls } = await bootFlaggedConsoleServer({
      FEATURE_FLAGS_MODE: "static",
      FEATURE_FLAGS_STATIC_OVERRIDES: JSON.stringify({
        "feeds-refresh-enabled": false,
      }),
    });

    const res = await postInternalRefresh(server.port);
    expect(res.status).toBe(200);
    const summary = PollRunSummarySchema.parse(await res.json());
    expect(summary.skippedByFlag).toBe(true);
    expect(getFetchCalls()).toBe(0);
  });

  test("polls all catalog feeds when feeds-refresh-enabled resolves to true", async () => {
    const { server, getFetchCalls } = await bootFlaggedConsoleServer({
      FEATURE_FLAGS_MODE: "static",
      FEATURE_FLAGS_STATIC_OVERRIDES: JSON.stringify({
        "feeds-refresh-enabled": true,
      }),
    });

    const res = await postInternalRefresh(server.port);
    expect(res.status).toBe(200);
    const summary = PollRunSummarySchema.parse(await res.json());
    expect(summary.skippedByFlag).toBe(false);
    expect(summary.notModified).toBe(DECLARED_FEEDS.length);
    expect(getFetchCalls()).toBe(DECLARED_FEEDS.length);
  });

  test("falls back to default true when the flags service is unreachable", async () => {
    const { server, getFetchCalls } = await bootFlaggedConsoleServer({
      FEATURE_FLAGS_MODE: "flags",
      FLAGS_URL: "http://127.0.0.1:1",
      FLAGS_DEPLOYMENT: "feeds/prod",
    });

    const res = await postInternalRefresh(server.port);
    expect(res.status).toBe(200);
    const summary = PollRunSummarySchema.parse(await res.json());
    expect(summary.skippedByFlag).toBe(false);
    expect(getFetchCalls()).toBe(DECLARED_FEEDS.length);
  });

  test("fails loudly when feeds-refresh-enabled is absent from static inventory or overrides are invalid", async () => {
    await expect(
      startServer(0, "127.0.0.1", {
        env: baseConsoleEnv({
          FEATURE_FLAGS_MODE: "static",
          FEATURE_FLAGS_STATIC_OVERRIDES: JSON.stringify({
            "feeds-refresh-enabled": { nested: true },
          }),
        }),
        store: memoryStore(),
      }),
    ).rejects.toThrow();

    const { server } = await bootFlaggedConsoleServer({
      FEATURE_FLAGS_MODE: "static",
      FEATURE_FLAGS_STATIC_OVERRIDES: "{}",
    });

    const res = await postInternalRefresh(server.port);
    expect(res.status).toBe(500);
  });
});
