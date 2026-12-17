import { afterEach, describe, expect, test } from "vitest";
import { MockActivityEnvironment } from "@temporalio/testing";
import {
  reconcileStreambotPlayback,
  refreshStreambotSportsListings,
} from "./streambot.ts";
import {
  STREAMBOT_RECONCILE_RETRY_DELAYS_MS,
  isRefusedOrResetConnection,
  postStreambotReconcile,
  settleOnAbort,
  type StreambotReconcileRequest,
} from "./streambot-reconcile-request.ts";

const URL_UNDER_TEST = new URL(
  "http://streambot.test/internal/sports/reconcile",
);

function transportError(code: string): Error {
  return Object.assign(new TypeError("transport failure"), { code });
}

function harness(outcomes: (Response | Error)[]): {
  request: StreambotReconcileRequest;
  calls: RequestInit[];
  sleeps: number[];
} {
  const calls: RequestInit[] = [];
  const sleeps: number[] = [];
  const request: StreambotReconcileRequest = {
    url: URL_UNDER_TEST,
    token: "t".repeat(32),
    signal: new AbortController().signal,
    fetch: (_url, init) => {
      calls.push(init);
      const outcome = outcomes.shift();
      if (outcome === undefined) {
        throw new Error("unexpected extra fetch");
      }
      return outcome instanceof Response
        ? Promise.resolve(outcome)
        : Promise.reject(outcome);
    },
    sleep: (milliseconds) => {
      sleeps.push(milliseconds);
      return Promise.resolve();
    },
  };
  return { request, calls, sleeps };
}

describe("postStreambotReconcile", () => {
  test("retries a refused connection and returns the later response", async () => {
    const { request, calls, sleeps } = harness([
      transportError("ConnectionRefused"),
      transportError("ECONNREFUSED"),
      Response.json({ reconciled: true }),
    ]);

    const response = await postStreambotReconcile(request);

    expect(response.status).toBe(200);
    expect(calls).toHaveLength(3);
    expect(sleeps).toEqual([1000, 2000]);
    expect(calls[0]).toMatchObject({
      method: "POST",
      headers: { authorization: `Bearer ${"t".repeat(32)}` },
      signal: request.signal,
    });
  });

  test("retries a connection reset before any response", async () => {
    const { request, calls } = harness([
      transportError("ECONNRESET"),
      transportError("ConnectionResetByPeer"),
      Response.json({ reconciled: true }),
    ]);

    await expect(postStreambotReconcile(request)).resolves.toBeInstanceOf(
      Response,
    );
    expect(calls).toHaveLength(3);
  });

  test("gives up after the bounded retries with the transport error as cause", async () => {
    const refused = transportError("ConnectionRefused");
    const { request, calls, sleeps } = harness(
      Array.from(
        { length: STREAMBOT_RECONCILE_RETRY_DELAYS_MS.length + 1 },
        () => refused,
      ),
    );

    const failure = await postStreambotReconcile(request).catch(
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(Error);
    expect(failure).toMatchObject({
      message: "Streambot reconciliation could not connect after 6 attempts",
      cause: refused,
    });
    expect(calls).toHaveLength(6);
    expect(sleeps).toEqual([...STREAMBOT_RECONCILE_RETRY_DELAYS_MS]);
  });

  test("returns an HTTP error status without retrying", async () => {
    const { request, calls, sleeps } = harness([
      new Response("unavailable", { status: 503 }),
    ]);

    const response = await postStreambotReconcile(request);

    expect(response.status).toBe(503);
    expect(calls).toHaveLength(1);
    expect(sleeps).toEqual([]);
  });

  test.each([
    ["a deadline timeout", new DOMException("timed out", "TimeoutError")],
    ["an abort", new DOMException("aborted", "AbortError")],
    ["a DNS failure", transportError("DNS")],
    ["an uncoded transport error", new TypeError("fetch failed")],
  ])("does not retry %s", async (_name, error) => {
    const { request, calls, sleeps } = harness([error]);

    await expect(postStreambotReconcile(request)).rejects.toBe(error);
    expect(calls).toHaveLength(1);
    expect(sleeps).toEqual([]);
  });

  test("rejects a fetch that never settles once the deadline aborts", async () => {
    const { request } = harness([]);
    request.signal = AbortSignal.timeout(20);
    request.fetch = () =>
      new Promise<Response>(() => {
        // Never settles, so the deadline must reject the attempt.
      });

    await expect(postStreambotReconcile(request)).rejects.toBeInstanceOf(
      DOMException,
    );
  });

  test("stops when the retry delay is aborted", async () => {
    const deadline = new DOMException("timed out", "TimeoutError");
    const { request, calls } = harness([transportError("ConnectionRefused")]);
    request.sleep = () => Promise.reject(deadline);

    await expect(postStreambotReconcile(request)).rejects.toBe(deadline);
    expect(calls).toHaveLength(1);
  });
});

describe("isRefusedOrResetConnection", () => {
  test("recognizes Bun's error for a refused loopback connection", async () => {
    const server = Bun.serve({ port: 0, fetch: () => new Response("ok") });
    const closedUrl = `http://127.0.0.1:${String(server.port)}/`;
    await server.stop(true);

    const outcome = await fetch(closedUrl, { method: "POST" }).catch(
      (error: unknown) => error,
    );

    expect(isRefusedOrResetConnection(outcome)).toBe(true);
    expect(isRefusedOrResetConnection(new TypeError("fetch failed"))).toBe(
      false,
    );
    expect(isRefusedOrResetConnection({ code: "ECONNRESET" })).toBe(false);
  });
});

/** Restore the global fetch and scheduler bootstrap a test replaced; returns the original fetch. */
function restoreStreambotBootstrapAfterEach(): typeof fetch {
  const originalFetch = globalThis.fetch;
  const originalUrl = Bun.env["STREAMBOT_INTERNAL_URL"];
  const originalToken = Bun.env["STREAMBOT_SCHEDULER_TOKEN"];
  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (originalUrl === undefined) delete Bun.env["STREAMBOT_INTERNAL_URL"];
    else Bun.env["STREAMBOT_INTERNAL_URL"] = originalUrl;
    if (originalToken === undefined)
      delete Bun.env["STREAMBOT_SCHEDULER_TOKEN"];
    else Bun.env["STREAMBOT_SCHEDULER_TOKEN"] = originalToken;
  });
  return originalFetch;
}

describe("reconcileStreambotPlayback body settlement boundary", () => {
  const originalFetch = restoreStreambotBootstrapAfterEach();

  test("aborts a stalled response.json() read inside settleOnAbort", async () => {
    const response = {
      json: () =>
        new Promise<unknown>(() => {
          // Simulates headers flushed with a body stream that never closes.
        }),
    };
    await expect(
      settleOnAbort(response.json(), AbortSignal.timeout(20)),
    ).rejects.toBeInstanceOf(DOMException);

    Bun.env["STREAMBOT_INTERNAL_URL"] = "http://streambot.test";
    Bun.env["STREAMBOT_SCHEDULER_TOKEN"] = "t".repeat(32);
    globalThis.fetch = Object.assign(
      () =>
        Promise.resolve(
          new Response(
            new ReadableStream({
              start() {
                // Never closes after HTTP 200 headers arrive.
              },
            }),
            { status: 200 },
          ),
        ),
      { preconnect: originalFetch.preconnect.bind(originalFetch) },
    );

    const environment = new MockActivityEnvironment();
    const pending = environment.run(reconcileStreambotPlayback);
    environment.cancel();
    await expect(pending).rejects.toThrow();
  });
});

describe("refreshStreambotSportsListings", () => {
  const originalFetch = restoreStreambotBootstrapAfterEach();

  function respond(status: number, body: unknown) {
    const requests: { url: string; init: RequestInit | undefined }[] = [];
    Bun.env["STREAMBOT_INTERNAL_URL"] = "http://streambot.test:8091";
    Bun.env["STREAMBOT_SCHEDULER_TOKEN"] = "t".repeat(32);
    globalThis.fetch = Object.assign(
      (url: string | URL | Request, init?: RequestInit) => {
        const href =
          typeof url === "string"
            ? url
            : url instanceof URL
              ? url.href
              : url.url;
        requests.push({ url: href, init });
        return Promise.resolve(Response.json(body, { status }));
      },
      { preconnect: originalFetch.preconnect.bind(originalFetch) },
    );
    return requests;
  }

  test("POSTs the refresh route with the scheduler credential and returns the summary", async () => {
    const summary = {
      refreshed: true,
      providers: {
        streameast: { ok: true, events: 9, durationMs: 950 },
        tvsportslive: { ok: false, durationMs: 20_000 },
      },
    };
    const requests = respond(200, summary);

    const result = await new MockActivityEnvironment().run(
      refreshStreambotSportsListings,
    );

    expect(result).toEqual(summary);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe(
      "http://streambot.test:8091/internal/sports/refresh",
    );
    expect(requests[0]?.init).toMatchObject({
      method: "POST",
      headers: { authorization: `Bearer ${"t".repeat(32)}` },
    });
  });

  test("fails the Activity on a refused refresh", async () => {
    respond(503, { refreshed: false });
    await expect(
      new MockActivityEnvironment().run(refreshStreambotSportsListings),
    ).rejects.toThrow("HTTP 503");
  });
});
