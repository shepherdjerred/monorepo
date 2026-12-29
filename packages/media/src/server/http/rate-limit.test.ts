import { describe, expect, test, vi } from "vitest";
import { Hono } from "hono";
import { createMediaApp } from "#server/app.ts";
import { fixture, headers } from "#server/http.test-support.ts";
import { BoundedRateLimiter, extractClientIp } from "./rate-limit.ts";
import { RequestTelemetry } from "./request-telemetry.ts";

function setupAuthRateLimitApp() {
  let now = 1_700_000_000_000;
  const { dependencies } = fixture();
  const startSpy = vi.fn(dependencies.auth.start);
  const pollSpy = vi.fn(dependencies.auth.poll);
  dependencies.auth.start = startSpy;
  dependencies.auth.poll = pollSpy;
  const lines: Record<string, unknown>[] = [];
  const telemetry = new RequestTelemetry(
    (entry) => lines.push(entry),
    () => 0,
  );
  const app = createMediaApp({
    ...dependencies,
    telemetry,
    authRateLimitClock: () => now,
  });
  telemetry.register(app.routes);
  return {
    app,
    startSpy,
    pollSpy,
    telemetry,
    lines,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe("BoundedRateLimiter", () => {
  test("enforces window limit, computes Retry-After >= 1, and resets after window", () => {
    const limiter = new BoundedRateLimiter(2, 60_000, 10);
    expect(limiter.peek("a", 1000)).toEqual({ allowed: true });
    limiter.record("a", 1000);
    expect(limiter.peek("a", 1000)).toEqual({ allowed: true });
    limiter.record("a", 1500);
    expect(limiter.peek("a", 2000)).toEqual({
      allowed: false,
      retryAfterSeconds: 59,
    });
    // Sub-second remaining time clamps Retry-After to at least 1.
    expect(limiter.peek("a", 60_950)).toEqual({
      allowed: false,
      retryAfterSeconds: 1,
    });
    // Window expires at resetAt = 61_000.
    expect(limiter.peek("a", 61_000)).toEqual({ allowed: true });
    limiter.record("a", 61_000);
    expect(limiter.peek("a", 61_001)).toEqual({ allowed: true });
  });

  test("bounds map size by evicting expired entries first, then oldest active entries", () => {
    const limiter = new BoundedRateLimiter(5, 10_000, 3);
    limiter.record("k1", 1000);
    limiter.record("k2", 2000);
    limiter.record("k3", 3000);
    expect(limiter.size).toBe(3);

    // k1 expired at 11_000; inserting k4 evicts k1 without dropping k2/k3.
    limiter.record("k4", 11_500);
    expect(limiter.size).toBe(3);

    // At 11_600 all three (k2, k3, k4) are still active; inserting k5 evicts oldest (k2).
    limiter.record("k5", 11_600);
    expect(limiter.size).toBe(3);
  });
});

describe("extractClientIp", () => {
  const app = new Hono();
  app.get("/ip", (c) => c.text(extractClientIp(c)));

  test("prefers CF-Connecting-IP over X-Forwarded-For and trims whitespace", async () => {
    const response = await app.request("/ip", {
      headers: {
        "CF-Connecting-IP": " 198.51.100.10 ",
        "X-Forwarded-For": "203.0.113.1, 10.0.0.1",
      },
    });
    expect(await response.text()).toBe("198.51.100.10");
  });

  test("falls back to leftmost X-Forwarded-For IP, then unknown", async () => {
    const forwarded = await app.request("/ip", {
      headers: { "X-Forwarded-For": " 203.0.113.5 , 10.0.0.2 " },
    });
    expect(await forwarded.text()).toBe("203.0.113.5");

    const missing = await app.request("/ip");
    expect(await missing.text()).toBe("unknown");

    const oversized = await app.request("/ip", {
      headers: { "CF-Connecting-IP": "1".repeat(200) },
    });
    expect(await oversized.text()).toBe("unknown");
  });
});

describe("auth endpoint rate limiting", () => {
  test("limits POST /api/v1/auth/plex/start to 10/10m per IP and 60/10m global, and logs 429 as refused", async () => {
    const { app, startSpy, telemetry, lines, advance } =
      setupAuthRateLimitApp();
    const startReq = (ip: string) =>
      app.request("/api/v1/auth/plex/start", {
        method: "POST",
        headers: { Origin: headers.Origin, "CF-Connecting-IP": ip },
      });

    for (let i = 0; i < 10; i += 1) {
      const response = await startReq("198.51.100.1");
      expect(response.status).toBe(201);
    }
    const perIpBlocked = await startReq("198.51.100.1");
    expect(perIpBlocked.status).toBe(429);
    expect(
      Number(perIpBlocked.headers.get("Retry-After")),
    ).toBeGreaterThanOrEqual(1);
    expect(await perIpBlocked.json()).toEqual({
      error: {
        code: "rate_limited",
        message: "Too many sign-in attempts; try again shortly",
      },
    });
    expect(startSpy).toHaveBeenCalledTimes(10);
    expect(telemetry.render()).toContain(
      'media_http_requests_total{method="POST",route="/api/v1/auth/plex/start",outcome="refused"} 1',
    );
    expect(lines).toContainEqual(
      expect.objectContaining({
        event: "media_request_refused",
        method: "POST",
        route: "/api/v1/auth/plex/start",
        status: 429,
      }),
    );

    // Extra blocked calls from the same IP must not consume the global quota.
    for (let i = 0; i < 10; i += 1) {
      const blocked = await startReq("198.51.100.1");
      expect(blocked.status).toBe(429);
    }

    // 50 more requests from 5 other IPs reach the 60/10m global limit.
    for (let ip = 2; ip <= 6; ip += 1) {
      for (let i = 0; i < 10; i += 1) {
        const response = await startReq(`198.51.100.${String(ip)}`);
        expect(response.status).toBe(201);
      }
    }
    const globalBlocked = await startReq("198.51.100.99");
    expect(globalBlocked.status).toBe(429);
    expect(Number(globalBlocked.headers.get("Retry-After"))).toBe(600);
    expect(startSpy).toHaveBeenCalledTimes(60);

    // Advancing 10 minutes resets both buckets.
    advance(10 * 60_000);
    const recovered = await startReq("198.51.100.1");
    expect(recovered.status).toBe(201);
  });

  test("limits POST /api/v1/auth/plex/poll/:id per loginId (30/m), per IP (60/m), and globally (300/m)", async () => {
    const { app, pollSpy, advance } = setupAuthRateLimitApp();
    const pollReq = (ip: string, loginId: string) =>
      app.request(`/api/v1/auth/plex/poll/${loginId}`, {
        method: "POST",
        headers: {
          Origin: headers.Origin,
          "X-Forwarded-For": `${ip}, 10.0.0.1`,
          Cookie: "__Host-media-login=browser-token",
        },
      });

    // Per-loginId cap: 30/min even across multiple IPs.
    for (let i = 0; i < 30; i += 1) {
      const response = await pollReq(`203.0.113.${String(i + 1)}`, "login-hot");
      expect(response.status).toBe(200);
    }
    const loginBlocked = await pollReq("203.0.113.200", "login-hot");
    expect(loginBlocked.status).toBe(429);
    expect(
      Number(loginBlocked.headers.get("Retry-After")),
    ).toBeGreaterThanOrEqual(1);

    // Advance 1 minute to test per-IP (60/min) cleanly.
    advance(60_000);
    for (let i = 0; i < 60; i += 1) {
      const loginId = `login-ip-${String(Math.floor(i / 20))}`;
      const response = await pollReq("198.51.100.50", loginId);
      expect(response.status).toBe(200);
    }
    const ipBlocked = await pollReq("198.51.100.50", "login-ip-fresh");
    expect(ipBlocked.status).toBe(429);
    expect(Number(ipBlocked.headers.get("Retry-After"))).toBeGreaterThanOrEqual(
      1,
    );

    // Advance 1 minute to test global (300/min) cleanly across distinct IPs and loginIds.
    advance(60_000);
    pollSpy.mockClear();
    for (let i = 0; i < 300; i += 1) {
      const ip = `198.51.${String(Math.floor(i / 20) + 1)}.${String((i % 20) + 1)}`;
      const response = await pollReq(ip, `login-global-${String(i)}`);
      expect(response.status).toBe(200);
    }
    const globalBlocked = await pollReq("198.51.250.1", "login-global-extra");
    expect(globalBlocked.status).toBe(429);
    expect(Number(globalBlocked.headers.get("Retry-After"))).toBe(60);
    expect(pollSpy).toHaveBeenCalledTimes(300);
  });
});
