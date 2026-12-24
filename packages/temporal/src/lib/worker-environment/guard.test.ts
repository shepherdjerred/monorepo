import { expect, test } from "vitest";
import { assertEnvironmentsHidden, processAncestry } from "./guard.ts";

// The image smoke test runs the real thing on Linux, under tini.

test("checks every process between the worker and the first one", async () => {
  const parents = new Map([
    [42, 7],
    [7, 1],
    [1, 0],
  ]);
  await expect(
    processAncestry(42, (pid) =>
      Promise.resolve(
        `Name:\tx\nPPid:\t${String(parents.get(pid))}\nUid:\t1000\n`,
      ),
    ),
  ).resolves.toEqual([42, 7, 1]);
});

test("stops when a parent cannot be found", async () => {
  await expect(
    processAncestry(42, () => Promise.resolve("Name:\tx\n")),
  ).rejects.toThrow("Cannot find the parent of process 42");
});

test("accepts processes that a child cannot read", () => {
  expect(() => {
    assertEnvironmentsHidden([42, 1], () => "ready\n");
  }).not.toThrow();
});

test("names the processes that a child can read", () => {
  expect(() => {
    assertEnvironmentsHidden([42, 1], () => "ready\n42\n1\n");
  }).toThrow("Child processes can read gateway keys from /proc/42, /proc/1.");
});

test("does not take a probe that never ran for a safe result", () => {
  expect(() => {
    assertEnvironmentsHidden([42, 1], () => "");
  }).toThrow("Could not check");
});
