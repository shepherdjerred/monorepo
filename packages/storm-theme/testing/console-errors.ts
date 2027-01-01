import { afterEach, beforeEach, expect, vi } from "vitest";

/** Fails a test that logs an error, as React does for invalid markup. */
export function failOnConsoleErrors(): void {
  let consoleError = vi.spyOn(console, "error");
  beforeEach(() => {
    consoleError = vi.spyOn(console, "error");
  });
  afterEach(() => {
    expect(consoleError).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });
}
