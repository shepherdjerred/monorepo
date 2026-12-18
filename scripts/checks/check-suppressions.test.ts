import { describe, expect, test } from "vitest";

import {
  isMailBoundaryViolation,
  parseStagedNames,
  reportFailures,
} from "./check-suppressions.ts";

describe("isMailBoundaryViolation", () => {
  test("rejects direct high-level sends outside the report sender", () => {
    expect(
      isMailBoundaryViolation(
        "packages/temporal/src/activities/other.ts",
        "sendMailEmail({})",
      ),
    ).toBe(true);
  });

  test("permits the shared sender and Mail adapter tests", () => {
    expect(
      isMailBoundaryViolation(
        "packages/temporal/src/activities/reports/report-delivery.ts",
        "sendMailEmail({})",
      ),
    ).toBe(false);
    expect(
      isMailBoundaryViolation(
        "packages/temporal/src/shared/infra/mail.test.ts",
        "sendMailEmail({})",
      ),
    ).toBe(false);
    expect(
      isMailBoundaryViolation(
        String.raw`packages\temporal\src\shared\infra\mail.ts`,
        "sendMailEmail({})",
      ),
    ).toBe(false);
  });
});

describe("staged mode", () => {
  test("judges every staged path, deletions included", () => {
    expect([
      ...parseStagedNames("packages/a/x.ts\0packages/a/removed.sh\0"),
    ]).toEqual(["packages/a/x.ts", "packages/a/removed.sh"]);
    expect(parseStagedNames("").size).toBe(0);
  });
});

describe("reportFailures", () => {
  test("points at the reviewed baseline, never at skipping the hook", () => {
    const report = reportFailures([
      "go-suppressions found in unallowed file: x.go (1 occurrences)",
    ]).join("\n");
    expect(report).toContain("x.go");
    expect(report).toContain(".quality-baseline.json");
    expect(report).not.toContain("--no-verify");
  });
});
