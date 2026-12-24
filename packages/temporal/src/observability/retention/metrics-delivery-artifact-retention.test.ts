import { expect, test } from "vitest";
import { retentionPolicy } from "#activities/maintenance/delivery-artifact-retention/test-fixtures.ts";
import type { ArtifactRetentionReport } from "#shared/delivery-artifact-retention/types.ts";
import { register } from "#observability/metrics.ts";
import { publishRetentionGauges } from "./metrics-delivery-artifact-retention.ts";

const total = (verdict: ArtifactRetentionReport["totals"][number]["verdict"]) =>
  ({ prefix: "sites/wiki", verdict, objects: 2, bytes: 20 }) as const;

function report(
  overrides: Partial<ArtifactRetentionReport>,
): ArtifactRetentionReport {
  return {
    policy: retentionPolicy(),
    mode: "report",
    evaluatedAt: "2026-01-01T00:00:00.000Z",
    startedAt: "2026-01-01T00:00:00.000Z",
    minimumAgeDays: 14,
    rollbackWindowDays: 14,
    dryRun: false,
    blocked: [],
    totals: [],
    candidates: { objects: 0, bytes: 0 },
    selected: { objects: 0, bytes: 0 },
    deleted: { objects: 0, bytes: 0 },
    ...overrides,
  };
}

test("exports each verdict under its state and clears what a run no longer sees", async () => {
  publishRetentionGauges(
    report({
      totals: [
        total("accepted"),
        total("too-young"),
        total("candidate-unregistered"),
      ],
    }),
  );
  const first = await register.metrics();
  for (const [state, verdict] of [
    ["retained", "accepted"],
    ["too-young", "too-young"],
    ["candidate", "candidate-unregistered"],
  ] as const)
    for (const [name, value] of [
      ["objects", 2],
      ["bytes", 20],
    ] as const)
      expect(first).toContain(
        `delivery_artifact_retention_${name}{prefix="sites/wiki",verdict="${verdict}",state="${state}",component="temporal-worker"} ${String(value)}`,
      );
  expect(first).toContain(
    'delivery_artifact_retention_failed{component="temporal-worker"} 0',
  );
  publishRetentionGauges(
    report({ totals: [total("accepted")], failure: "blocked" }),
  );
  const second = await register.metrics();
  expect(second).not.toContain('state="candidate"');
  expect(second).toContain(
    'delivery_artifact_retention_failed{component="temporal-worker"} 1',
  );
});
