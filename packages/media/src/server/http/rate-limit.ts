import type { Context, Env, Hono } from "hono";

const MAX_KEYS = 4096;
const MAX_KEY_LENGTH = 128;
const TEN_MINUTES_MS = 10 * 60_000;
const ONE_MINUTE_MS = 60_000;

type Bucket = { count: number; resetAt: number };

type RateLimitResult =
  | { allowed: true }
  | { allowed: false; retryAfterSeconds: number };

/**
 * Fixed-window in-memory rate limiter backed by a bounded Map.
 * Expired entries are evicted before the oldest active entry so memory stays
 * capped even under high-cardinality traffic.
 */
export class BoundedRateLimiter {
  private readonly buckets = new Map<string, Bucket>();

  constructor(
    private readonly max: number,
    private readonly windowMs: number,
    private readonly maxKeys: number = MAX_KEYS,
  ) {}

  get size(): number {
    return this.buckets.size;
  }

  peek(key: string, now: number): RateLimitResult {
    const bucket = this.buckets.get(key);
    if (bucket === undefined) return { allowed: true };
    if (bucket.resetAt <= now) {
      this.buckets.delete(key);
      return { allowed: true };
    }
    if (bucket.count >= this.max) {
      return {
        allowed: false,
        retryAfterSeconds: Math.max(
          1,
          Math.ceil((bucket.resetAt - now) / 1000),
        ),
      };
    }
    return { allowed: true };
  }

  record(key: string, now: number): void {
    const existing = this.buckets.get(key);
    if (existing !== undefined && existing.resetAt > now) {
      existing.count += 1;
      return;
    }
    if (existing !== undefined) this.buckets.delete(key);
    if (this.buckets.size >= this.maxKeys) this.evict(now);
    this.buckets.set(key, { count: 1, resetAt: now + this.windowMs });
  }

  private evict(now: number): void {
    for (const [entryKey, bucket] of this.buckets) {
      if (bucket.resetAt <= now) this.buckets.delete(entryKey);
      else break;
    }
    if (this.buckets.size >= this.maxKeys) {
      const oldest = this.buckets.keys().next().value;
      if (oldest !== undefined) this.buckets.delete(oldest);
    }
  }
}

function normalizeHeaderIp(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  if (
    trimmed === undefined ||
    trimmed.length === 0 ||
    trimmed.length > MAX_KEY_LENGTH
  ) {
    return undefined;
  }
  return trimmed;
}

export function extractClientIp(c: Context): string {
  const cfIp = normalizeHeaderIp(c.req.header("CF-Connecting-IP"));
  if (cfIp !== undefined) return cfIp;
  const forwarded = normalizeHeaderIp(
    c.req.header("X-Forwarded-For")?.split(",")[0],
  );
  return forwarded ?? "unknown";
}

function evaluateLimits(
  checks: readonly (readonly [BoundedRateLimiter, string])[],
  now: number,
): RateLimitResult {
  let retryAfterSeconds = 0;
  for (const [limiter, key] of checks) {
    const result = limiter.peek(key, now);
    if (!result.allowed && result.retryAfterSeconds > retryAfterSeconds) {
      retryAfterSeconds = result.retryAfterSeconds;
    }
  }
  if (retryAfterSeconds > 0) {
    return { allowed: false, retryAfterSeconds };
  }
  for (const [limiter, key] of checks) {
    limiter.record(key, now);
  }
  return { allowed: true };
}

function tooManyRequests(c: Context, retryAfterSeconds: number): Response {
  c.header("Retry-After", String(retryAfterSeconds));
  return c.json(
    {
      error: {
        code: "rate_limited",
        message: "Too many sign-in attempts; try again shortly",
      },
    },
    429,
  );
}

/**
 * Bound unauthenticated Plex PIN creation and polling per client IP, per login
 * attempt, and globally. Register before the auth route handlers.
 */
export function registerAuthRateLimits<E extends Env>(
  app: Pick<Hono<E>, "post">,
  clock: () => number = () => Date.now(),
): void {
  const startPerIp = new BoundedRateLimiter(10, TEN_MINUTES_MS);
  const startGlobal = new BoundedRateLimiter(60, TEN_MINUTES_MS, 1);
  const pollPerIp = new BoundedRateLimiter(60, ONE_MINUTE_MS);
  const pollPerLogin = new BoundedRateLimiter(30, ONE_MINUTE_MS);
  const pollGlobal = new BoundedRateLimiter(300, ONE_MINUTE_MS, 1);

  app.post("/api/v1/auth/plex/start", async (c, next) => {
    const result = evaluateLimits(
      [
        [startPerIp, extractClientIp(c)],
        [startGlobal, "global"],
      ],
      clock(),
    );
    if (!result.allowed) return tooManyRequests(c, result.retryAfterSeconds);
    return next();
  });

  app.post("/api/v1/auth/plex/poll/:id", async (c, next) => {
    const loginId = c.req.param("id").slice(0, MAX_KEY_LENGTH);
    const result = evaluateLimits(
      [
        [pollPerIp, extractClientIp(c)],
        [pollPerLogin, loginId],
        [pollGlobal, "global"],
      ],
      clock(),
    );
    if (!result.allowed) return tooManyRequests(c, result.retryAfterSeconds);
    return next();
  });
}
