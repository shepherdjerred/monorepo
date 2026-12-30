import { expect, test, vi } from "vitest";
import { WorkerRoleSchema } from "#shared/infra/worker-role.ts";
import {
  assertEnvironmentPrivate,
  checkMode,
  keepEnvironmentPrivate,
  processAncestry,
} from "./guard.ts";

// The image smoke test runs the real check on Linux, under tini.

test("checks every process between the worker and the first one", () => {
  const parents = new Map([
    [42, 7],
    [7, 1],
    [1, 0],
  ]);
  expect(
    processAncestry(
      42,
      (pid) => `Name:\tx\nPPid:\t${String(parents.get(pid))}\nUid:\t1000\n`,
    ),
  ).toEqual([42, 7, 1]);
});

test("stops when a parent cannot be found", () => {
  expect(() => processAncestry(42, () => "Name:\tx\n")).toThrow(
    "Cannot find the parent of process 42",
  );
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
  expect(checkMode("promotion", "prod")).toBe("require");
  expect(checkMode("scout", "beta")).toBe("require");
  expect(checkMode("all", "dev")).toBe("report");
  for (const role of [
    "delivery",
    "delivery-platform",
    "delivery-workflows",
  ] as const) {
    expect(checkMode(role, "prod")).toBe("report");
  }
});

test("leaves only the maintenance worker unchecked, in every namespace", () => {
  for (const namespace of ["prod", "beta", "dev"]) {
    expect(
      WorkerRoleSchema.options.filter(
        (role) => checkMode(role, namespace) === "unchecked",
      ),
    ).toEqual(["maintenance"]);
  }
});

test("every worker closes its environment, and all but maintenance check it", () => {
  for (const role of WorkerRoleSchema.options) {
    const steps: string[] = [];
    keepEnvironmentPrivate(role, "prod", {
      platform: "linux",
      close: () => steps.push("close"),
      check: () => steps.push("check"),
    });
    expect(steps, role).toEqual(
      role === "maintenance" ? ["close"] : ["close", "check"],
    );
  }
});

function failToClose(): void {
  throw new Error("prctl(PR_SET_DUMPABLE) failed");
}

test("maintenance reports that it could not close its environment, and starts", () => {
  const log = vi.spyOn(console, "error").mockImplementation(vi.fn());
  try {
    keepEnvironmentPrivate("maintenance", "prod", {
      platform: "linux",
      close: failToClose,
    });
    expect(log).toHaveBeenCalledOnce();
    expect(log.mock.calls[0]?.[0]).toContain("prctl(PR_SET_DUMPABLE) failed");
    expect(() => {
      keepEnvironmentPrivate("promotion", "prod", {
        platform: "linux",
        close: failToClose,
      });
    }).toThrow("prctl(PR_SET_DUMPABLE) failed");
  } finally {
    log.mockRestore();
  }
});
