import { describe, expect, test, vi } from "vitest";
import {
  createControlledPosthogExport,
  waitForControlledPosthogExport,
} from "./posthog-catchup-controlled.ts";

const runId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const range = { start: "2026-12-06T00:00:00Z", end: "2026-12-07T00:00:00Z" };
const signal = new AbortController().signal;

describe("controlled PostHog export", () => {
  test("creates exactly one bounded unfiltered events export", async () => {
    const fetchFn = vi.fn(
      (_input: string | URL | Request, _init?: RequestInit) =>
        Promise.resolve(Response.json({ id: runId }, { status: 202 })),
    );
    expect(
      await createControlledPosthogExport({
        projectId: 1,
        apiKey: "fixture",
        range,
        signal,
        fetchFn,
      }),
    ).toBe(runId);
    const call = fetchFn.mock.calls[0];
    // The request never includes a caller-controlled include/exclude filter.
    expect(call?.[1]).toMatchObject({ method: "POST", redirect: "error" });
    const init = call?.[1];
    if (typeof init?.body !== "string")
      throw new TypeError("expected JSON request body");
    expect(JSON.parse(init.body)).toEqual({
      model: "events",
      file: { format: "JSONLines", compression: "gzip" },
      data_interval_start: range.start,
      data_interval_end: range.end,
    });
  });

  test("does not retry an indeterminate or malformed create response", async () => {
    for (const fetchFn of [
      vi.fn(() => Promise.reject(new Error("sensitive upstream body"))),
      vi.fn(() =>
        Promise.resolve(Response.json({ id: "invalid" }, { status: 202 })),
      ),
    ]) {
      await expect(
        createControlledPosthogExport({
          projectId: 1,
          apiKey: "fixture",
          range,
          signal,
          fetchFn,
        }),
      ).rejects.toThrow("inspect PostHog before retrying");
      expect(fetchFn).toHaveBeenCalledTimes(1);
    }
  });

  test("waits only for known running statuses and fails closed otherwise", async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ status: "Running" }))
      .mockResolvedValueOnce(Response.json({ status: "Completed" }));
    const delay = vi.fn(() => Promise.resolve());
    await waitForControlledPosthogExport({
      projectId: 1,
      runId,
      apiKey: "fixture",
      signal,
      fetchFn,
      delay,
    });
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(delay).toHaveBeenCalledTimes(1);
    const failed = vi.fn(() =>
      Promise.resolve(
        Response.json({ status: "Failed", error: "private upstream detail" }),
      ),
    );
    await expect(
      waitForControlledPosthogExport({
        projectId: 1,
        runId,
        apiKey: "fixture",
        signal,
        fetchFn: failed,
        delay,
      }),
    ).rejects.toThrow("did not complete successfully");
    expect(failed).toHaveBeenCalledTimes(1);
  });

  test("propagates the creation deadline without exposing upstream errors", async () => {
    const abort = new AbortController();
    const fetchFn = vi.fn(
      (_input: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new Error("sensitive detail")),
          );
        }),
    );
    const pending = createControlledPosthogExport({
      projectId: 1,
      apiKey: "fixture",
      range,
      signal: abort.signal,
      fetchFn,
    });
    abort.abort();
    await expect(pending).rejects.toThrow("outcome unknown");
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });
});
