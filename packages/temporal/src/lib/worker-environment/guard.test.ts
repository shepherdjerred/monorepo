import { expect, test } from "vitest";
import {
  assertEnvironmentPrivate,
  checkIsRequired,
  processAncestry,
} from "./guard.ts";

// The image smoke test runs the real check on Linux, under tini.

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
    assertEnvironmentPrivate([42, 1], () => "ready\n");
  }).not.toThrow();
});

test("names the processes that a child can read", () => {
  expect(() => {
    assertEnvironmentPrivate([42, 1], () => "ready\n42\n1\n");
  }).toThrow("visible to its child processes through process 42, 1");
});

test("does not take a probe that could not read anything for a safe result", () => {
  for (const output of ["", "42\n"]) {
    expect(() => {
      assertEnvironmentPrivate([42, 1], () => output);
    }).toThrow("Could not check");
  }
});

test("stops a deployed worker, but not the ones that must start", () => {
  expect(checkIsRequired("agent", "prod")).toBe(true);
  expect(checkIsRequired("scout", "beta")).toBe(true);
  expect(checkIsRequired("all", "dev")).toBe(false);
  for (const role of [
    "delivery",
    "delivery-platform",
    "delivery-workflows",
    "maintenance",
  ] as const) {
    expect(checkIsRequired(role, "prod")).toBe(false);
  }
});
