import { expect, test } from "vitest";
import { getErrorsRuleGroups } from "./errors.ts";

test("canonical identity conflicts alert independently of Errors ingestion", () => {
  const rule = getErrorsRuleGroups()
    .flatMap((group) => group.rules ?? [])
    .find((candidate) => candidate.alert === "ErrorsCanonicalProjectConflict");
  expect(rule?.expr.value).toBe("errors_canonical_project_conflicts > 0");
  expect(rule?.labels?.["severity"]).toBe("critical");
});
