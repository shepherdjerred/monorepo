import { describe, expect, test } from "vitest";
import type { CiDashboardSample } from "@shepherdjerred/ops-model/ci-dashboard.ts";
import { publishCiDashboardPayload } from "./activities.ts";

const BASE_CONFIG = {
  dashboardUrl: "https://hub.example.test",
  token: "test-token",
};

const SAMPLE: CiDashboardSample = {
  sampledAt: "2026-12-16T00:00:00.000Z",
  queue: null,
  admission: null,
  jobs: null,
};

const TARGET = {
  procedure: "ci.ingestSample" as const,
  payload: SAMPLE,
};

function okTrpcResponse(): Response {
  return Response.json({ result: { data: { stored: true } } });
}

describe("publishCiDashboardPayload", () => {
  test("retries once after a transient timeout and succeeds over tRPC", async () => {
    const controller = new AbortController();
    let calls = 0;
    const urls: string[] = [];
    const sleeps: number[] = [];

    await publishCiDashboardPayload(
      { ...BASE_CONFIG, signal: controller.signal },
      TARGET,
      {
        fetchImpl: async (url) => {
          calls += 1;
          urls.push(url.pathname);
          await Promise.resolve();
          if (calls === 1) {
            throw new DOMException("The operation timed out.", "TimeoutError");
          }
          return okTrpcResponse();
        },
        sleep: async (ms) => {
          sleeps.push(ms);
          await Promise.resolve();
        },
        retryDelayMs: 25,
      },
    );

    expect(calls).toBe(2);
    expect(urls).toEqual(["/trpc/ci.ingestSample", "/trpc/ci.ingestSample"]);
    expect(sleeps).toEqual([25]);
  });

  test("retries once after HTTP 503 and succeeds", async () => {
    const controller = new AbortController();
    let calls = 0;

    await publishCiDashboardPayload(
      { ...BASE_CONFIG, signal: controller.signal },
      TARGET,
      {
        fetchImpl: async () => {
          calls += 1;
          await Promise.resolve();
          return calls === 1
            ? new Response("unavailable", { status: 503 })
            : okTrpcResponse();
        },
        sleep: async () => {
          await Promise.resolve();
        },
      },
    );

    expect(calls).toBe(2);
  });

  test("does not retry HTTP 4xx responses", async () => {
    const controller = new AbortController();
    let calls = 0;

    await expect(
      publishCiDashboardPayload(
        { ...BASE_CONFIG, signal: controller.signal },
        TARGET,
        {
          fetchImpl: async () => {
            calls += 1;
            await Promise.resolve();
            return Response.json(
              {
                error: {
                  message: "Invalid sample",
                  code: -32_600,
                  data: { code: "BAD_REQUEST", httpStatus: 400 },
                },
              },
              { status: 400 },
            );
          },
          sleep: async () => {
            await Promise.resolve();
          },
        },
      ),
    ).rejects.toThrow(
      "Hub CI collector tRPC ci.ingestSample returned HTTP 400",
    );

    expect(calls).toBe(1);
  });

  test("aborts without retrying when the activity signal is canceled", async () => {
    const controller = new AbortController();
    let calls = 0;

    await expect(
      publishCiDashboardPayload(
        { ...BASE_CONFIG, signal: controller.signal },
        TARGET,
        {
          fetchImpl: async () => {
            calls += 1;
            controller.abort(new Error("activity canceled"));
            await Promise.resolve();
            throw new DOMException("The operation was aborted.", "AbortError");
          },
          sleep: async () => {
            await Promise.resolve();
          },
        },
      ),
    ).rejects.toThrow("The operation was aborted.");

    expect(calls).toBe(1);
  });
});
