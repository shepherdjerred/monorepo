import { expect, test } from "vitest";
import { savedPlan } from "#testing/model-fixtures.ts";
import {
  PlatformChangesSchema,
  StoredPlatformChangesSchema,
} from "./artifact-contract.ts";
import {
  LegacyPipelineRevisionSchema,
  PipelineRevisionSchema,
} from "./model/record-contract.ts";
import {
  PlatformReleaseSnapshotSchema,
  StoredPlatformReleaseSnapshotSchema,
  StoredTofuPlanReceiptSchema,
  TofuPlanReceiptSchema,
} from "./platform-contract.ts";

test("a retired v1 stack recipe is readable as history and cannot be selected by the v1 executor", () => {
  const row = {
    id: "platform/tofu:posthog/1",
    createdAt: savedPlan.createdAt,
    definition: {
      kind: "tofu",
      stack: "posthog",
      runnerImage: `docker.io/shepherdjerred/ci-base@sha256:${"a".repeat(64)}`,
    },
  };
  expect(PipelineRevisionSchema.parse(row)).toEqual(row);
  expect(LegacyPipelineRevisionSchema.safeParse(row).success).toBe(false);
});

test("stored PostHog plan receipts and release snapshots retain their original stack", () => {
  const plan = { ...savedPlan, stack: "posthog" };
  const source = {
    id: plan.sourceBuildId,
    sourceRevision: plan.sourceRevision,
    repositoryId: 1,
    pipelineNumber: 1,
    ciUrl: "https://woodpecker.sjer.red/repos/1/pipeline/1",
  };
  const snapshot = {
    kind: "tofu-apply",
    source,
    prerequisites: [],
    policyFingerprint: "a".repeat(64),
    stack: "posthog",
    planDeploymentId: plan.deploymentId,
    plan,
  };
  expect(StoredTofuPlanReceiptSchema.parse(plan)).toEqual(plan);
  expect(StoredPlatformReleaseSnapshotSchema.parse(snapshot)).toEqual(snapshot);
  expect(TofuPlanReceiptSchema.safeParse(plan).success).toBe(false);
  expect(PlatformReleaseSnapshotSchema.safeParse(snapshot).success).toBe(false);
  expect(
    StoredPlatformReleaseSnapshotSchema.safeParse({
      ...snapshot,
      plan: savedPlan,
    }).success,
  ).toBe(false);
});

test("a build keeps its original retired targets without allowing new publications of them", () => {
  const changes = {
    root: false,
    rootArtifacts: {},
    tofuStacks: ["cloudflare", "posthog"],
    sites: [],
  };
  expect(StoredPlatformChangesSchema.parse(changes)).toEqual(changes);
  expect(PlatformChangesSchema.safeParse(changes).success).toBe(false);
  expect(
    StoredPlatformChangesSchema.safeParse({
      ...changes,
      tofuStacks: ["posthog", "posthog"],
    }).success,
  ).toBe(false);
});
