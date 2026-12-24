import { describe, expect, it } from "vitest";
import {
  parseWorkerRole,
  workerRoleRunsAgent,
  workerRoleRunsGlitter,
  workerRoleRunsMaintenance,
} from "./worker-role.ts";

describe("Temporal worker role", () => {
  it("requires an explicit role", () => {
    expect(() => parseWorkerRole(undefined)).toThrow();
  });

  it.each([
    "all",
    "agent",
    "billing",
    "control",
    "delivery",
    "delivery-platform",
    "etcd-backup",
    "glitter",
    "glitter-context",
    "discord-archive",
    "home",
    "infra",
    "maintenance",
    "repo",
    "merge",
    "reports",
    "scout",
    "workflows",
  ])("accepts the %s role", (role) => {
    expect(parseWorkerRole(role)).toBe(role);
  });

  it("fails fast for an unknown role", () => {
    expect(() => parseWorkerRole("unknown")).toThrow();
  });

  it("maps roles to their isolated worker groups", () => {
    expect(workerRoleRunsAgent("all")).toBe(true);
    expect(workerRoleRunsGlitter("all")).toBe(true);
    expect(workerRoleRunsAgent("agent")).toBe(true);
    expect(workerRoleRunsGlitter("glitter")).toBe(true);
    expect(workerRoleRunsMaintenance("all")).toBe(true);
    expect(workerRoleRunsMaintenance("maintenance")).toBe(true);
    expect(workerRoleRunsMaintenance("glitter")).toBe(false);
  });
});
