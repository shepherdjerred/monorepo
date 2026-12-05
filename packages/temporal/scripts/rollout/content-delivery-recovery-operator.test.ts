import { describe, expect, it } from "vitest";
import {
  ContentRecoveryContextSchema,
  type ContentRecoveryContext,
} from "@shepherdjerred/delivery/contract";
import {
  artifact,
  detail,
  recipe,
  timestamp,
} from "#lib/delivery/model/testing.ts";
import { isBarrierFencedDeploymentWorkflow } from "./content-delivery-recovery-operator.ts";

const chart = artifact({
  id: "chart/1",
  component: "chart:arcade",
  kind: "chart",
  uri: "oci://registry.example/arcade",
  version: "1.0.0",
  character: "b",
});

const appRecipe = recipe(
  { repoURL: "https://registry.example/charts", chart: "arcade" },
  "chart:arcade",
);

function recoveryContext(options: {
  withBarrier: boolean;
  barrierRestoredAt?: string | null;
}): ContentRecoveryContext {
  const target = detail(appRecipe, chart);
  target.deployment.status = "failed";
  target.deployment.recoveryRequired = true;
  return ContentRecoveryContextSchema.parse({
    intent: {
      id: "content-intent/1",
      deploymentId: target.deployment.id,
      requestedBy: "operator",
      reason: "Repair interrupted static-site activation under barrier",
      expectedEnvironmentGeneration: 1,
      snapshotFingerprint: "a".repeat(64),
      status: "pending",
      message: null,
      createdAt: timestamp,
      finishedAt: null,
      targetKind: "static-site",
      nativeReceipts: [],
      dispatchBarrier: options.withBarrier
        ? {
            adapter: "control-plane-dispatch-barrier/v1",
            deploymentUID: "uid-worker",
            templateFingerprint: "c".repeat(64),
            priorReplicas: 1,
            podUIDs: ["pod-1"],
            replicaSetUIDs: ["rs-1"],
          }
        : null,
      barrierRestoredAt: options.barrierRestoredAt ?? null,
    },
    deployment: target,
    priorDeployment: null,
    expectedSettlements: { desired: "d".repeat(64) },
    recoveryHistory: [],
  });
}

function candidateDeployment(overrides: {
  id?: string;
  status?: "queued" | "running" | "failed";
  workflowId?: string | null;
  stages?: { key: string; status: "running" | "succeeded" | "failed" }[];
}) {
  const built = detail(appRecipe, chart, overrides.stages ?? []);
  built.deployment.id = overrides.id ?? "queued-dep-1";
  built.deployment.status = overrides.status ?? "queued";
  built.deployment.workflowId = overrides.workflowId ?? null;
  return built;
}

describe("isBarrierFencedDeploymentWorkflow (AI-845, AI-1339)", () => {
  it("allows a running deliveryDeploymentWorkflow whose deployment is queued, unclaimed and stageless before and while barrier is held", async () => {
    const queued = candidateDeployment({
      id: "queued-dep-1",
      status: "queued",
      workflowId: null,
      stages: [],
    });
    for (const withBarrier of [false, true]) {
      const context = recoveryContext({ withBarrier });
      const allowed = await isBarrierFencedDeploymentWorkflow(
        context,
        {
          type: "deliveryDeploymentWorkflow",
          workflowId: "delivery/queued-dep-1",
        },
        async (route, schema) => {
          expect(route).toBe("deployments/queued-dep-1");
          return schema.parse(queued);
        },
      );
      expect(allowed).toBe(true);
    }
  });

  it("allows a running deployment parked solely on a human gate (plan decision or operator attestation) before and while barrier is held", async () => {
    const awaitingPlan = candidateDeployment({
      id: "tofu-dep-1",
      status: "running",
      workflowId: "delivery/tofu-dep-1",
      stages: [
        { key: "step-plan", status: "succeeded" },
        { key: "step-approve", status: "running" },
      ],
    });
    const awaitingAttestation = candidateDeployment({
      id: "op-dep-1",
      status: "running",
      workflowId: "delivery/op-dep-1",
      stages: [{ key: "step-attestation", status: "running" }],
    });
    for (const withBarrier of [false, true]) {
      const context = recoveryContext({ withBarrier });
      for (const parked of [awaitingPlan, awaitingAttestation]) {
        expect(
          await isBarrierFencedDeploymentWorkflow(
            context,
            {
              type: "deliveryDeploymentWorkflow",
              workflowId: `delivery/${parked.deployment.id}`,
            },
            async (_route, schema) => schema.parse(parked),
          ),
        ).toBe(true);
      }
    }
  });

  it("refuses open workflows after barrier restoration, including queued and human-gated deployments", async () => {
    const restored = recoveryContext({
      withBarrier: true,
      barrierRestoredAt: timestamp,
    });
    for (const candidate of [
      candidateDeployment({}),
      candidateDeployment({
        id: "tofu-dep-1",
        status: "running",
        workflowId: "delivery/tofu-dep-1",
        stages: [{ key: "step-approve", status: "running" }],
      }),
    ]) {
      expect(
        await isBarrierFencedDeploymentWorkflow(
          restored,
          {
            type: "deliveryDeploymentWorkflow",
            workflowId: `delivery/${candidate.deployment.id}`,
          },
          async (_route, schema) => schema.parse(candidate),
        ),
      ).toBe(false);
    }
  });

  it("refuses non-deployment workflows, claimed non-gated deployments, decided plan gates, concurrent stages and the recovery target itself", async () => {
    const context = recoveryContext({ withBarrier: true });

    expect(
      await isBarrierFencedDeploymentWorkflow(context, {
        type: "deliveryDispatchWorkflow",
        workflowId: "delivery/queued-dep-1",
      }),
    ).toBe(false);

    expect(
      await isBarrierFencedDeploymentWorkflow(context, {
        type: "deliveryDeploymentWorkflow",
        workflowId: `delivery/${context.deployment.deployment.id}`,
      }),
    ).toBe(false);

    expect(
      await isBarrierFencedDeploymentWorkflow(context, {
        type: "deliveryDeploymentWorkflow",
        workflowId: "delivery/queued-dep-1/successor",
      }),
    ).toBe(false);

    for (const unsafe of [
      candidateDeployment({ status: "running" }),
      candidateDeployment({ workflowId: "delivery/queued-dep-1" }),
      candidateDeployment({
        stages: [{ key: "step-sync", status: "running" }],
      }),
      candidateDeployment({
        status: "running",
        workflowId: "delivery/queued-dep-1",
        stages: [
          { key: "step-approve", status: "running" },
          { key: "approve/plan", status: "succeeded" },
        ],
      }),
      candidateDeployment({
        status: "running",
        workflowId: "delivery/queued-dep-1",
        stages: [
          { key: "step-approve", status: "running" },
          { key: "step-apply", status: "running" },
        ],
      }),
      candidateDeployment({
        status: "running",
        workflowId: "delivery/queued-dep-1",
        stages: [
          { key: "step-attestation", status: "running" },
          { key: "step-sync", status: "running" },
        ],
      }),
    ]) {
      expect(
        await isBarrierFencedDeploymentWorkflow(
          context,
          {
            type: "deliveryDeploymentWorkflow",
            workflowId: "delivery/queued-dep-1",
          },
          async (_route, schema) => schema.parse(unsafe),
        ),
      ).toBe(false);
    }
  });
});
