import { beforeEach, expect, test, vi } from "vitest";

const captureException = vi.hoisted(() => vi.fn());
vi.mock("@sentry/browser", () => ({ captureException }));

import { createConsoleQueryClient } from "./query.ts";

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("navigator", { onLine: true });
});

function failure(httpStatus: number): Error {
  return Object.assign(new Error("Request failed"), { data: { httpStatus } });
}

test("reports a failed query once, after its retries, and calls the console's own handler", async () => {
  const onQueryError = vi.fn();
  const client = createConsoleQueryClient(
    { queries: { retryDelay: 0 } },
    onQueryError,
  );
  const error = failure(500);
  const queryFn = vi.fn(() => Promise.reject(error));
  const fetch = () => client.query({ queryKey: ["issues"], queryFn, retry: 1 });
  await expect(fetch()).rejects.toBe(error);
  expect(queryFn).toHaveBeenCalledTimes(2);
  await expect(fetch()).rejects.toBe(error);
  expect(captureException).toHaveBeenCalledExactlyOnceWith(
    error,
    expect.objectContaining({
      contexts: {
        failed_request: { kind: "query", key: '["issues"]', status: 500 },
      },
    }),
  );
  expect(onQueryError).toHaveBeenCalledTimes(2);
});

test("reports a failed mutation, but not one the server refused", async () => {
  const client = createConsoleQueryClient();
  const run = (error: Error) =>
    client
      .getMutationCache()
      .build(client, {
        mutationKey: ["issues", "save"],
        mutationFn: () => Promise.reject(error),
      })
      .execute(undefined);
  await expect(run(failure(409))).rejects.toThrow("Request failed");
  expect(captureException).not.toHaveBeenCalled();
  await expect(run(failure(500))).rejects.toThrow("Request failed");
  expect(captureException).toHaveBeenCalledOnce();
});
