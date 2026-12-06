import { describe, expect, test } from "vitest";
import { publishCiDashboardPayload } from "./activities.ts";

const BASE_CONFIG = {
  dashboardUrl: "https://hub.example.test",
  token: "test-token",
};

describe("publishCiDashboardPayload", () => {
  test("retries once after a transient timeout and succeeds", async () => {
    const controller = new AbortController();
    let calls = 0;
    const sleeps: number[] = [];

    await publishCiDashboardPayload(
      { ...BASE_CONFIG, signal: controller.signal },
      "/internal/v1/ops/ci",
      { ok: true },
      {
        fetchImpl: async () => {
          calls += 1;
          await Promise.resolve();
          if (calls === 1) {
            throw new DOMException("The operation timed out.", "TimeoutError");
          }
          return new Response(null, { status: 204 });
        },
        sleep: async (ms) => {
          sleeps.push(ms);
          await Promise.resolve();
        },
        retryDelayMs: 25,
      },
    );

    expect(calls).toBe(2);
    expect(sleeps).toEqual([25]);
  });

  test("retries once after HTTP 503 and succeeds", async () => {
    const controller = new AbortController();
    let calls = 0;

    await publishCiDashboardPayload(
      { ...BASE_CONFIG, signal: controller.signal },
      "/internal/v1/ops/ci",
      { ok: true },
      {
        fetchImpl: async () => {
          calls += 1;
          await Promise.resolve();
          return new Response(null, { status: calls === 1 ? 503 : 200 });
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
        "/internal/v1/ops/ci",
        { ok: true },
        {
          fetchImpl: async () => {
            calls += 1;
            await Promise.resolve();
            return new Response(null, { status: 400 });
          },
          sleep: async () => {
            await Promise.resolve();
          },
        },
      ),
    ).rejects.toThrow(
      "Hub CI collector POST /internal/v1/ops/ci returned HTTP 400",
    );

    expect(calls).toBe(1);
  });

  test("aborts without retrying when the activity signal is canceled", async () => {
    const controller = new AbortController();
    let calls = 0;

    await expect(
      publishCiDashboardPayload(
        { ...BASE_CONFIG, signal: controller.signal },
        "/internal/v1/ops/ci",
        { ok: true },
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
