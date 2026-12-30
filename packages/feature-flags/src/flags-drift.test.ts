import { describe, expect, test } from "vitest";
import { flagDeployments } from "./deployments.ts";
import {
  compareDeploymentFlags,
  describeFlagValueDrift,
  describeInvalidFlagValue,
  diffProjectedDeploymentFlags,
  FlagsDiffResponseSchema,
} from "./flags-drift.ts";
import { projectDeploymentFlags } from "./project-deployment.ts";

const delivery = flagDeployments.find(
  (deployment) => deployment.id === "delivery/prod",
);
const alertDashboard = flagDeployments.find(
  (deployment) => deployment.id === "alert-dashboard/prod",
);
const temporal = flagDeployments.find(
  (deployment) => deployment.id === "temporal/prod",
);

test("a projected document has no invalid values", () => {
  for (const deployment of flagDeployments) {
    const diff = diffProjectedDeploymentFlags(deployment, {
      revision: 1,
      flags: projectDeploymentFlags(deployment),
    });
    expect(diff.invalid).toEqual([]);
  }
});

test("invalid live variant values are reported alongside drift, not thrown", () => {
  if (delivery === undefined) throw new Error("delivery/prod missing");
  const flags = projectDeploymentFlags(delivery).map((flag) =>
    flag.key === "delivery-operator-logins" && flag.type === "variant"
      ? { ...flag, value: '["delivery/prod", 7]' }
      : flag.key === "delivery-lease-seconds" && flag.type === "variant"
        ? { ...flag, value: "soon" }
        : flag,
  );
  const diff = diffProjectedDeploymentFlags(delivery, { revision: 4, flags });
  expect(diff.drift.map((entry) => entry.key)).toEqual([
    "delivery-operator-logins",
    "delivery-lease-seconds",
  ]);
  expect(diff.invalid).toEqual([
    {
      key: "delivery-operator-logins",
      value: '["delivery/prod", 7]',
      issues: [
        {
          path: "/1",
          message: "Invalid input: expected string, received number",
        },
      ],
    },
    {
      key: "delivery-lease-seconds",
      value: "soon",
      issues: [{ path: "", message: 'Expected a decimal number, got "soon"' }],
    },
  ]);
  expect(
    FlagsDiffResponseSchema.safeParse({ deployments: [diff] }).success,
  ).toBe(true);
  expect(diff.invalid.map((entry) => describeInvalidFlagValue(entry))).toEqual([
    String.raw`delivery-operator-logins: live value "[\"delivery/prod\", 7]" fails its value schema (/1: Invalid input: expected string, received number)`,
    'delivery-lease-seconds: live value "soon" fails its value schema (Expected a decimal number, got "soon")',
  ]);
});

test("extra live keys are not schema-checked", () => {
  if (delivery === undefined) throw new Error("delivery/prod missing");
  const diff = diffProjectedDeploymentFlags(delivery, {
    revision: 1,
    flags: [
      ...projectDeploymentFlags(delivery),
      { type: "variant", key: "mail-settings", value: "{" },
    ],
  });
  expect(diff.extra).toEqual(["mail-settings"]);
  expect(diff.invalid).toEqual([]);
});

test("a diff from a Flags server without the value registry parses with no invalid values", () => {
  const parsed = FlagsDiffResponseSchema.parse({
    deployments: [
      { id: "delivery/prod", revision: 3, missing: [], extra: [], drift: [] },
    ],
  });
  expect(parsed.deployments[0]?.invalid).toEqual([]);
});

describe("runtimeManaged operational JSON variants", () => {
  test("accepts valid live-tuned merge-train-settings and temporal-code-review-settings with zero drift", () => {
    if (alertDashboard === undefined)
      throw new Error("alert-dashboard/prod missing");
    if (temporal === undefined) throw new Error("temporal/prod missing");

    const tunedMergeTrain = JSON.stringify({
      coalesceWindowSeconds: 45,
      maxBatchSize: 12,
      maxPrsPerTrain: 20,
      speculativeOverlap: false,
      trainFirst: true,
    });
    const mergeFlags = projectDeploymentFlags(alertDashboard).map((flag) =>
      flag.key === "merge-train-settings" && flag.type === "variant"
        ? { ...flag, value: tunedMergeTrain }
        : flag,
    );
    const mergeDiff = diffProjectedDeploymentFlags(alertDashboard, {
      revision: 9,
      flags: mergeFlags,
    });
    expect(mergeDiff.missing).toEqual([]);
    expect(mergeDiff.extra).toEqual([]);
    expect(mergeDiff.drift).toEqual([]);
    expect(mergeDiff.invalid).toEqual([]);
    expect(
      compareDeploymentFlags(
        mergeFlags,
        projectDeploymentFlags(alertDashboard),
      ),
    ).toEqual({ missingFlags: [], extraFlags: [], contractMismatches: [] });

    const tunedCodeReview = JSON.stringify({
      weights: {
        coderabbit: 8,
        codex: 6,
        cubic: 3,
        codeant: 2,
        qodo: 1,
        greptile: 5,
      },
      quotaCooldownSeconds: 1800,
      timeoutCooldownSeconds: 600,
      requestRetrySeconds: 300,
      providerTimeoutSeconds: 1200,
    });
    const temporalFlags = projectDeploymentFlags(temporal).map((flag) =>
      flag.key === "temporal-code-review-settings" && flag.type === "variant"
        ? { ...flag, value: tunedCodeReview }
        : flag,
    );
    const temporalDiff = diffProjectedDeploymentFlags(temporal, {
      revision: 12,
      flags: temporalFlags,
    });
    expect(temporalDiff.missing).toEqual([]);
    expect(temporalDiff.extra).toEqual([]);
    expect(temporalDiff.drift).toEqual([]);
    expect(temporalDiff.invalid).toEqual([]);
    expect(
      compareDeploymentFlags(temporalFlags, projectDeploymentFlags(temporal)),
    ).toEqual({ missingFlags: [], extraFlags: [], contractMismatches: [] });
  });

  test("still reports schema validation failures, missing flags, and type mismatches on runtimeManaged variants", () => {
    if (alertDashboard === undefined)
      throw new Error("alert-dashboard/prod missing");
    const projected = projectDeploymentFlags(alertDashboard);

    // 1. Invalid live JSON fails Zod schema validation in both diff and compare
    const invalidJsonFlags = projected.map((flag) =>
      flag.key === "merge-train-settings" && flag.type === "variant"
        ? { ...flag, value: '{"coalesceWindowSeconds":"not-a-number"}' }
        : flag,
    );
    const invalidDiff = diffProjectedDeploymentFlags(alertDashboard, {
      revision: 10,
      flags: invalidJsonFlags,
    });
    expect(invalidDiff.drift).toEqual([]);
    expect(invalidDiff.invalid).toHaveLength(1);
    expect(invalidDiff.invalid[0]?.key).toBe("merge-train-settings");
    const invalidCompare = compareDeploymentFlags(invalidJsonFlags, projected);
    expect(invalidCompare.contractMismatches).toEqual([
      expect.stringContaining("merge-train-settings: live value"),
    ]);

    // 2. Missing runtimeManaged flag still reported as missing
    const withoutSettings = projected.filter(
      (flag) => flag.key !== "merge-train-settings",
    );
    const missingDiff = diffProjectedDeploymentFlags(alertDashboard, {
      revision: 10,
      flags: withoutSettings,
    });
    expect(missingDiff.missing.map((flag) => flag.key)).toEqual([
      "merge-train-settings",
    ]);
    expect(
      compareDeploymentFlags(withoutSettings, projected).missingFlags,
    ).toEqual(["merge-train-settings"]);

    // 3. Wrong type (boolean instead of variant) still reported as drift
    const wrongTypeFlags = projected.map((flag) =>
      flag.key === "merge-train-settings"
        ? {
            type: "boolean" as const,
            key: flag.key,
            default: true,
            rollouts: [],
          }
        : flag,
    );
    const wrongTypeDiff = diffProjectedDeploymentFlags(alertDashboard, {
      revision: 10,
      flags: wrongTypeFlags,
    });
    expect(wrongTypeDiff.drift.map((entry) => entry.key)).toEqual([
      "merge-train-settings",
    ]);
    expect(
      compareDeploymentFlags(wrongTypeFlags, projected).contractMismatches,
    ).toEqual(["merge-train-settings: expected type variant, got boolean"]);
    expect(
      describeFlagValueDrift(
        { type: "variant", key: "merge-train-settings", value: "{}" },
        {
          type: "boolean",
          key: "merge-train-settings",
          default: true,
          rollouts: [],
        },
      ),
    ).toEqual(["merge-train-settings: expected type variant, got boolean"]);
  });
});
