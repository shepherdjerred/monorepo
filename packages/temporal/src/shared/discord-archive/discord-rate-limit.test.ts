import { describe, expect, test, vi } from "vitest";
import { z } from "zod/v4";
import { DiscordRestClient } from "./discord-rest-client.ts";
import {
  createDiscordRateLimitCoordinatorWithStorage,
  discordRateLimitLeaseKey,
  DiscordRequestLeaseSchema,
  type DiscordRequestLease,
  type DiscordRateLimitCoordinator,
  type DiscordRateLimitStorage,
} from "./discord-rate-limit.ts";

const FIRST_HOLDER = "00000000-0000-4000-8000-000000000001";
const SECOND_HOLDER = "00000000-0000-4000-8000-000000000002";

function memoryStorage(): DiscordRateLimitStorage & {
  current: () => DiscordRequestLease | undefined;
} {
  let value: { etag: string; lease: DiscordRequestLease } | undefined;
  let version = 0;
  return {
    read: async () => value,
    compareAndSwap: async (input) => {
      if (input.expectedEtag !== value?.etag) {
        return false;
      }
      version += 1;
      value = {
        etag: `etag-${String(version)}`,
        lease: DiscordRequestLeaseSchema.parse(input.lease),
      };
      return true;
    },
    current: () => value?.lease,
  };
}

function testClient(coordinator: DiscordRateLimitCoordinator): {
  client: DiscordRestClient;
  waits: number[];
  outcomes: string[];
} {
  const waits: number[] = [];
  const outcomes: string[] = [];
  const client = new DiscordRestClient({
    token: "token",
    rateLimitCoordinator: coordinator,
    metrics: { recordRequest: (outcome) => outcomes.push(outcome) },
    hooks: {
      cancellationSignal: new AbortController().signal,
      onProgress: () => {
        // Progress is intentionally consumed by this test hook.
      },
      wait: async (delayMs) => {
        waits.push(delayMs);
      },
    },
  });
  return { client, waits, outcomes };
}

describe("Discord in-flight request lease", () => {
  test("a concurrent CAS grants exactly one holder", async () => {
    const storage = memoryStorage();
    const first = createDiscordRateLimitCoordinatorWithStorage(storage);
    const second = createDiscordRateLimitCoordinatorWithStorage(storage);
    const nowMs = Date.parse("2026-01-01T00:00:00.000Z");

    const results = await Promise.all([
      first.tryAcquire({ holder: FIRST_HOLDER, nowMs }),
      second.tryAcquire({ holder: SECOND_HOLDER, nowMs }),
    ]);

    expect(results.filter((result) => result.acquired)).toHaveLength(1);
    expect(storage.current()?.holder).toBe(
      results[0]?.acquired ? FIRST_HOLDER : SECOND_HOLDER,
    );
  });

  test("a crashed holder blocks requests until its lease expires", async () => {
    const storage = memoryStorage();
    const coordinator = createDiscordRateLimitCoordinatorWithStorage(storage);
    const nowMs = Date.parse("2026-01-01T00:00:00.000Z");

    expect(
      await coordinator.tryAcquire({ holder: FIRST_HOLDER, nowMs }),
    ).toEqual({ acquired: true, retryAfterMs: 0 });
    expect(
      await coordinator.tryAcquire({
        holder: SECOND_HOLDER,
        nowMs: nowMs + 30_000,
      }),
    ).toEqual({ acquired: false, retryAfterMs: 30_000 });
    expect(
      await coordinator.tryAcquire({
        holder: SECOND_HOLDER,
        nowMs: nowMs + 60_000,
      }),
    ).toEqual({ acquired: true, retryAfterMs: 0 });
  });

  test("release extends the ceiling and a stale holder cannot clear a newer lease", async () => {
    const storage = memoryStorage();
    const coordinator = createDiscordRateLimitCoordinatorWithStorage(storage);
    const nowMs = Date.parse("2026-01-01T00:00:00.000Z");
    await coordinator.tryAcquire({ holder: FIRST_HOLDER, nowMs });

    expect(
      await coordinator.release({
        holder: FIRST_HOLDER,
        completedAtMs: nowMs + 500,
        notBeforeMs: nowMs + 5000,
      }),
    ).toBe(true);
    expect(storage.current()).toEqual({
      schemaVersion: 2,
      holder: null,
      leaseExpiresAt: null,
      nextRequestAt: "2026-01-01T00:00:05.000Z",
    });

    await coordinator.tryAcquire({
      holder: SECOND_HOLDER,
      nowMs: nowMs + 5000,
    });
    expect(
      await coordinator.release({
        holder: FIRST_HOLDER,
        completedAtMs: nowMs + 6000,
      }),
    ).toBe(false);
    expect(storage.current()?.holder).toBe(SECOND_HOLDER);
  });
});

function recordingCoordinator(): {
  coordinator: DiscordRateLimitCoordinator;
  releases: {
    holder: string;
    completedAtMs: number;
    notBeforeMs?: number;
  }[];
} {
  const releases: {
    holder: string;
    completedAtMs: number;
    notBeforeMs?: number;
  }[] = [];
  return {
    coordinator: {
      tryAcquire: async () => ({ acquired: true, retryAfterMs: 0 }),
      release: async (input) => {
        releases.push(input);
        return true;
      },
    },
    releases,
  };
}

describe("Discord request release", () => {
  test("releases the in-flight lease after a network failure", async () => {
    const recorded = recordingCoordinator();
    let calls = 0;
    const fetchImplementation = Object.assign(
      async () => {
        calls += 1;
        if (calls === 1) {
          throw new Error("network unavailable");
        }
        return new Response('{"ok":true}', { status: 200 });
      },
      { preconnect: globalThis.fetch.preconnect },
    );
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(fetchImplementation);
    try {
      const { client } = testClient(recorded.coordinator);
      await expect(
        client.get("/test", z.object({ ok: z.boolean() })),
      ).resolves.toMatchObject({ data: { ok: true }, retryCount: 1 });
      expect(recorded.releases).toHaveLength(2);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  test("holds the lease through a 429 body and releases at the later reset deadline", async () => {
    const recorded = recordingCoordinator();
    let calls = 0;
    const fetchImplementation = Object.assign(
      async () => {
        calls += 1;
        if (calls === 1) {
          return new Response('{"retry_after":2,"global":true}', {
            status: 429,
            headers: {
              "x-ratelimit-remaining": "0",
              "x-ratelimit-reset-after": "5",
            },
          });
        }
        return new Response('{"ok":true}', { status: 200 });
      },
      { preconnect: globalThis.fetch.preconnect },
    );
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(fetchImplementation);
    try {
      const { client, waits } = testClient(recorded.coordinator);
      await client.get("/test", z.object({ ok: z.boolean() }));
      const firstRelease = recorded.releases[0];
      if (firstRelease?.notBeforeMs === undefined) {
        throw new Error("first release did not carry a reset deadline");
      }
      expect(
        firstRelease.notBeforeMs - firstRelease.completedAtMs,
      ).toBeGreaterThanOrEqual(4990);
      expect(waits).toEqual([2000]);
    } finally {
      fetchSpy.mockRestore();
    }
  });
});

describe("Discord rate-limit lease key", () => {
  test("is scoped per application in the shared coordination namespace", () => {
    expect(discordRateLimitLeaseKey("716834761418735638")).toBe(
      "coordination/discord-rate-limit/716834761418735638.json",
    );
    expect(discordRateLimitLeaseKey("1119453338468089868")).not.toBe(
      discordRateLimitLeaseKey("716834761418735638"),
    );
  });

  test("rejects a non-numeric application ID instead of building a path", () => {
    expect(() => discordRateLimitLeaseKey("../escape")).toThrow(
      "must be numeric",
    );
  });
});
