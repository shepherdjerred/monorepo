import path from "node:path";
import { describe, expect, test, vi } from "vitest";
import { runCheckCommand } from "#handlers/check/index.ts";

describe("toolkit check handler", () => {
  test("prints help for missing subcommand or --help", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(vi.fn());
    try {
      expect(await runCheckCommand(undefined, [])).toBe(0);
      expect(await runCheckCommand("--help", [])).toBe(0);
      expect(await runCheckCommand("conventions", ["--help"])).toBe(0);
      expect(logSpy).toHaveBeenCalled();
    } finally {
      logSpy.mockRestore();
    }
  });

  test("rejects unknown subcommand with exit code 2", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(vi.fn());
    const logSpy = vi.spyOn(console, "log").mockImplementation(vi.fn());
    try {
      expect(await runCheckCommand("bogus", [])).toBe(2);
      expect(errSpy).toHaveBeenCalledWith("Unknown check subcommand: bogus");
    } finally {
      errSpy.mockRestore();
      logSpy.mockRestore();
    }
  });

  test("dispatches conventions to check-platform-conventions.ts with forwarded args", async () => {
    const runScript = vi.fn(() => Promise.resolve(0));
    const exitCode = await runCheckCommand(
      "conventions",
      ["--json", "--gate", "onepassword"],
      {
        resolveRepoRoot: () => Promise.resolve("/repo"),
        runScript,
      },
    );
    expect(exitCode).toBe(0);
    expect(runScript).toHaveBeenCalledWith(
      [
        "bun",
        "--no-install",
        path.join(
          "/repo",
          "scripts",
          "checks",
          "platform-conventions",
          "index.ts",
        ),
        "--json",
        "--gate",
        "onepassword",
      ],
      "/repo",
    );
  });

  test("returns exit code 2 when outside a monorepo checkout", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(vi.fn());
    try {
      const exitCode = await runCheckCommand("conventions", [], {
        resolveRepoRoot: () => Promise.resolve(null),
      });
      expect(exitCode).toBe(2);
    } finally {
      errSpy.mockRestore();
    }
  });
});
