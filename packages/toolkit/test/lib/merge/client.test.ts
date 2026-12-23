import type { MergeStatus } from "@shepherdjerred/ops-model/merge.ts";
import { describe, expect, test, vi } from "vitest";
import { MergeClient, waitForMergeWithOptions } from "#lib/merge/client.ts";

type RequestFn = (url: string, init: RequestInit) => Promise<Response>;

const BASE = "https://hub.example";
const ID = "MB-42";
const HEAD_SHA = "a".repeat(40);

function batch(overrides: Partial<MergeStatus> = {}): MergeStatus {
  const now = new Date().toISOString();
  return {
    id: ID,
    attempt: 1,
    revision: 1,
    mode: "single",
    members: [{ pr: 6501, headSha: HEAD_SHA }],
    prepared: null,
    githubRequestId: null,
    state: "queued",
    terminal: false,
    needsAction: false,
    reason: null,
    commits: [],
    queuePosition: 1,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe("MergeClient wait resilience (AI-2009)", () => {
  test("retries HTTP 502, 503, and 504 responses (including non-JSON bodies) with backoff until Hub recovers", async () => {
    const merged = batch({
      state: "merged",
      terminal: true,
      commits: [HEAD_SHA],
    });
    const request = vi
      .fn<RequestFn>()
      .mockResolvedValueOnce(
        new Response("<html>Bad Gateway</html>", { status: 502 }),
      )
      .mockResolvedValueOnce(
        new Response("Service Unavailable", { status: 503 }),
      )
      .mockResolvedValueOnce(new Response("Gateway Timeout", { status: 504 }))
      .mockResolvedValueOnce(Response.json(merged));
    const backoffs: number[] = [];

    const result = await waitForMergeWithOptions({
      client: new MergeClient(BASE, request),
      id: ID,
      after: 0,
      signal: new AbortController().signal,
      backoffMs: (failures) => {
        backoffs.push(failures);
        return 1;
      },
    });

    expect(result).toEqual(merged);
    expect(request).toHaveBeenCalledTimes(4);
    expect(backoffs).toEqual([0, 1, 2]);
  });

  test("retries network disconnects and dropped response bodies during rolling restarts", async () => {
    const merged = batch({
      state: "merged",
      terminal: true,
      commits: [HEAD_SHA],
    });
    const resetError = Object.assign(new Error("socket hang up"), {
      code: "ECONNRESET",
    });
    const truncatedBodyResponse = new Response("{broken", {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
    const request = vi
      .fn<RequestFn>()
      .mockRejectedValueOnce(resetError)
      .mockResolvedValueOnce(truncatedBodyResponse)
      .mockResolvedValueOnce(Response.json(merged));

    const result = await waitForMergeWithOptions({
      client: new MergeClient(BASE, request),
      id: ID,
      after: 0,
      signal: new AbortController().signal,
      backoffMs: () => 1,
    });

    expect(result).toEqual(merged);
    expect(request).toHaveBeenCalledTimes(3);
  });

  test("bounds hung sockets with per-poll timeout and retries on a fresh request", async () => {
    const merged = batch({
      state: "merged",
      terminal: true,
      commits: [HEAD_SHA],
    });
    let calls = 0;
    const request = vi.fn<RequestFn>(() => {
      calls += 1;
      if (calls === 1) {
        // Simulates a dead TCP socket that ignores AbortSignal and never settles.
        return Promise.withResolvers<Response>().promise;
      }
      return Promise.resolve(Response.json(merged));
    });

    const result = await waitForMergeWithOptions({
      client: new MergeClient(BASE, request, { requestTimeoutMs: 5000 }),
      id: ID,
      after: 0,
      signal: new AbortController().signal,
      pollTimeoutMs: 25,
      backoffMs: () => 1,
    });

    expect(result).toEqual(merged);
    expect(request).toHaveBeenCalledTimes(2);
  });

  test("classifies MergeClient per-request timeouts as transient disconnects when waiting", async () => {
    const merged = batch({
      state: "merged",
      terminal: true,
      commits: [HEAD_SHA],
    });
    let calls = 0;
    const request = vi.fn<RequestFn>((_url, init) => {
      calls += 1;
      if (calls === 1) {
        return new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener(
            "abort",
            () => {
              const reason: unknown = init.signal?.reason;
              reject(reason instanceof Error ? reason : new Error("aborted"));
            },
            { once: true },
          );
        });
      }
      return Promise.resolve(Response.json(merged));
    });

    const result = await waitForMergeWithOptions({
      client: new MergeClient(BASE, request, { requestTimeoutMs: 25 }),
      id: ID,
      after: 0,
      signal: new AbortController().signal,
      pollTimeoutMs: 5000,
      backoffMs: () => 1,
    });

    expect(result).toEqual(merged);
    expect(request).toHaveBeenCalledTimes(2);
  });

  test("exits cleanly and immediately on caller abort without retrying", async () => {
    const controller = new AbortController();
    const request = vi.fn<RequestFn>(() => {
      setTimeout(() => {
        controller.abort(new Error("caller cancelled"));
      }, 15);
      return Promise.withResolvers<Response>().promise;
    });

    await expect(
      waitForMergeWithOptions({
        client: new MergeClient(BASE, request, { requestTimeoutMs: 5000 }),
        id: ID,
        after: 0,
        signal: controller.signal,
        pollTimeoutMs: 5000,
        backoffMs: () => 1,
      }),
    ).rejects.toThrow("caller cancelled");
    expect(request).toHaveBeenCalledTimes(1);
  });

  test("returns immediately when terminal: true without extra polls", async () => {
    const landed = batch({
      state: "landed",
      terminal: true,
      commits: [HEAD_SHA],
    });
    const request = vi.fn<RequestFn>(() =>
      Promise.resolve(Response.json(landed)),
    );

    const result = await waitForMergeWithOptions({
      client: new MergeClient(BASE, request),
      id: ID,
      after: 0,
      signal: new AbortController().signal,
    });

    expect(result).toEqual(landed);
    expect(request).toHaveBeenCalledTimes(1);
  });

  test("does not retry non-transient HTTP 4xx errors and stops after maxRetries on 503", async () => {
    const denied = vi.fn<RequestFn>(() =>
      Promise.resolve(Response.json({ error: "Forbidden" }, { status: 403 })),
    );
    await expect(
      waitForMergeWithOptions({
        client: new MergeClient(BASE, denied),
        id: ID,
        after: 0,
        signal: new AbortController().signal,
        backoffMs: () => 1,
      }),
    ).rejects.toThrow("Merge request failed (403): Forbidden");
    expect(denied).toHaveBeenCalledTimes(1);

    const down = vi.fn<RequestFn>(() =>
      Promise.resolve(new Response(null, { status: 503 })),
    );
    await expect(
      waitForMergeWithOptions({
        client: new MergeClient(BASE, down),
        id: ID,
        after: 0,
        signal: new AbortController().signal,
        maxRetries: 2,
        backoffMs: () => 1,
      }),
    ).rejects.toThrow("Hub is unavailable (503)");
    expect(down).toHaveBeenCalledTimes(3);
  });
});
