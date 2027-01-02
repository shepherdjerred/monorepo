import type * as FsPromises from "node:fs/promises";
import { afterEach, describe, expect, test, vi } from "vitest";
import { createLogger } from "#src/logger.ts";

const { appendFile } = vi.hoisted(() => ({
  appendFile: vi.fn<(path: string, line: string) => Promise<void>>(),
}));

vi.mock("node:fs/promises", async (importOriginal) => ({
  ...(await importOriginal<typeof FsPromises>()),
  appendFile,
}));

describe("createLogger", () => {
  afterEach(() => {
    appendFile.mockClear();
    vi.restoreAllMocks();
  });

  test("masks nested credentials on stdout and in the file transport", () => {
    const output = vi.spyOn(console, "log").mockReturnValue();
    const headers = { "X-Riot-Token": "synthetic-private-value" };
    const error = new Error("request failed", { cause: { headers } });
    createLogger("logger-test").error("retry failed", error, {
      request: { headers, Authorization: "synthetic-private-value" },
    });

    expect(appendFile).toHaveBeenCalledOnce();
    const stdout = output.mock.calls.flat().map(String).join("\n");
    const file = appendFile.mock.calls[0]?.[1];
    for (const line of [stdout, file]) {
      expect(line).toContain("retry failed");
      expect(line).toContain("[***]");
      expect(line).not.toContain("synthetic-private-value");
    }
    expect(headers["X-Riot-Token"]).toBe("synthetic-private-value");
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
