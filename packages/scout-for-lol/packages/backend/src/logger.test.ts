import { afterEach, describe, expect, test, vi } from "vitest";
import { createLogger } from "#src/logger.ts";

describe("createLogger", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test.each([
    ["info", "INFO"],
    ["warn", "WARN"],
    ["error", "ERROR"],
    ["fatal", "FATAL"],
  ] as const)(
    "writes %s lines with a level field before the message",
    (method, level) => {
      const output = vi.spyOn(console, "log").mockReturnValue();
      // "info" in the message must not be the only level hint in the line.
      createLogger("logger-test")[method]("summoner info lookup failed");

      expect(output).toHaveBeenCalledOnce();
      const line = String(output.mock.calls[0]?.[0]);
      expect(line).toMatch(
        new RegExp(String.raw`^\S+ \S+ level=${level} \[logger-test\] `, "u"),
      );
      expect(line).toContain("summoner info lookup failed");
    },
  );
});
