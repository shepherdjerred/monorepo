import { Connection } from "@temporalio/client";
import { z } from "zod";
import type {
  DeploymentDetail,
  EvidenceInput,
  WorkerPoolSnapshot,
} from "@shepherdjerred/delivery/contract";
import { deliveryWorkerPool } from "#lib/delivery/workers/worker-pool.ts";
import {
  deliveryOperationId,
  deliverySelection,
} from "#lib/delivery/selection.ts";
import {
  retirementEffects,
  requirePoolRoutingCoverage,
} from "#lib/delivery/workers/worker-retirement.ts";
import { deliveryRequest } from "#lib/delivery/client.ts";
import { getArgoApplication } from "#lib/delivery/argo-client.ts";
import { modelRecipe } from "#lib/delivery/model/recipe.ts";
import { modelWorkerChartSelection } from "#lib/delivery/model/worker-selection.ts";
import { argoRequest } from "#activities/delivery/argocd.ts";
import { workerSourceFingerprint } from "#lib/delivery/workers/worker-source.ts";
import { SettledArgoStatusSchema } from "#lib/delivery/argocd-proof.ts";
import {
  requireLegacyWorkerCoverage,
  verifyWorkerBaselinePods,
  verifyWorkerPoolPollers,
  workerApplicationResources,
} from "#lib/delivery/workers/worker-hosts.ts";
import { executorIdentity } from "#activities/delivery/model/stages.ts";

export type WorkerBaselineEffects = {
  application: (name: string) => Promise<unknown>;
  resources: (
    application: string,
    kind: "Deployment" | "Pod",
  ) => Promise<unknown[]>;
  pollers: typeof verifyWorkerPoolPollers;
  routing: (pool: WorkerPoolSnapshot) => Promise<unknown>;
};
const external: WorkerBaselineEffects = {
  application: async (name) =>
    await getArgoApplication(
      name,
      name === "temporal" || name === "temporal-workers"
        ? { project: "cluster" }
        : {},
    ),
  resources: async (application, kind) =>
    await workerApplicationResources(application, kind, argoRequest),
  pollers: verifyWorkerPoolPollers,
  async routing(pool) {
    const connection = await Connection.connect({
      address:
        "temporal-temporal-server-service.temporal.svc.cluster.local:7233",
      connectTimeout: "10 seconds",
    });
    try {
      return await connection.withDeadline(Date.now() + 30_000, async () => {
        const effects = retirementEffects(connection);
        await requirePoolRoutingCoverage(pool, effects.routing);
        const routes = pool.versions[0]?.host.routes;
        if (routes === undefined) throw new Error("Missing baseline routes");
        const receipts = [];
        for (const route of routes)
          receipts.push({ ...route, ...(await effects.routing(route)) });
        if (receipts[0]?.currentBuildId !== pool.candidateBuildId)
          throw new Error(
            "Baseline candidate is not the primary routed version",
          );
        return receipts;
      });
    } finally {
      await connection.close();
    }
  },
};

async function resolveBaselineApplication(
  pool: WorkerPoolSnapshot,
  selection: { application: string; chart: string },
  effects: WorkerBaselineEffects,
) {
  let observedApplication = selection.application;
  let observed = await effects.application(observedApplication);
  if (
    observed === null &&
    pool.target === "central" &&
    selection.application === "temporal-workers"
  ) {
    // Before temporal-workers is created, the live central retained hosts
    // are still tracked by the pre-split temporal Application (AI-1406).
    observedApplication = "temporal";
    observed = await effects.application(observedApplication);
  }
  if (observed === null)
    throw new Error(
      `Baseline Application ${observedApplication} does not exist`,
    );
  const expectedChart =
    observedApplication === "temporal" &&
    pool.target === "central" &&
    selection.chart === "temporal-workers"
      ? "temporal"
      : selection.chart;
  return { observedApplication, observed, expectedChart };
}

/** Host adoption never selects a source, starts an operation, or claims full-app acceptance. */
export async function observeWorkerBaseline(
  detail: DeploymentDetail,
  effects: WorkerBaselineEffects = external,
): Promise<EvidenceInput[]> {
  const pool = deliveryWorkerPool(detail);
  if (
    detail.deployment.kind !== "adopt-worker" ||
    pool?.workerOperation !== "baseline"
  )
    throw new Error("Not a host-only baseline request");
  if (
    !detail.stages.some(
      (stage) =>
        stage.key === "worker-image-provenance" && stage.status === "succeeded",
    )
  )
    throw new Error("Baseline lacks original image Build ID inspection");
  const { selection } =
    modelRecipe(detail) === null
      ? deliverySelection(detail)
      : modelWorkerChartSelection(detail);
  const observation = z.object({
    operation: z.null().optional(),
    spec: z.object({
      source: z.object({
        repoURL: z.string(),
        chart: z.string(),
        targetRevision: z.string(),
      }),
    }),
    status: SettledArgoStatusSchema.extend({
      sync: SettledArgoStatusSchema.shape.sync.extend({
        status: z.enum(["Synced", "OutOfSync"]),
      }),
    }),
  });
  const { observedApplication, observed, expectedChart } =
    await resolveBaselineApplication(pool, selection, effects);
  const fingerprint = workerSourceFingerprint(observed);
  if (
    !detail.stages.some(
      (stage) =>
        stage.key === "worker-prior-source" &&
        stage.status === "succeeded" &&
        stage.operationId === fingerprint,
    )
  )
    throw new Error(
      "Baseline source identity changed after its read-only capture",
    );
  const stable = observation.parse(observed);
  if (
    stable.spec.source.repoURL !== selection.repository ||
    stable.spec.source.chart !== expectedChart ||
    stable.status.sync.revision !== stable.spec.source.targetRevision
  )
    throw new Error("Baseline source is not the exact settled captured chart");
  const before = await effects.routing(pool);
  requireLegacyWorkerCoverage(
    await effects.resources(observedApplication, "Deployment"),
    pool,
  );
  const pods = await effects.resources(observedApplication, "Pod");
  verifyWorkerBaselinePods(pods, pool);
  await effects.pollers(pool);
  const after = await effects.routing(pool);
  if (JSON.stringify(before) !== JSON.stringify(after))
    throw new Error("Baseline routing changed during independent observation");
  const final = await effects.application(observedApplication);
  if (
    final === null ||
    workerSourceFingerprint(final) !== fingerprint ||
    JSON.stringify(stable) !== JSON.stringify(observation.parse(final))
  )
    throw new Error("Baseline Application changed during observation");
  const operationId = deliveryOperationId(
    `${detail.deployment.id}:worker-baseline`,
  );
  return [
    {
      kind: "reconciliation",
      operationId,
      summary: `Host-only baseline observed captured source ${fingerprint}, Argo comparison ${stable.status.sync.status}; no Application source or routing mutation`,
    },
    {
      kind: "acceptance",
      operationId,
      summary: `Original observed hosts, runtime digests and all route pollers independently observed: ${JSON.stringify(after)}`,
    },
  ];
}

export async function acceptWorkerBaseline(
  detail: DeploymentDetail,
): Promise<EvidenceInput[]> {
  const evidence = await observeWorkerBaseline(detail);
  await deliveryRequest(
    `deployments/${encodeURIComponent(detail.deployment.id)}/stages`,
    z.unknown(),
    {
      key: "worker-baseline",
      status: "succeeded",
      operationId: deliveryOperationId(
        `${detail.deployment.id}:worker-baseline`,
      ),
      message:
        "Independently observed original hosts; full-app release pointers remain unchanged",
      evidence,
      executor: executorIdentity(),
    },
  );
  return evidence;
}
