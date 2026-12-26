import { expect, test } from "vitest";
import {
  containerFaults,
  FaultPodSchema,
} from "@shepherdjerred/ops-clients/kubernetes-container-faults.ts";

const ENDED = "2026-12-26T01:00:00Z";

function faultsOf(
  status: Record<string, unknown>,
  kind: "containerStatuses" | "initContainerStatuses" = "containerStatuses",
) {
  const container = { name: "app", image: "docker.io/shepherdjerred/app:1" };
  return containerFaults(
    FaultPodSchema.parse({
      metadata: { uid: "uid-1", name: "app-1", namespace: "app" },
      spec: { containers: [container], initContainers: [container] },
      status: { [kind]: [{ name: "app", restartCount: 2, ...status }] },
    }),
  ).map(({ reason, exitCode, finishedAt }) => ({
    reason,
    exitCode,
    finishedAt,
  }));
}

const ended = (reason: string, exitCode: number) => ({
  lastState: { terminated: { reason, exitCode, finishedAt: ENDED } },
});

test.each([
  ["out of memory", ended("OOMKilled", 137), "OOMKilled", 137],
  ["killed", ended("Error", 137), "Killed", 137],
  ["segfault", ended("Error", 139), "CrashedBySignal", 139],
])("reports a container that ended: %s", (_name, status, reason, exitCode) => {
  expect(faultsOf(status)).toEqual([{ reason, exitCode, finishedAt: ENDED }]);
});

test("reports a stuck container with the exit code of its last run", () => {
  expect(
    faultsOf({
      state: { waiting: { reason: "CrashLoopBackOff" } },
      ...ended("Error", 1),
    }),
  ).toEqual([
    { reason: "CrashLoopBackOff", exitCode: 1, finishedAt: undefined },
  ]);
});

test("a failed init container is a fault, a failed process reports itself", () => {
  expect(faultsOf(ended("Error", 1), "initContainerStatuses")).toMatchObject([
    { reason: "InitFailed", exitCode: 1 },
  ]);
  expect(faultsOf(ended("Error", 1))).toEqual([]);
});

test.each([
  ["a node restart", ended("Unknown", 255)],
  ["a clean exit", ended("Completed", 0)],
  [
    "a container that is starting",
    { state: { waiting: { reason: "Pulling" } } },
  ],
  ["a healthy container", {}],
])("%s is not a fault", (_name, status) => {
  expect(faultsOf(status)).toEqual([]);
});
