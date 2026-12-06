import { createHmac, randomBytes } from "node:crypto";

export type RateLimitDecision =
  | { readonly allowed: true }
  | {
      readonly allowed: false;
      readonly reason:
        | "ip_rate_limited"
        | "global_rate_limited"
        | "daily_quota_exceeded";
      readonly retryAfterSeconds: number;
    };

export type IngestRateLimiterOptions = {
  /** Max tokens per salted IP hash bucket. @default 120 */
  readonly ipCapacity?: number;
  /** Tokens refilled per second per salted IP hash. @default 20 */
  readonly ipRefillPerSec?: number;
  /** Max global events burst capacity. @default 2000 */
  readonly globalCapacity?: number;
  /** Global events refilled per second. @default 500 */
  readonly globalRefillPerSec?: number;
  /** Max ingested rows per UTC day before circuit breaker trips. @default 250000 */
  readonly dailyRowLimit?: number;
  /** Clock override for deterministic tests. */
  readonly now?: () => number;
};

type TokenBucket = {
  tokens: number;
  lastRefillMs: number;
};

const HOUR_MS = 3_600_000;
const MAX_TRACKED_BUCKETS = 10_000;

function utcDayKey(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

function secondsUntilNextUtcDay(nowMs: number): number {
  const now = new Date(nowMs);
  const nextDayMs = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate() + 1,
  );
  return Math.max(1, Math.ceil((nextDayMs - nowMs) / 1000));
}

export type IngestRateLimiter = {
  readonly consume: (input: {
    readonly ip: string;
    readonly eventCount: number;
  }) => RateLimitDecision;
  readonly getDailyRowCount: () => number;
};

/**
 * Privacy-preserving in-memory ingest rate limiter:
 * - Hashes IPs using HMAC-SHA256 with an hourly rotating ephemeral salt (raw IPs are never stored).
 * - Enforces per-IP token bucket, global event token bucket, and a daily row circuit breaker.
 */
export function createIngestRateLimiter(
  options: IngestRateLimiterOptions = {},
): IngestRateLimiter {
  const ipCapacity = options.ipCapacity ?? 120;
  const ipRefillPerSec = options.ipRefillPerSec ?? 20;
  const globalCapacity = options.globalCapacity ?? 2000;
  const globalRefillPerSec = options.globalRefillPerSec ?? 500;
  const dailyRowLimit = options.dailyRowLimit ?? 250_000;
  const nowFn = options.now ?? (() => Date.now());

  let saltHour = Math.floor(nowFn() / HOUR_MS);
  let salt = randomBytes(32);
  let ipBuckets = new Map<string, TokenBucket>();

  const globalBucket: TokenBucket = {
    tokens: globalCapacity,
    lastRefillMs: nowFn(),
  };

  let currentDay = utcDayKey(nowFn());
  let dailyRows = 0;

  function ensureFreshSalt(nowMs: number): void {
    const hour = Math.floor(nowMs / HOUR_MS);
    if (hour !== saltHour) {
      saltHour = hour;
      salt = randomBytes(32);
      ipBuckets = new Map<string, TokenBucket>();
    }
  }

  function ensureFreshDay(nowMs: number): void {
    const day = utcDayKey(nowMs);
    if (day !== currentDay) {
      currentDay = day;
      dailyRows = 0;
    }
  }

  function hashIp(ip: string): string {
    return createHmac("sha256", salt).update(ip).digest("hex").slice(0, 32);
  }

  function refillBucket(
    bucket: TokenBucket,
    nowMs: number,
    capacity: number,
    refillPerSec: number,
  ): void {
    const elapsedSec = Math.max(0, (nowMs - bucket.lastRefillMs) / 1000);
    bucket.tokens = Math.min(
      capacity,
      bucket.tokens + elapsedSec * refillPerSec,
    );
    bucket.lastRefillMs = nowMs;
  }

  function consume(input: {
    readonly ip: string;
    readonly eventCount: number;
  }): RateLimitDecision {
    const nowMs = nowFn();
    const cost = Math.max(1, input.eventCount);
    ensureFreshSalt(nowMs);
    ensureFreshDay(nowMs);

    if (dailyRows + cost > dailyRowLimit) {
      return {
        allowed: false,
        reason: "daily_quota_exceeded",
        retryAfterSeconds: secondsUntilNextUtcDay(nowMs),
      };
    }

    refillBucket(globalBucket, nowMs, globalCapacity, globalRefillPerSec);
    if (globalBucket.tokens < cost) {
      const deficit = cost - globalBucket.tokens;
      return {
        allowed: false,
        reason: "global_rate_limited",
        retryAfterSeconds: Math.max(1, Math.ceil(deficit / globalRefillPerSec)),
      };
    }

    const key = hashIp(input.ip);
    let ipBucket = ipBuckets.get(key);
    if (ipBucket === undefined) {
      if (ipBuckets.size >= MAX_TRACKED_BUCKETS) {
        const oldestKey = ipBuckets.keys().next().value;
        if (oldestKey !== undefined) {
          ipBuckets.delete(oldestKey);
        }
      }
      ipBucket = { tokens: ipCapacity, lastRefillMs: nowMs };
      ipBuckets.set(key, ipBucket);
    } else {
      refillBucket(ipBucket, nowMs, ipCapacity, ipRefillPerSec);
    }

    if (ipBucket.tokens < cost) {
      const deficit = cost - ipBucket.tokens;
      return {
        allowed: false,
        reason: "ip_rate_limited",
        retryAfterSeconds: Math.max(1, Math.ceil(deficit / ipRefillPerSec)),
      };
    }

    ipBucket.tokens -= cost;
    globalBucket.tokens -= cost;
    dailyRows += cost;
    return { allowed: true };
  }

  return {
    consume,
    getDailyRowCount: () => {
      ensureFreshDay(nowFn());
      return dailyRows;
    },
  };
}
