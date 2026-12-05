import { afterEach, describe, expect, it, vi } from "vitest";
import { createAnalyticsNodeClient } from "./node.ts";
import type { CaptureBatchRequest, FetchLike } from "./shared.ts";

function parseRequestBody(init?: RequestInit): CaptureBatchRequest {
  const raw = typeof init?.body === "string" ? init.body : "";
  const parsed: CaptureBatchRequest = JSON.parse(raw);
  return parsed;
}

function requestUrl(input: string | URL | Request): string {
  if (typeof input === "string") {
    return input;
  }
  return input instanceof URL ? input.href : input.url;
}

afterEach(() => {
  vi.useRealTimers();
});

describe("createAnalyticsNodeClient", () => {
  it("batches events up to flushAt and sends POST /v1/capture with auth header", async () => {
    const calls: { url: string; init: RequestInit | undefined }[] = [];
    const mockFetch: FetchLike = async (input, init) => {
      calls.push({ url: requestUrl(input), init });
      return new Response(null, { status: 202 });
    };

    const client = createAnalyticsNodeClient({
      ingestUrl: "https://analytics.sjer.red",
      siteKey: "streambot",
      writeToken: "server-token-123",
      flushAt: 2,
      flushIntervalMs: 60_000,
      disableGeoip: true,
      fetch: mockFetch,
    });

    client.capture({
      distinctId: "user-1",
      event: "track_played",
      properties: { source: "discord" },
      timestamp: new Date("2026-01-02T03:04:05.000Z"),
      insertId: "ins-1",
    });
    expect(calls).toHaveLength(0);

    client.capture({
      distinctId: "user-2",
      event: "track_skipped",
      disableGeoip: false,
      insertId: "ins-2",
    });

    await client.flush();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://analytics.sjer.red/v1/capture");
    expect(calls[0]?.init?.method).toBe("POST");
    expect(calls[0]?.init?.headers).toEqual({
      "Content-Type": "application/json",
      Authorization: "Bearer server-token-123",
    });

    const body = parseRequestBody(calls[0]?.init);
    expect(body.site_key).toBe("streambot");
    expect(body.token).toBe("server-token-123");
    expect(body.batch).toHaveLength(2);
    expect(body.batch[0]).toMatchObject({
      event: "track_played",
      distinct_id: "user-1",
      timestamp: "2026-01-02T03:04:05.000Z",
      insert_id: "ins-1",
      disable_geoip: true,
      properties: { source: "discord" },
    });
    expect(body.batch[1]).toMatchObject({
      event: "track_skipped",
      distinct_id: "user-2",
      insert_id: "ins-2",
      disable_geoip: false,
    });

    await client.shutdown();
  });

  it("flushes on flushIntervalMs and stops accepting events after shutdown", async () => {
    vi.useFakeTimers();
    const batches: CaptureBatchRequest[] = [];
    const mockFetch: FetchLike = async (_input, init) => {
      batches.push(parseRequestBody(init));
      return new Response(null, { status: 200 });
    };

    const client = createAnalyticsNodeClient({
      ingestUrl: "https://analytics.sjer.red/v1/capture",
      siteKey: "scout",
      writeToken: "server-token-123",
      flushAt: 10,
      flushIntervalMs: 1000,
      fetch: mockFetch,
    });

    client.capture({ distinctId: "u1", event: "periodic_event" });
    await vi.advanceTimersByTimeAsync(1000);
    expect(batches).toHaveLength(1);
    expect(batches[0]?.batch[0]?.event).toBe("periodic_event");

    client.capture({ distinctId: "u1", event: "before_shutdown" });
    await client.shutdown();
    expect(batches).toHaveLength(2);
    expect(batches[1]?.batch[0]?.event).toBe("before_shutdown");

    client.capture({ distinctId: "u1", event: "after_shutdown" });
    await client.flush();
    expect(batches).toHaveLength(2);
  });

  it("reports HTTP errors, network failures, and timeouts via onError without throwing", async () => {
    const errors: unknown[] = [];

    const httpErrorClient = createAnalyticsNodeClient({
      ingestUrl: "https://analytics.sjer.red",
      siteKey: "scout",
      writeToken: "server-token-123",
      fetch: async () => new Response("bad gateway", { status: 502 }),
      onError: (err) => {
        errors.push(err);
      },
    });
    httpErrorClient.capture({ distinctId: "u1", event: "ev1" });
    await httpErrorClient.flush();
    expect(errors).toHaveLength(1);
    expect(String(errors[0])).toContain("502");
    await httpErrorClient.shutdown();

    const networkErrorClient = createAnalyticsNodeClient({
      ingestUrl: "https://analytics.sjer.red",
      siteKey: "scout",
      writeToken: "server-token-123",
      fetch: async () => {
        throw new Error("socket hang up");
      },
      onError: (err) => {
        errors.push(err);
      },
    });
    networkErrorClient.capture({ distinctId: "u1", event: "ev2" });
    await networkErrorClient.flush();
    expect(errors).toHaveLength(2);
    expect(String(errors[1])).toContain("socket hang up");
    await networkErrorClient.shutdown();

    vi.useFakeTimers();
    const timeoutClient = createAnalyticsNodeClient({
      ingestUrl: "https://analytics.sjer.red",
      siteKey: "scout",
      writeToken: "server-token-123",
      timeoutMs: 200,
      fetch: async (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            const reason: unknown = init.signal?.reason;
            reject(
              reason instanceof Error ? reason : new Error(String(reason)),
            );
          });
        }),
      onError: (err) => {
        errors.push(err);
      },
    });
    timeoutClient.capture({ distinctId: "u1", event: "ev3" });
    const flushPromise = timeoutClient.flush();
    await vi.advanceTimersByTimeAsync(250);
    await flushPromise;
    expect(errors).toHaveLength(3);
    expect(String(errors[2])).toContain("timed out");
    await timeoutClient.shutdown();
  });
});
