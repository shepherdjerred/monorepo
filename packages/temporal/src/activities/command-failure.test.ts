import { describe, expect, test } from "vitest";
import {
  classifyCommandFailure,
  isTransientCommandError,
  type CommandFailureReason,
} from "./command-failure.ts";
import { createLookupCommandRunner } from "./renovate/ranking.ts";

describe("classifyCommandFailure", () => {
  test.each<[CommandFailureReason, string, number]>([
    ["disk-full", "ENOSPC: no space left on device, write", 1],
    ["disk-full", 'NoSpaceLeft: Fail extracting tarball for "typescript"', 1],
    ["disk-full", "fatal: write error: No space left on device", 128],
    ["disk-full", "fatal: write error. Out of diskspace", 128],
    ["killed", "", 137],
    ["killed", "FATAL ERROR: JavaScript heap out of memory", 134],
    [
      "frozen-lockfile",
      "error: lockfile had changes, but lockfile is frozen",
      1,
    ],
    ["authentication", "error: GET https://npm.example/left-pad - 401", 1],
    ["authentication", "The requested URL returned error: 403", 128],
    ["network", "error: GET https://npm.example/left-pad - 503", 1],
    ["network", "error: GET https://npm.example/left-pad - 429", 1],
    [
      "network",
      "error: ConnectionRefused downloading package manifest left-pad",
      1,
    ],
    ["network", "fatal: Could not resolve host: github.com", 128],
    ["unknown", "error: left-pad@9.9.9 failed to resolve", 1],
  ])("reports %s for %s", (reason, stderr, exitCode) => {
    expect(classifyCommandFailure({ stdout: "", stderr, exitCode })).toBe(
      reason,
    );
  });
});

describe("isTransientCommandError", () => {
  test.each([
    ['Fail extracting tarball for "left-pad"', true],
    ["read ECONNRESET", true],
    ["lockfile had changes, but lockfile is frozen", false],
    ['ENOSPC: Fail extracting tarball for "left-pad"', false],
  ])("reads an unclassified error's text: %s", (message, expected) => {
    expect(isTransientCommandError(new Error(message))).toBe(expected);
  });
});

describe("Renovate inventory command runner", () => {
  test("names the failure without forwarding any output", async () => {
    const run = createLookupCommandRunner(import.meta.dir, undefined);
    const failure: unknown = await run(
      [
        "sh",
        "-c",
        "echo https://user:hunter2@npm.example; echo 'ENOSPC token=hunter2' >&2; exit 1",
      ],
      { cwd: import.meta.dir },
    ).catch((error: unknown) => error);
    expect(failure).toMatchObject({
      reason: "disk-full",
      message:
        "Renovate inventory command (sh -c) failed with exit 1: no space left on device.",
    });
    expect(Bun.inspect(failure)).not.toContain("npm.example");
  });
});
