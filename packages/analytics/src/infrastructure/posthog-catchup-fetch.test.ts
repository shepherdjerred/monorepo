import { gzipSync } from "node:zlib";
import { describe, expect, test, vi } from "vitest";
import { fetchPosthogCompletedExport } from "./posthog-catchup-fetch.ts";

const runId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const partId = "11111111-1111-4111-8111-111111111111";
const range = { start: "2026-12-06T00:00:00Z", end: "2026-12-07T00:00:00Z" };
const token = "fixture-token";
const status = {
  status: "Completed",
  files: [partId],
  records_completed: 1,
};

describe("PostHog completed export download", () => {
  test("accepts the raw completed response for an empty export", async () => {
    const fetchFn = vi.fn(() =>
      Promise.resolve(
        Response.json({ status: "Completed", files: [], records_completed: 0 }),
      ),
    );
    const result = await fetchPosthogCompletedExport({
      runId,
      projectId: 1,
      apiKey: token,
      range,
      fetchFn,
    });
    expect(result.receipt.id).toBe(runId);
    expect(result.parts).toEqual([]);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });
  test("aborts a stalled request and a stalled file stream without leaking the signed URL", async () => {
    for (const stallAt of [1, 3]) {
      let calls = 0;
      let signal: AbortSignal | null | undefined;
      const fetchFn = (
        _input: string | URL | Request,
        init?: RequestInit,
      ): Promise<Response> => {
        calls += 1;
        signal = init?.signal;
        if (calls === stallAt && stallAt === 1)
          return new Promise((_resolve, reject) => {
            signal?.addEventListener("abort", () =>
              reject(new Error("aborted")),
            );
          });
        if (calls === 1) return Promise.resolve(Response.json(status));
        if (calls === 2)
          return Promise.resolve(
            new Response(null, {
              status: 302,
              headers: {
                location: "https://bucket.s3.amazonaws.com/file?secret=fixture",
              },
            }),
          );
        return Promise.resolve(
          new Response(
            new ReadableStream({
              pull: () =>
                new Promise((_resolve, reject) => {
                  signal?.addEventListener("abort", () =>
                    reject(new Error("aborted")),
                  );
                }),
            }),
          ),
        );
      };
      await expect(
        fetchPosthogCompletedExport({
          runId,
          projectId: 1,
          apiKey: token,
          range,
          fetchFn,
          timeoutMs: 10,
        }),
      ).rejects.toThrow("PostHog export deadline exceeded");
      expect(signal?.aborted).toBe(true);
      expect(calls).toBe(stallAt);
    }
  });
  test("uses credentials only for the API and reads the signed gzip file", async () => {
    const requests: { url: string; init: RequestInit | undefined }[] = [];
    const fetchFn = vi.fn(
      (input: string | URL | Request, init?: RequestInit) => {
        const url =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.href
              : input.url;
        requests.push({ url, init });
        if (requests.length === 1)
          return Promise.resolve(Response.json(status));
        if (requests.length === 2)
          return Promise.resolve(
            new Response(null, {
              status: 302,
              headers: {
                location:
                  "https://bucket.s3.amazonaws.com/file?signature=fixture",
              },
            }),
          );
        return Promise.resolve(new Response(gzipSync("{}\n")));
      },
    );
    const result = await fetchPosthogCompletedExport({
      runId,
      projectId: 1,
      apiKey: token,
      range,
      fetchFn,
    });
    expect(new TextDecoder().decode(result.parts[0]?.bytes)).toBe("{}\n");
    expect(new Headers(requests[0]?.init?.headers).get("authorization")).toBe(
      `Bearer ${token}`,
    );
    expect(new Headers(requests[1]?.init?.headers).get("authorization")).toBe(
      `Bearer ${token}`,
    );
    expect(new Headers(requests[2]?.init?.headers).has("authorization")).toBe(
      false,
    );
    expect(requests[2]?.init?.redirect).toBe("error");
    expect(requests[2]?.init?.credentials).toBe("omit");
  });
  test("refuses incomplete status and redirects outside the supported HTTPS S3 host", async () => {
    const running = vi.fn(() =>
      Promise.resolve(Response.json({ ...status, status: "Running" })),
    );
    await expect(
      fetchPosthogCompletedExport({
        runId,
        projectId: 1,
        apiKey: token,
        range,
        fetchFn: running,
      }),
    ).rejects.toThrow();
    let calls = 0;
    const foreign = vi.fn(() => {
      calls += 1;
      return Promise.resolve(
        calls === 1
          ? Response.json(status)
          : new Response(null, {
              status: 302,
              headers: { location: "https://elsewhere.invalid/signed" },
            }),
      );
    });
    await expect(
      fetchPosthogCompletedExport({
        runId,
        projectId: 1,
        apiKey: token,
        range,
        fetchFn: foreign,
      }),
    ).rejects.toThrow("unsupported");
    expect(calls).toBe(2);
  });
  test("does not expose signed URL or upstream error bodies in errors", async () => {
    let calls = 0;
    const broken = vi.fn(() => {
      calls += 1;
      if (calls === 1) return Promise.resolve(Response.json(status));
      if (calls === 2)
        return Promise.resolve(
          new Response(null, {
            status: 302,
            headers: {
              location: "https://bucket.s3.amazonaws.com/file?secret=fixture",
            },
          }),
        );
      return Promise.reject(new Error("secret=fixture"));
    });
    await expect(
      fetchPosthogCompletedExport({
        runId,
        projectId: 1,
        apiKey: token,
        range,
        fetchFn: broken,
      }),
    ).rejects.toThrow("PostHog export request failed");
  });
});
