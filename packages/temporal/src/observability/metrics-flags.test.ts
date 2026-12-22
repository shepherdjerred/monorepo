import { expect, test } from "vitest";
import { Registry } from "prom-client";
import {
  flagDeployments,
  type FlagDeployment,
} from "@shepherdjerred/feature-flags/deployments.ts";
import {
  managedFlagInventory,
  ManagedFlagInventorySchema,
} from "@shepherdjerred/feature-flags/managed-flag-inventory.ts";
import { projectDeploymentFlags } from "@shepherdjerred/feature-flags/project-deployment.ts";
import { createFlagInventoryMetrics } from "./metrics-flags.ts";

const testDeployment: FlagDeployment = {
  id: "test/prod",
  catalog: "test",
  stage: "prod",
};

function createStatusVariantInventory() {
  const baseFlag = {
    namespace: "test",
    owner: "test",
    source: "test",
    purpose: "test",
    type: "boolean" as const,
    default: false,
    rollouts: [],
    rules: [],
    thresholdRollouts: [],
  };
  return ManagedFlagInventorySchema.parse({
    version: 3,
    namespaces: [{ key: "test", name: "test", description: "test" }],
    environments: [{ key: "prod", overrides: [] }],
    exemptions: [],
    flags: [
      {
        ...baseFlag,
        key: "first",
        defaultOffExceptions: [
          {
            environment: "prod",
            status: "implementing",
            reason: "implementation in progress",
            issue: "AI-1",
            enableWhen: "owner acceptance",
            reviewBy: "2026-12-07",
          },
        ],
      },
      {
        ...baseFlag,
        key: "gated",
        defaultOffExceptions: [
          {
            environment: "prod",
            status: "rollout_gated",
            reason: "awaiting rollout verification",
            issue: "AI-2",
            enableWhen: "metrics stabilize",
            reviewBy: "2026-12-10",
          },
        ],
      },
      {
        ...baseFlag,
        key: "review",
        defaultOffExceptions: [
          {
            environment: "prod",
            status: "product_review",
            reason: "ready for product sign-off",
            enableWhen: "product approval",
            whereToTest: "https://beta.sjer.red",
            reviewBy: "2026-12-15",
          },
        ],
      },
      {
        ...baseFlag,
        key: "beta_feature",
        defaultOffExceptions: [
          {
            environment: "prod",
            status: "beta_only",
            reason: "beta environment only",
            enableWhen: "promoted to prod",
          },
        ],
      },
      {
        ...baseFlag,
        key: "parked_feature",
        defaultOffExceptions: [
          {
            environment: "prod",
            status: "parked",
            reason: "deprioritized for now",
            issue: "AI-3",
            enableWhen: "resumed by owner",
            reviewBy: "2026-12-20",
          },
        ],
      },
      {
        ...baseFlag,
        key: "entitled",
        defaultOffExceptions: [
          {
            environment: "prod",
            status: "entitlement",
            reason: "enabled per tenant entitlement",
          },
        ],
      },
      {
        ...baseFlag,
        key: "missing",
        defaultOffExceptions: [
          {
            environment: "prod",
            status: "no_deployed_consumer",
            reason: "no deployed service in this environment",
            issue: "AI-4",
            enableWhen: "a consumer is deployed in this environment",
          },
        ],
      },
    ],
  });
}

test("publishes bounded one-hot states, missing flags, scoped exceptions with status labels, and fresh timestamps", async () => {
  const registry = new Registry();
  const inventory = createStatusVariantInventory();
  const metrics = createFlagInventoryMetrics(registry, inventory, [
    testDeployment,
  ]);
  const at = new Date("2026-11-07T00:00:00Z");
  metrics.observeDeployment(
    testDeployment,
    [
      {
        type: "boolean",
        key: "first",
        default: true,
        rollouts: [],
      },
      {
        type: "boolean",
        key: "unmanaged",
        default: true,
        rollouts: [],
      },
    ],
    at,
  );
  let text = await registry.metrics();
  expect(text).toContain('flag="first",state="on"} 1');
  expect(text).toContain('flag="missing",state="missing"} 1');
  expect(text).toContain(
    'feature_flag_default_off_exception{deployment="test/prod",flag="first",issue="AI-1",status="implementing"} 1',
  );
  expect(text).toContain(
    'feature_flag_exception_review_timestamp_seconds{deployment="test/prod",flag="first",issue="AI-1",status="implementing"}',
  );
  expect(text).toContain(
    'feature_flag_default_off_exception{deployment="test/prod",flag="gated",issue="AI-2",status="rollout_gated"} 1',
  );
  expect(text).toContain(
    'feature_flag_exception_review_timestamp_seconds{deployment="test/prod",flag="gated",issue="AI-2",status="rollout_gated"}',
  );
  expect(text).toContain(
    'feature_flag_default_off_exception{deployment="test/prod",flag="review",issue="none",status="product_review"} 1',
  );
  expect(text).toContain(
    'feature_flag_exception_review_timestamp_seconds{deployment="test/prod",flag="review",issue="none",status="product_review"}',
  );
  expect(text).toContain(
    'feature_flag_default_off_exception{deployment="test/prod",flag="beta_feature",issue="none",status="beta_only"} 1',
  );
  expect(text).not.toContain(
    'feature_flag_exception_review_timestamp_seconds{deployment="test/prod",flag="beta_feature"',
  );
  expect(text).toContain(
    'feature_flag_default_off_exception{deployment="test/prod",flag="parked_feature",issue="AI-3",status="parked"} 1',
  );
  expect(text).toContain(
    'feature_flag_exception_review_timestamp_seconds{deployment="test/prod",flag="parked_feature",issue="AI-3",status="parked"}',
  );
  expect(text).toContain(
    'feature_flag_default_off_exception{deployment="test/prod",flag="entitled",issue="none",status="entitlement"} 1',
  );
  expect(text).not.toContain(
    'feature_flag_exception_review_timestamp_seconds{deployment="test/prod",flag="entitled"',
  );
  expect(text).toContain(
    'feature_flag_default_off_exception{deployment="test/prod",flag="missing",issue="AI-4",status="no_deployed_consumer"} 1',
  );
  expect(text).not.toContain(
    'feature_flag_exception_review_timestamp_seconds{deployment="test/prod",flag="missing",issue="AI-4",status="no_deployed_consumer"}',
  );
  expect(text).not.toContain("unmanaged");
  expect(text).toContain(
    `feature_flag_inventory_observed_timestamp_seconds{deployment="test/prod"} ${String(at.getTime() / 1000)}`,
  );

  // Transition a flag's exception status & issue and verify stale series are removed cleanly.
  const firstFlag = inventory.flags[0];
  if (firstFlag?.type === "boolean") {
    firstFlag.defaultOffExceptions = [
      {
        environment: "prod",
        status: "product_review",
        reason: "implementation complete; awaiting review",
        enableWhen: "owner signs off",
      },
    ];
  }
  metrics.observeDeployment(
    testDeployment,
    [
      {
        type: "boolean",
        key: "first",
        default: false,
        rollouts: [],
      },
    ],
    at,
  );
  text = await registry.metrics();
  expect(text).toContain('flag="first",state="on"} 0');
  expect(text).toContain('flag="first",state="off"} 1');
  expect(text).not.toContain('flag="first",issue="AI-1",status="implementing"');
  expect(text).toContain(
    'feature_flag_default_off_exception{deployment="test/prod",flag="first",issue="none",status="product_review"} 1',
  );
  expect(text).not.toContain(
    'feature_flag_exception_review_timestamp_seconds{deployment="test/prod",flag="first"',
  );

  const before = text;
  expect(() =>
    metrics.observeDeployment(
      {
        id: "unknown/prod",
        catalog: "unknown",
        stage: "prod",
      },
      [],
      at,
    ),
  ).toThrow();
  expect(await registry.metrics()).toBe(before);
  inventory.flags.splice(0, 1);
  metrics.observeDeployment(testDeployment, [], at);
  text = await registry.metrics();
  expect(text).not.toContain('flag="first"');
});

test("sets expected gauges only for active flagDeployments and matches observed labels 1-to-1", async () => {
  const registry = new Registry();
  const metrics = createFlagInventoryMetrics(registry, managedFlagInventory);
  const at = new Date("2026-11-22T00:00:00Z");

  for (const deployment of flagDeployments) {
    metrics.observeDeployment(
      deployment,
      projectDeploymentFlags(deployment),
      at,
    );
  }

  const json = await registry.getMetricsAsJSON();
  const expectedMetric = json.find(
    (entry) => entry.name === "feature_flag_inventory_expected",
  );
  const observedMetric = json.find(
    (entry) =>
      entry.name === "feature_flag_inventory_observed_timestamp_seconds",
  );
  const expectedPairs = (expectedMetric?.values ?? [])
    .map((v) => String(v.labels["deployment"]))
    .toSorted();
  const observedPairs = (observedMetric?.values ?? [])
    .map((v) => String(v.labels["deployment"]))
    .toSorted();

  expect(flagDeployments.length).toBeGreaterThan(0);
  expect(expectedPairs).toHaveLength(flagDeployments.length);
  expect(expectedPairs).toContain("artifacts/prod");
  expect(observedPairs).toEqual(expectedPairs);
  expect(expectedPairs).toContain("golink/prod");
  expect(expectedPairs).toContain("feeds/prod");
  expect(expectedPairs).toContain("errors/prod");
  expect(expectedPairs).toContain("storm/prod");
  expect(expectedPairs).toContain("justin/prod");
  expect(expectedPairs).not.toContain("temporal/beta");
});
