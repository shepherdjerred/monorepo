import { afterEach, describe, expect, test, vi } from "vitest";

const sentry = vi.hoisted(() => ({ captureException: vi.fn() }));
vi.mock("@sentry/bun", () => sentry);

import { reportError } from "./log.ts";

afterEach(() => {
  vi.restoreAllMocks();
  sentry.captureException.mockReset();
});

describe("unexpected error reporting", () => {
  test("reports the original exception with its source and keeps the structured log", () => {
    const log = vi.spyOn(console, "error").mockImplementation(vi.fn());
    const error = new Error("failure");
    reportError(error, "artifacts_upload_failed", { attempts: 2 });
    expect(sentry.captureException).toHaveBeenCalledOnce();
    expect(sentry.captureException).toHaveBeenCalledWith(error, {
      tags: { source: "artifacts_upload_failed" },
    });
    expect(JSON.parse(String(log.mock.calls[0]?.[0]))).toEqual({
      message: "artifacts_upload_failed",
      attempts: 2,
      errorType: "Error",
      error: "failure",
    });
  });
});
