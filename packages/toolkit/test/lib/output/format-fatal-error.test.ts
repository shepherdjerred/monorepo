import { TRPCClientError } from "@trpc/client";
import { describe, expect, it, vi } from "vitest";
import {
  formatFatalError,
  reportFatalError,
} from "#lib/output/format-fatal-error.ts";

describe("formatFatalError", () => {
  it("formats a TRPCClientError with a server code", () => {
    const error = TRPCClientError.from({
      error: {
        code: -32_003,
        message:
          'Operation "screenshot" is disabled on secret-locked browser sessions',
        data: { code: "FORBIDDEN", httpStatus: 403 },
      },
    });
    expect(formatFatalError(error)).toBe(
      'Error [FORBIDDEN]: Operation "screenshot" is disabled on secret-locked browser sessions',
    );
  });

  it("formats a TRPCClientError without a code", () => {
    const error = new TRPCClientError("Unable to connect to daemon");
    expect(formatFatalError(error)).toBe("Error: Unable to connect to daemon");
  });

  it("formats a standard Error", () => {
    expect(formatFatalError(new Error("Missing token"))).toBe(
      "Error: Missing token",
    );
  });

  it("formats a non-Error value", () => {
    expect(formatFatalError("unexpected failure")).toBe(
      "Error: unexpected failure",
    );
    expect(formatFatalError(42)).toBe("Error: 42");
  });
});

describe("reportFatalError", () => {
  it("prints clean formatted error by default", () => {
    const log = vi.fn();
    reportFatalError(new Error("boom"), { debug: false, log });
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith("Error: boom");
  });

  it("prints full error when debug mode is enabled", () => {
    const log = vi.fn();
    const error = new Error("boom");
    reportFatalError(error, { debug: true, log });
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith("Fatal error:", error);
  });
});
