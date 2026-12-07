import { describe, expect, test } from "vitest";
import { DeploymentDetailSchema } from "@shepherdjerred/delivery/contract";
import {
  STABLE,
  definition,
  temporal,
} from "#lib/delivery/workers/model-worker-fixture.ts";
import {
  absentWorkerSourceFingerprint,
  workerSourceFingerprint,
} from "#lib/delivery/workers/worker-source.ts";
import { retainedWorkerPod } from "./worker-fixtures.ts";
import {
  observeWorkerBaseline,
  type WorkerBaselineEffects,
} from "./worker-baseline.ts";

function modelBaselineDetail(priorFingerprint: string) {
  const base = temporal([
    {
      key: "worker-prior-source",
      status: "succeeded",
      operationId: priorFingerprint,
    },
    { key: "worker-image-provenance", status: "succeeded" },
  ]);
  const pool = base.deployment.workerSnapshot;
  if (pool === null) throw new Error("Missing fixture pool");
  const stableWorker = pool.versions.find(
    (worker) => worker.buildId === STABLE,
  );
  if (stableWorker === undefined) throw new Error("Missing stable worker");
  return DeploymentDetailSchema.parse({
    ...base,
    environment: {
      ...base.environment,
      id: "temporal-workers/prod",
      serviceId: "temporal-workers",
      application: "temporal-workers",
    },
    pipeline: {
      ...base.pipeline,
      definition: {
        ...definition,
        application: {
          ...definition.application,
          name: "temporal-workers",
          source: {
            repoURL: "https://chartmuseum.tailnet-1a49.ts.net",
            chart: "temporal-workers",
          },
        },
        chartComponent: "chart:temporal-workers",
        steps: definition.steps.map((step) =>
          step.kind === "apply-safety" || step.kind === "sync"
            ? { ...step, instance: "application:temporal-workers" }
            : step,
        ),
      },
    },
    versionSet: {
      ...base.versionSet,
      serviceId: "temporal-workers",
      components: {
        ...base.versionSet.components,
        "chart:temporal-workers": {
          ...base.versionSet.components["chart:temporal"],
          id: "ci/1/10/chart/temporal-workers",
          component: "chart:temporal-workers",
          serviceId: "temporal-workers",
          uri: "https://chartmuseum.tailnet-1a49.ts.net/charts/temporal-workers-1.0.0.tgz",
        },
      },
    },
    deployment: {
      ...base.deployment,
      environmentId: "temporal-workers/prod",
      serviceId: "temporal-workers",
      kind: "adopt-worker",
      workerSnapshot: {
        ...pool,
        environmentId: "temporal-workers/prod",
        workerOperation: "baseline",
        candidateBuildId: STABLE,
        versions: [
          {
            ...stableWorker,
            environmentId: "temporal-workers/prod",
            host: { ...stableWorker.host, application: "temporal-workers" },
          },
        ],
      },
    },
  });
}

describe("observeWorkerBaseline for v2 split temporal-workers (AI-1406)", () => {
  test("observes pre-split temporal Application when temporal-workers does not exist yet", async () => {
    const preSplitApp = {
      metadata: { uid: "temporal-app-uid", annotations: {} },
      spec: {
        source: {
          repoURL: "https://chartmuseum.tailnet-1a49.ts.net",
          chart: "temporal",
          targetRevision: "2.0.0-1023311",
        },
      },
      status: {
        sync: { status: "OutOfSync", revision: "2.0.0-1023311" },
        health: { status: "Healthy" },
        operationState: {
          phase: "Succeeded",
          finishedAt: "2026-12-07T14:39:04.000Z",
        },
      },
    };
    const detail = modelBaselineDetail(workerSourceFingerprint(preSplitApp));
    const stableWorker = detail.deployment.workerSnapshot?.versions[0];
    if (stableWorker === undefined) throw new Error("Missing baseline worker");
    const queriedApps: string[] = [];
    const effects: WorkerBaselineEffects = {
      application: (name) => {
        queriedApps.push(`app:${name}`);
        return Promise.resolve(name === "temporal" ? preSplitApp : null);
      },
      resources: (app, kind) => {
        queriedApps.push(`${kind}:${app}`);
        return Promise.resolve(
          kind === "Deployment"
            ? []
            : [
                retainedWorkerPod({
                  ...stableWorker,
                  runtimeDigests: [stableWorker.digest],
                }),
              ],
        );
      },
      pollers: () => Promise.resolve(),
      routing: () =>
        Promise.resolve([
          {
            namespace: "prod",
            currentBuildId: STABLE,
            rampingBuildId: null,
            token: "prod-token",
          },
          {
            namespace: "beta",
            currentBuildId: STABLE,
            rampingBuildId: null,
            token: "beta-token",
          },
        ]),
    };

    const evidence = await observeWorkerBaseline(detail, effects);
    expect(evidence).toHaveLength(2);
    expect(queriedApps).toEqual([
      "app:temporal-workers",
      "app:temporal",
      "Deployment:temporal",
      "Pod:temporal",
      "app:temporal",
    ]);

    // Fails closed if neither temporal-workers nor temporal exists.
    await expect(
      observeWorkerBaseline(detail, {
        ...effects,
        application: () => Promise.resolve(null),
      }),
    ).rejects.toThrow(/Baseline Application temporal does not exist/u);

    // Fails closed if pre-split chart name is unexpected.
    const wrongChart = {
      ...preSplitApp,
      spec: { source: { ...preSplitApp.spec.source, chart: "other-chart" } },
    };
    const wrongDetail = modelBaselineDetail(
      workerSourceFingerprint(wrongChart),
    );
    await expect(
      observeWorkerBaseline(wrongDetail, {
        ...effects,
        application: (name) =>
          Promise.resolve(name === "temporal" ? wrongChart : null),
      }),
    ).rejects.toThrow(/exact settled captured chart/u);
  });

  test("absentWorkerSourceFingerprint is deterministic and application-scoped", () => {
    const a = absentWorkerSourceFingerprint("temporal-workers");
    expect(a).toMatch(/^[a-f0-9]{64}$/u);
    expect(a).toBe(absentWorkerSourceFingerprint("temporal-workers"));
    expect(a).not.toBe(absentWorkerSourceFingerprint("temporal"));
  });
});
