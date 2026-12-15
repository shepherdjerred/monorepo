import type { CoverageScope, TestClass, TriggerKind } from "./ingest-schema.ts";

export const TEST_CLASS_ORDER: readonly TestClass[] = [
  "unit",
  "integration",
  "browser",
  "e2e",
  "smoke",
  "design-audit",
];

export const TRIGGER_ORDER: readonly TriggerKind[] = [
  "pr",
  "main",
  "nightly",
  "local",
];

export const COVERAGE_SCOPE_ORDER: readonly CoverageScope[] = [
  "unit",
  "browser",
  "extended",
];

export function deriveTestClass(workflow: string): TestClass {
  if (workflow === "verify-extended") {
    return "integration";
  }
  if (workflow === "verify-browser-coverage-nightly") {
    return "browser";
  }
  if (workflow === "playwright-e2e" || workflow === "playwright-media-e2e") {
    return "e2e";
  }
  if (
    workflow === "alert-dashboard-sqlite" ||
    workflow === "docker-e2e" ||
    workflow === "paper-smoke-nightly"
  ) {
    return "smoke";
  }
  if (
    workflow === "design-audit-nightly" ||
    workflow.startsWith("scout-design-audit")
  ) {
    return "design-audit";
  }
  return "unit";
}

export function deriveTrigger(
  workflow: string,
  event: string,
  branch: string,
): TriggerKind {
  if (event === "local") {
    return "local";
  }
  if (
    workflow === "verify-extended" ||
    event === "cron" ||
    event === "manual" ||
    workflow.endsWith("-nightly")
  ) {
    return "nightly";
  }
  if (event === "pull_request" || event === "pull_request_closed") {
    return "pr";
  }
  if (event === "push" || branch === "main") {
    return "main";
  }
  return "local";
}

export function deriveCoverageScope(workflow: string): CoverageScope {
  if (workflow === "verify-extended") {
    return "extended";
  }
  if (workflow === "verify-browser-coverage-nightly") {
    return "browser";
  }
  return "unit";
}

export function parseTestClass(value: string): TestClass {
  switch (value) {
    case "unit":
    case "integration":
    case "browser":
    case "e2e":
    case "smoke":
    case "design-audit":
      return value;
    default:
      return "unit";
  }
}

export function parseTriggerKind(value: string): TriggerKind {
  switch (value) {
    case "pr":
    case "main":
    case "nightly":
    case "local":
      return value;
    default:
      return "main";
  }
}

export function parseCoverageScope(value: string): CoverageScope {
  switch (value) {
    case "unit":
    case "extended":
    case "browser":
      return value;
    default:
      return "unit";
  }
}
