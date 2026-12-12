import { describe, expect, test } from "vitest";
import { StageSchema, type DeploymentDetail } from "#shared/contract.ts";
import { renderApplication } from "#shared/model/application-render.ts";
import { RecipeDefinitionSchema } from "#shared/model/recipe-contract.ts";
import {
  at,
  deploymentDetail,
  deployments,
  digest,
  sha,
} from "#testing/model-records.ts";
import {
  inspectNeverRequestedSync,
  inspectUnsyncedTarget,
  type SyncTarget,
} from "./unsynced.ts";

/**
 * A Git-source Application whose apply-safety step wrote this deployment's
 * own body (the archive's commit plus frozen Kustomize images) and whose
 * sync never ran: both never-synced readers recognise exactly that body, as
 * rendered by the recipe over the frozen selection, and nothing else
 * (AI-735, AI-1251).
 */

const recipe = (() => {
  const parsed = RecipeDefinitionSchema.parse({
    kind: "kubernetes-application",
    application: {
      name: "cloudflare-operator",
      project: "cloudflare-operator",
      destination: {
        server: "https://kubernetes.default.svc",
        namespace: "cloudflare-operator-system",
      },
      source: {
        repoURL: "https://github.com/adyanth/cloudflare-operator.git",
        path: "config/default",
      },
      lifecycle: "retain",
    },
    chartComponent: "archive:cloudflare-operator",
    artifactParameters: {
      "kustomize.images.controller": {
        component: "image:cloudflare-operator",
        format: "reference",
      },
    },
    runner: { service: "ci", component: "image:ci-base" },
    steps: [
      { kind: "apply-safety", instance: "application:cloudflare-operator" },
      { kind: "sync", instance: "application:cloudflare-operator" },
    ],
    oracle: {},
  });
  if (parsed.kind !== "kubernetes-application")
    throw new Error("Expected a Kubernetes recipe");
  return parsed;
})();
const target: SyncTarget = {
  application: "cloudflare-operator",
  stage: "step-sync",
  applySafetyStage: "step-apply-safety",
  preSyncStages: ["step-apply-safety"],
  declaredStages: ["step-apply-safety", "step-sync"],
  recipe,
};
const priorRequestId = "91078308-225c-4449-80f6-cc64a7b6e894";
const priorOperationId = "6b1c507d-fa26-4e72-9918-cd66d7f664db";
const reason = "Settled by independent Application readback";

type Detail = ReturnType<typeof deploymentDetail>;

/** The fixture's frozen archive and image, re-aimed at cloudflare-operator. */
function components(base: Detail, commit: string, image: string) {
  const template = base.versionSet.components["image:scout-for-lol"];
  if (template === undefined) throw new Error("Expected the fixture image");
  return {
    "archive:cloudflare-operator": {
      ...template,
      id: `cloudflare-operator:archive:${commit}`,
      component: "archive:cloudflare-operator",
      kind: "archive" as const,
      uri: `s3://delivery-artifacts/sources/adyanth/cloudflare-operator/${"e".repeat(64)}.tar.gz`,
      version: commit,
      digest: digest("e"),
    },
    "image:cloudflare-operator": {
      ...template,
      id: `cloudflare-operator:image:${image}`,
      component: "image:cloudflare-operator",
      kind: "image" as const,
      uri: "docker.io/adyanth/cloudflare-operator",
      version: "0.14.0",
      digest: digest(image),
    },
  };
}

function gitDetail(stages: Record<string, "running" | "succeeded">) {
  const base = deploymentDetail(deployments.settled41);
  const configuration = { ...base.configuration, content: {} };
  return {
    ...base,
    configuration,
    previousAcceptedConfiguration: configuration,
    versionSet: {
      ...base.versionSet,
      components: components(base, sha("c"), "f"),
    },
    previousAcceptedVersionSet: {
      ...base.versionSet,
      id: "cloudflare-operator-accepted",
      components: components(base, sha("b"), "a"),
    },
    stages: Object.entries(stages).map(([key, status]) =>
      StageSchema.parse({
        id: `${base.deployment.id}:${key}`,
        deploymentId: base.deployment.id,
        key,
        status,
        operationId: `${base.deployment.id}/${key}`,
        message: `${key}: ${status}`,
        startedAt: at(30),
        updatedAt: at(30),
      }),
    ),
  } satisfies DeploymentDetail;
}

type RenderedSource = Record<string, unknown>;

function rendered(
  detail: DeploymentDetail,
  selection: DeploymentDetail["versionSet"] | null,
): RenderedSource {
  if (selection === null) throw new Error("Expected a selection");
  return renderApplication({
    recipe,
    environmentId: detail.environment.id,
    configuration: {},
    artifacts: selection.components,
  }).spec.source;
}

function writtenApplication(detail: DeploymentDetail, source: unknown) {
  const synced = rendered(detail, detail.previousAcceptedVersionSet);
  return {
    metadata: {
      name: "cloudflare-operator",
      resourceVersion: "329899130",
      annotations: {
        "delivery.shepherdjerred.com/environment": detail.environment.id,
      },
    },
    spec: { project: "cloudflare-operator", source },
    operation: null,
    status: {
      history: [{ id: 7, revision: sha("b"), source: synced }],
      operationState: {
        phase: "Succeeded" as const,
        finishedAt: at(10),
        syncResult: { source: synced },
        operation: {
          info: [
            { name: "ci.sjer.red/request-id", value: priorRequestId },
            { name: "ci.sjer.red/operation-id", value: priorOperationId },
          ],
        },
      },
      resources: [{ kind: "Deployment", health: { status: "Healthy" } }],
    },
  };
}

const otherDigest = (own: RenderedSource) => ({
  ...own,
  kustomize: {
    images: [`controller=docker.io/adyanth/cloudflare-operator@${digest("9")}`],
  },
});

describe("never-synced readback of a Git source", () => {
  const detail = gitDetail({ "step-apply-safety": "running" });
  const own = rendered(detail, detail.versionSet);

  test("accepts this deployment's own written body: commit and frozen Kustomize images", async () => {
    expect(own).toEqual({
      repoURL: "https://github.com/adyanth/cloudflare-operator.git",
      path: "config/default",
      targetRevision: sha("c"),
      kustomize: {
        images: [
          `controller=docker.io/adyanth/cloudflare-operator@${digest("f")}`,
        ],
      },
    });
    const settled = await inspectUnsyncedTarget(
      async () => writtenApplication(detail, own),
      detail,
      target,
      reason,
    );
    expect(settled.identity).toBe(priorOperationId);
    expect(settled.evidence.summary).toContain(
      `is this deployment's own unsynced apply-safety body (version set ${detail.versionSet.id})`,
    );
  });

  test("still accepts the last synced history source", async () => {
    const settled = await inspectUnsyncedTarget(
      async () =>
        writtenApplication(
          detail,
          rendered(detail, detail.previousAcceptedVersionSet),
        ),
      detail,
      target,
      reason,
    );
    expect(settled.evidence.summary).toContain("spec.source matches history 7");
  });

  test.each([
    ["a Kustomize image at another digest", otherDigest],
    [
      "the commit without its Kustomize images",
      ({ kustomize: _kustomize, ...commit }: RenderedSource) => commit,
    ],
    [
      "another path",
      (source: RenderedSource) => ({ ...source, path: "config/crd" }),
    ],
  ])("refuses %s", async (_name, mutate) => {
    await expect(
      inspectUnsyncedTarget(
        async () => writtenApplication(detail, mutate(own)),
        detail,
        target,
        reason,
      ),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: expect.stringContaining(
        "differs from this deployment's rendered selection",
      ),
    });
  });
});

describe("never-requested sync readback of a Git source", () => {
  const detail = gitDetail({
    "step-apply-safety": "succeeded",
    "step-sync": "running",
  });
  const own = rendered(detail, detail.versionSet);
  const stage = {
    operationId: "0c1f4f3e-21a8-4c55-9ad5-36a1b8e3b8a2",
    status: "running",
    startedAt: at(30),
  };

  test("accepts this deployment's own written body", () => {
    const settled = inspectNeverRequestedSync(
      writtenApplication(detail, own),
      detail,
      target,
      { stage, reason },
    );
    expect(settled.evidence.summary).toContain(
      `is this deployment's own unsynced Git apply-safety body (version set ${detail.versionSet.id}); history 7`,
    );
  });

  test("still accepts the last synced history source", () => {
    const settled = inspectNeverRequestedSync(
      writtenApplication(
        detail,
        rendered(detail, detail.previousAcceptedVersionSet),
      ),
      detail,
      target,
      { stage, reason },
    );
    expect(settled.evidence.summary).toContain("spec.source matches history 7");
  });

  test("refuses a body at another Kustomize digest", () => {
    expect(() =>
      inspectNeverRequestedSync(
        writtenApplication(detail, otherDigest(own)),
        detail,
        target,
        { stage, reason },
      ),
    ).toThrow(/neither history 7 nor this deployment's own apply-safety body/u);
  });

  test("a Helm target never matches a Git body", () => {
    expect(() =>
      inspectNeverRequestedSync(
        writtenApplication(detail, own),
        detail,
        {
          ...target,
          helmChart: {
            repoURL: "https://example.com/charts",
            chart: "cloudflare-operator",
            chartComponent: "archive:cloudflare-operator",
          },
        },
        { stage, reason },
      ),
    ).toThrow(/neither history 7/u);
  });
});
