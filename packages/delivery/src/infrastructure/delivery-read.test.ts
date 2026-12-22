import { describe, expect, test } from "vitest";
import { z } from "zod";
import type { Database } from "./database.ts";
import type { DeliveryContext } from "./delivery-context.ts";
import { detailWithRow } from "./delivery-read.ts";
import { deploymentDetailV2 } from "./selection/views.ts";

const NOW = new Date("2026-01-01T00:00:00.000Z");
const LINEAGE = "a".repeat(64);
const DIGEST = `sha256:${"a".repeat(64)}`;

function pipelineRecord(id: string) {
  return {
    id,
    definition: {
      kind: "argocd",
      application: "arcade",
      chartRepository: "https://charts.example.invalid",
      chartName: "arcade",
      chartComponent: "chart:arcade",
      parameters: {},
    },
    createdAt: NOW,
  };
}

function mockDeploymentRow() {
  return {
    id: "dep-1",
    requestId: "req-1",
    environmentId: "arcade/prod",
    serviceId: "arcade",
    versionSetRevisionId: "vs-2",
    pipelineRevisionId: "pipe-2",
    configurationId: "cfg-2",
    workerSnapshot: null,
    platformSnapshot: null,
    controlPlaneSnapshot: null,
    forumBaselineSnapshot: null,
    previousAcceptedDeploymentId: "dep-0",
    previousAcceptedVersionSetRevisionId: "vs-1",
    restoredDeploymentId: null,
    sourceEnvironmentId: null,
    admissionSnapshot: null,
    catalogRevision: "1",
    expectedGeneration: 1,
    kind: "deploy",
    status: "succeeded",
    automatic: false,
    requestedBy: "jerred",
    message: null,
    cancelRequested: false,
    recoveryRequired: false,
    workflowId: null,
    workflowRunId: null,
    leaseExpiresAt: null,
    handoffAt: null,
    monitorState: null,
    monitorSettledAt: null,
    monitorAlarmedAt: null,
    createdAt: NOW,
    startedAt: NOW,
    finishedAt: NOW,
    evidence: [],
    approval: null,
    stages: [],
    recoveryIntents: [
      {
        id: "ri-2",
        kind: "argo",
        deploymentId: "dep-1",
        sequence: 2,
        step: null,
        requestedBy: "jerred",
        reason: "Second recovery inspection intent for test",
        expectedGeneration: 1,
        fingerprint: DIGEST,
        evidence: [],
        barrier: null,
        barrierRestoredAt: null,
        status: "succeeded",
        createdAt: new Date("2026-01-01T00:02:00.000Z"),
        finishedAt: new Date("2026-01-01T00:02:30.000Z"),
      },
      {
        id: "ri-1",
        kind: "argo",
        deploymentId: "dep-1",
        sequence: 1,
        step: null,
        requestedBy: "jerred",
        reason: "First recovery inspection intent for test",
        expectedGeneration: 1,
        fingerprint: DIGEST,
        evidence: [],
        barrier: null,
        barrierRestoredAt: null,
        status: "succeeded",
        createdAt: new Date("2026-01-01T00:01:00.000Z"),
        finishedAt: new Date("2026-01-01T00:01:30.000Z"),
      },
    ],
    preparedPlatformPlan: null,
  };
}

function createInstrumentedDetailDb() {
  let inFlight = 0;
  let maxInFlight = 0;
  let deploymentFindUniqueCalls = 0;
  let deploymentFindUniqueOrThrowCalls = 0;

  async function tracked<T>(value: T): Promise<T> {
    inFlight += 1;
    if (inFlight > maxInFlight) maxInFlight = inFlight;
    try {
      await new Promise((resolve) => setTimeout(resolve, 6));
      return value;
    } finally {
      inFlight -= 1;
    }
  }

  const database = z.custom<Database>().parse({
    deployment: {
      findUnique: () => {
        deploymentFindUniqueCalls += 1;
        return tracked(mockDeploymentRow());
      },
      findUniqueOrThrow: (args: { where: { id: string } }) => {
        deploymentFindUniqueOrThrowCalls += 1;
        expect(args.where.id).toBe("dep-0");
        return tracked({
          id: "dep-0",
          createdAt: NOW,
          configurationId: "cfg-1",
          pipelineRevisionId: "pipe-1",
          versionSetRevisionId: "vs-1",
        });
      },
      findFirst: () => tracked(null),
    },
    environment: {
      findUnique: () =>
        tracked({
          id: "arcade/prod",
          serviceId: "arcade",
          name: "prod",
          application: "arcade",
          pipelineRevisionId: "pipe-2",
          declaredConfigurationId: "cfg-2",
          automatic: true,
          automaticSuppressedThroughRevision: 0,
          promotionSourceEnvironmentId: null,
          role: "durable",
          lifecycle: "active",
          approvalPolicy: "none",
          durableParentId: null,
          generation: 1,
          desiredVersionSetRevisionId: "vs-2",
          observedVersionSetRevisionId: "vs-2",
          acceptedVersionSetRevisionId: "vs-2",
          acceptedDeploymentId: null,
          observedAt: NOW,
          activeDeploymentId: null,
          createdAt: NOW,
        }),
    },
    versionSet: {
      findUnique: (args: { where: { id: string } }) =>
        tracked({
          id: args.where.id,
          serviceId: "arcade",
          revision: args.where.id === "vs-2" ? 2 : 1,
          baseRevisionId: null,
          lineage: LINEAGE,
          automatic: true,
          orderMajor: 1,
          orderMinor: args.where.id === "vs-2" ? 2 : 1,
          sourceRevision: "a".repeat(40),
          qualifiedBuildId: "build-1",
          createdAt: NOW,
          entries: [],
        }),
    },
    pipeline: {
      findUnique: (args: { where: { id: string } }) =>
        tracked(pipelineRecord(args.where.id)),
      findUniqueOrThrow: (args: { where: { id: string } }) =>
        tracked(pipelineRecord(args.where.id)),
    },
    configuration: {
      findUnique: (args: { where: { id: string } }) =>
        tracked({ id: args.where.id, content: {}, forwardOnly: [] }),
    },
    service: {
      findUniqueOrThrow: () =>
        tracked({
          id: "arcade",
          lifecycle: "active",
          selfHosted: false,
          lineage: LINEAGE,
          catalogRevision: "1",
          createdAt: NOW,
          updatedAt: NOW,
        }),
    },
    audit: {
      findFirst: () => tracked(null),
    },
  });

  return {
    database,
    stats: () => ({
      maxInFlight,
      deploymentFindUniqueCalls,
      deploymentFindUniqueOrThrowCalls,
    }),
  };
}

describe("detailWithRow and deploymentDetailV2 query bounds", () => {
  test("queries Deployment once and bounds concurrent DB queries to <= 3", async () => {
    const instrumented = createInstrumentedDetailDb();
    const delivery = {
      database: instrumented.database,
      detailWithRow(id: string) {
        return detailWithRow.call(
          z
            .custom<DeliveryContext>()
            .parse({ database: instrumented.database }),
          id,
        );
      },
    };

    const view = await deploymentDetailV2(delivery, "dep-1");
    expect(instrumented.stats().deploymentFindUniqueCalls).toBe(1);
    // Only the previousAcceptedDeploymentId lookup uses findUniqueOrThrow;
    // deploymentDetailV2 no longer re-fetches dep-1.
    expect(instrumented.stats().deploymentFindUniqueOrThrowCalls).toBe(1);
    expect(instrumented.stats().maxInFlight).toBeLessThanOrEqual(3);
    expect(view.recoveryIntents.map((intent) => intent.sequence)).toEqual([
      1, 2,
    ]);
  });
});
