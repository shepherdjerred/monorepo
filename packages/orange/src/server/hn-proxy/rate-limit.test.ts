import { describe, expect, test } from "vitest";
import { createHnProxyRateLimiter } from "./rate-limit.ts";

describe("createHnProxyRateLimiter", () => {
  test("enforces 5 login attempts per 15-minute sliding window per IP", () => {
    let nowMs = 1_000_000;
    const limiter = createHnProxyRateLimiter({ now: () => nowMs });

    for (let idx = 0; idx < 5; idx += 1) {
      expect(limiter.checkLoginAttempt("203.0.113.10")).toEqual({
        allowed: true,
      });
      nowMs += 1000;
    }

    const blocked = limiter.checkLoginAttempt("203.0.113.10");
    expect(blocked.allowed).toBe(false);
    if (!blocked.allowed) {
      expect(blocked.retryAfterSeconds).toBeGreaterThan(0);
    }

    // Different IP is unaffected.
    expect(limiter.checkLoginAttempt("203.0.113.11")).toEqual({
      allowed: true,
    });

    // Advance past 15 minutes from the first attempt.
    nowMs = 1_000_000 + 15 * 60_000 + 1;
    expect(limiter.checkLoginAttempt("203.0.113.10")).toEqual({
      allowed: true,
    });
  });

  test("enforces per-user 20/min and 200/hr write limits", () => {
    let nowMs = 2_000_000;
    const limiter = createHnProxyRateLimiter({ now: () => nowMs });

    for (let idx = 0; idx < 20; idx += 1) {
      expect(limiter.checkUserWrite("acct-1")).toEqual({ allowed: true });
    }
    const perMinBlocked = limiter.checkUserWrite("acct-1");
    expect(perMinBlocked.allowed).toBe(false);

    // Exhaust the 200/hr budget across 10 distinct minutes.
    for (let minute = 1; minute < 10; minute += 1) {
      nowMs = 2_000_000 + minute * 61_000;
      for (let idx = 0; idx < 20; idx += 1) {
        expect(limiter.checkUserWrite("acct-1")).toEqual({ allowed: true });
      }
    }

    nowMs = 2_000_000 + 11 * 61_000;
    const perHourBlocked = limiter.checkUserWrite("acct-1");
    expect(perHourBlocked.allowed).toBe(false);

    // After 1 hour elapses from the first batch, writes resume.
    nowMs = 2_000_000 + 3_600_001;
    expect(limiter.checkUserWrite("acct-1")).toEqual({ allowed: true });
  });

  test("enforces global token bucket of 60/min and refills over time", () => {
    let nowMs = 3_000_000;
    const limiter = createHnProxyRateLimiter({ now: () => nowMs });

    for (let idx = 0; idx < 60; idx += 1) {
      expect(limiter.consumeGlobalToken()).toEqual({ allowed: true });
    }
    const exhausted = limiter.consumeGlobalToken();
    expect(exhausted.allowed).toBe(false);

    // 1 token refills per second at 60/min.
    nowMs += 1000;
    expect(limiter.consumeGlobalToken()).toEqual({ allowed: true });
    expect(limiter.consumeGlobalToken().allowed).toBe(false);
  });

  test("enforces max 2 concurrent global outbound slots and releases on error", async () => {
    const limiter = createHnProxyRateLimiter();
    let active = 0;
    let maxObserved = 0;
    const releases: (() => void)[] = [];

    function runControlled(shouldReject = false): Promise<void> {
      return limiter.withGlobalSlot(async () => {
        active += 1;
        maxObserved = Math.max(maxObserved, active);
        await new Promise<void>((resolve) => {
          releases.push(resolve);
        });
        active -= 1;
        if (shouldReject) {
          throw new Error("boom");
        }
      });
    }

    const first = runControlled(true);
    const second = runControlled(false);
    const third = runControlled(false);

    await Promise.resolve();
    expect(active).toBe(2);
    expect(maxObserved).toBe(2);
    expect(releases.length).toBe(2);

    releases.shift()?.();
    await expect(first).rejects.toThrow("boom");

    await Promise.resolve();
    expect(active).toBe(2);
    expect(releases.length).toBe(2);

    releases.shift()?.();
    releases.shift()?.();
    await Promise.all([second, third]);
    expect(active).toBe(0);
    expect(maxObserved).toBe(2);
  });

  test("opens circuit after 3 consecutive failures, retries half-open after 60s, and closes on success", () => {
    let nowMs = 5_000_000;
    const limiter = createHnProxyRateLimiter({ now: () => nowMs });

    limiter.recordUpstreamFailure();
    limiter.recordUpstreamFailure();
    expect(limiter.isCircuitOpen()).toBe(false);
    expect(limiter.checkCircuit()).toEqual({ allowed: true });

    // A success resets the consecutive failure counter.
    limiter.recordSuccess();
    limiter.recordUpstreamFailure();
    limiter.recordUpstreamFailure();
    expect(limiter.isCircuitOpen()).toBe(false);

    // 3rd consecutive failure opens the circuit for 60s.
    limiter.recordUpstreamFailure();
    expect(limiter.isCircuitOpen()).toBe(true);
    const blocked = limiter.checkCircuit();
    expect(blocked.allowed).toBe(false);
    if (!blocked.allowed) {
      expect(blocked.retryAfterSeconds).toBe(60);
    }

    // Advance 60s -> half-open allows a single probe.
    nowMs += 60_000;
    expect(limiter.isCircuitOpen()).toBe(false);
    expect(limiter.checkCircuit()).toEqual({ allowed: true });
    expect(limiter.checkCircuit().allowed).toBe(false);

    // Probe failure immediately re-opens circuit for another 60s.
    limiter.recordUpstreamFailure();
    expect(limiter.isCircuitOpen()).toBe(true);

    // Advance 60s again -> probe succeeds -> circuit closes.
    nowMs += 60_000;
    expect(limiter.checkCircuit()).toEqual({ allowed: true });
    limiter.recordSuccess();
    expect(limiter.isCircuitOpen()).toBe(false);
    expect(limiter.checkCircuit()).toEqual({ allowed: true });
  });
});
