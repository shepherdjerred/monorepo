import { describe, expect, it } from "vitest";
import { createIngestRateLimiter } from "./rate-limit.ts";

describe("createIngestRateLimiter", () => {
  it("enforces per-IP token bucket and refills over time", () => {
    let nowMs = Date.UTC(2026, 11, 5, 12, 0, 0);
    const limiter = createIngestRateLimiter({
      ipCapacity: 5,
      ipRefillPerSec: 1,
      now: () => nowMs,
    });

    expect(limiter.consume({ ip: "203.0.113.10", eventCount: 5 })).toEqual({
      allowed: true,
    });

    const denied = limiter.consume({ ip: "203.0.113.10", eventCount: 1 });
    expect(denied.allowed).toBe(false);
    if (!denied.allowed) {
      expect(denied.reason).toBe("ip_rate_limited");
      expect(denied.retryAfterSeconds).toBeGreaterThanOrEqual(1);
    }

    // Another IP is unaffected
    expect(limiter.consume({ ip: "203.0.113.11", eventCount: 3 })).toEqual({
      allowed: true,
    });

    // Advance 2 seconds -> 2 tokens refilled
    nowMs += 2000;
    expect(limiter.consume({ ip: "203.0.113.10", eventCount: 2 })).toEqual({
      allowed: true,
    });
  });

  it("rotates IP salt hourly and resets buckets", () => {
    let nowMs = Date.UTC(2026, 11, 5, 12, 59, 0);
    const limiter = createIngestRateLimiter({
      ipCapacity: 2,
      ipRefillPerSec: 0.001,
      now: () => nowMs,
    });

    expect(limiter.consume({ ip: "198.51.100.1", eventCount: 2 }).allowed).toBe(
      true,
    );
    expect(limiter.consume({ ip: "198.51.100.1", eventCount: 1 }).allowed).toBe(
      false,
    );

    // Next hour rotates salt & clears buckets
    nowMs += 120_000;
    expect(limiter.consume({ ip: "198.51.100.1", eventCount: 2 }).allowed).toBe(
      true,
    );
  });

  it("enforces daily row circuit breaker and resets at UTC midnight", () => {
    let nowMs = Date.UTC(2026, 11, 5, 23, 59, 0);
    const limiter = createIngestRateLimiter({
      dailyRowLimit: 10,
      now: () => nowMs,
    });

    expect(limiter.consume({ ip: "192.0.2.1", eventCount: 10 }).allowed).toBe(
      true,
    );
    expect(limiter.getDailyRowCount()).toBe(10);

    const tripped = limiter.consume({ ip: "192.0.2.2", eventCount: 1 });
    expect(tripped.allowed).toBe(false);
    if (!tripped.allowed) {
      expect(tripped.reason).toBe("daily_quota_exceeded");
    }

    // Cross UTC midnight -> counter resets
    nowMs += 120_000;
    expect(limiter.getDailyRowCount()).toBe(0);
    expect(limiter.consume({ ip: "192.0.2.2", eventCount: 1 }).allowed).toBe(
      true,
    );
  });
});
