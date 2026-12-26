import { expect, test } from "vitest";
import { recordAllowlistResult, repoPath } from "./helpers.ts";
import type { AllowlistEntry } from "./rules.ts";

const allowlist: readonly AllowlistEntry[] = [
  {
    id: "kept",
    reason: "Documented temporary migration debt",
    owner: "ws3",
    removalCondition: "Remove after migration PR lands",
  },
];

test("repoPath turns a Windows path into the allowlist's form", () => {
  expect(repoPath(String.raw`packages\hub\src\index.ts`)).toBe(
    "packages/hub/src/index.ts",
  );
});

test("recordAllowlistResult counts allowlisted observations", () => {
  const violations: string[] = [];
  const staleAllowlist: string[] = [];
  expect(
    recordAllowlistResult({
      label: "otel-trace-env",
      observed: ["kept"],
      allowlist,
      violations,
      staleAllowlist,
    }),
  ).toBe(1);
  expect(violations).toEqual([]);
  expect(staleAllowlist).toEqual([]);
});

test("recordAllowlistResult records unexpected, stale, and invalid entries", () => {
  const violations: string[] = [];
  const staleAllowlist: string[] = [];
  expect(
    recordAllowlistResult({
      label: "otel-trace-env",
      observed: ["new-gap"],
      allowlist: [
        ...allowlist,
        { id: "bad", reason: "", owner: "ws3", removalCondition: "soon" },
      ],
      violations,
      staleAllowlist,
    }),
  ).toBe(0);
  expect(violations).toEqual([
    'Allowlist entry "bad" must provide non-empty id, reason, owner, and removalCondition',
    "otel-trace-env: unexpected violation new-gap",
  ]);
  expect(staleAllowlist).toEqual([
    "otel-trace-env: stale allowlist entry bad",
    "otel-trace-env: stale allowlist entry kept",
  ]);
});
