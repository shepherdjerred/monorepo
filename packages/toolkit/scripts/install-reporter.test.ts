import { describe, expect, test } from "vitest";
import type { CapturedResult } from "#lib/spawn-capture.ts";
import {
  restartAgentReporter,
  WINDOWS_RESTART_SCRIPT,
} from "./install-reporter.ts";
import type { InstallPlatform } from "./install-core.ts";

const TARGET = "gui/501/com.jerred.agent-reporter";

function result(overrides: Partial<CapturedResult> = {}): CapturedResult {
  return { exitCode: 0, stdout: "", stderr: "", ...overrides };
}

function restart(platform: InstallPlatform, results: CapturedResult[]) {
  const calls: string[][] = [];
  const outcome = restartAgentReporter({
    platform,
    binary: "/home/test/.local/bin/toolkit",
    uid: 501,
    run: async (argv) => {
      calls.push([...argv]);
      const next = results.shift();
      if (next === undefined) throw new Error("unexpected command");
      return next;
    },
  });
  return { calls, outcome };
}

describe("macOS", () => {
  test("kickstarts a loaded reporter", async () => {
    const { calls, outcome } = restart("darwin", [result(), result()]);
    expect(await outcome).toBe(
      "Restarted agent reporter com.jerred.agent-reporter",
    );
    expect(calls).toEqual([
      ["launchctl", "print", TARGET],
      ["launchctl", "kickstart", "-k", TARGET],
    ]);
  });

  test.each([112, 113])(
    "skips when launchctl exits %i because nothing is loaded",
    async (exitCode) => {
      const { calls, outcome } = restart("darwin", [result({ exitCode })]);
      expect(await outcome).toContain("is not loaded");
      expect(calls).toHaveLength(1);
    },
  );

  test("reports a failed kickstart and that the binary was installed", async () => {
    const { outcome } = restart("darwin", [
      result(),
      result({ exitCode: 1, stderr: "Operation not permitted\n" }),
    ]);
    await expect(outcome).rejects.toThrow(
      /toolkit WAS installed to \/home\/test\/\.local\/bin\/toolkit, but restarting.*Operation not permitted/u,
    );
  });

  test("does not mistake another launchctl failure for a missing reporter", async () => {
    const { outcome } = restart("darwin", [result({ exitCode: 5 })]);
    await expect(outcome).rejects.toThrow(/WAS installed.*exit code 5/u);
  });
});

describe("Windows", () => {
  test("runs the restart script and reports success", async () => {
    const { calls, outcome } = restart("win32", [
      result({ stdout: "restarted\r\n" }),
    ]);
    expect(await outcome).toBe(
      "Restarted agent reporter task ToolkitAgentReporter",
    );
    expect(calls[0]?.[0]).toBe("pwsh");
    const encoded = calls[0]?.at(-1) ?? "";
    expect(Buffer.from(encoded, "base64").toString("utf16le")).toBe(
      WINDOWS_RESTART_SCRIPT,
    );
  });

  test("waits for the old reporter to exit before starting the task", () => {
    const stop = WINDOWS_RESTART_SCRIPT.indexOf("Stop-ScheduledTask");
    const wait = WINDOWS_RESTART_SCRIPT.indexOf("$old -contains");
    const start = WINDOWS_RESTART_SCRIPT.indexOf("Start-ScheduledTask");
    expect(stop).toBeGreaterThan(0);
    expect(wait).toBeGreaterThan(stop);
    expect(start).toBeGreaterThan(wait);
  });

  test.each([
    ["not-installed", "is not installed"],
    ["disabled", "is disabled"],
  ])("skips when the task is %s", async (stdout, message) => {
    const { outcome } = restart("win32", [result({ stdout })]);
    expect(await outcome).toContain(message);
  });

  test("reports an old process that will not exit", async () => {
    const { outcome } = restart("win32", [
      result({
        exitCode: 1,
        stderr: "the old reporter is still running (PID 42)",
      }),
    ]);
    await expect(outcome).rejects.toThrow(/WAS installed.*PID 42/u);
  });

  test("rejects output it does not recognise", async () => {
    const { outcome } = restart("win32", [result({ stdout: "" })]);
    await expect(outcome).rejects.toThrow(/WAS installed.*unexpected/u);
  });
});

test("Linux has no reporter service to restart", async () => {
  const { calls, outcome } = restart("linux", []);
  expect(await outcome).toContain("Skipped");
  expect(calls).toEqual([]);
});
