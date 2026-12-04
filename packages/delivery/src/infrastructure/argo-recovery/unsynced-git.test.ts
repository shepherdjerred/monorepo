import { describe, expect, test } from "vitest";
import { StageSchema, type DeploymentDetail } from "#shared/contract.ts";
import { deliveryOperationId } from "#shared/operation-id.ts";
import {
  renderGitSource,
  type RenderedGitSource,
} from "#shared/model/application-render.ts";
import { GitSourceSchema } from "#shared/model/recipe-contract.ts";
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
 * own body (the archive's commit plus frozen kustomize images) and whose
 * sync never ran: both never-synced readers recognise exactly that body and
 * nothing else (AI-735, AI-1251).
 */

const body = GitSourceSchema.parse({
  repoURL: "https://github.com/adyanth/cloudflare-operator.git",
  path: "config/default",
  kustomize: {
    images: { controller: { component: "image:cloudflare-operator" } },
  },
});
const target: SyncTarget = {
  application: "cloudflare-operator",
  stage: "step-sync",
  applySafetyStage: "step-apply-safety",
  preSyncStages: ["step-apply-safety"],
  declaredStages: ["step-apply-safety", "step-sync"],
  gitSource: { body, archiveComponent: "archive:cloudflare-operator" },
};
const priorRequestId = "91078308-225c-4449-80f6-cc64a7b6e894";
const priorOperationId = "6b1c507d-fa26-4e72-9918-cd66d7f664db";
const reason = "Settled by independent Application readback";

type Detail = ReturnType<typeof deploymentDetail>;

/** A frozen artifact of the fixture's set, re-aimed at one component. */
function artifact(
  base: Detail,
  fields: {
    component: string;
    kind: "archive" | "image";
    uri: string;
    version: string;
  },
) {
  const template = base.versionSet.components["image:scout-for-lol"];
  if (template === undefined) throw new Error("Expected the fixture image");
  return {
    ...template,
    ...fields,
    id: `cloudflare-operator:${fields.component}`,
    digest: digest(fields.kind === "image" ? "f" : "e"),
  };
}

function gitDetail(stages: Record<string, "running" | "succeeded">) {
  const base = deploymentDetail(deployments.settled41);
  const operationId = deliveryOperationId(base.deployment.id);
  return {
    ...base,
    versionSet: {
      ...base.versionSet,
      components: {
        "archive:cloudflare-operator": artifact(base, {
          component: "archive:cloudflare-operator",
          kind: "archive",
          uri: `s3://delivery-artifacts/sources/adyanth/cloudflare-operator/${"e".repeat(64)}.tar.gz`,
          version: sha("c"),
        }),
        "image:cloudflare-operator": artifact(base, {
          component: "image:cloudflare-operator",
          kind: "image",
          uri: "docker.io/adyanth/cloudflare-operator",
          version: "0.14.0",
        }),
      },
    },
    stages: Object.entries(stages).map(([key, status]) =>
      StageSchema.parse({
        id: `${base.deployment.id}:${key}`,
        deploymentId: base.deployment.id,
        key,
        status,
        operationId,
        message: `${key}: ${status}`,
        startedAt: at(30),
        updatedAt: at(30),
      }),
    ),
  } satisfies DeploymentDetail;
}

const syncedSource = {
  repoURL: "https://github.com/adyanth/cloudflare-operator.git",
  path: "config/default",
  targetRevision: sha("b"),
};

function writtenApplication(detail: DeploymentDetail, source: unknown) {
  return {
    metadata: {
      name: "cloudflare-operator",
      resourceVersion: "329899130",
      annotations: {
        "delivery.shepherdjerred.com/environment": detail.environment.id,
      },
    },
    spec: { project: "cluster", source },
    operation: null,
    status: {
      history: [{ id: 7, revision: sha("b"), source: syncedSource }],
      operationState: {
        phase: "Succeeded" as const,
        finishedAt: at(10),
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

function ownSource(detail: DeploymentDetail): RenderedGitSource {
  return renderGitSource(
    body,
    "archive:cloudflare-operator",
    detail.versionSet.components,
  );
}

describe("never-synced readback of a Git source", () => {
  const detail = gitDetail({ "step-apply-safety": "running" });

  test("accepts this deployment's own written body: commit and frozen kustomize images", async () => {
    const own = ownSource(detail);
    expect(own.kustomize?.images).toEqual([
      `controller=docker.io/adyanth/cloudflare-operator:0.14.0@${digest("f")}`,
    ]);
    const settled = await inspectUnsyncedTarget(
      async () => writtenApplication(detail, own),
      detail,
      target,
      reason,
    );
    expect(settled.identity).toBe(priorOperationId);
    expect(settled.evidence.summary).toContain(
      "own unsynced apply-safety body (config/default at",
    );
  });

  test("still accepts the last synced history source", async () => {
    const settled = await inspectUnsyncedTarget(
      async () => writtenApplication(detail, syncedSource),
      detail,
      target,
      reason,
    );
    expect(settled.evidence.summary).toContain("spec.source matches history 7");
  });

  test.each([
    [
      "a kustomize image at another digest",
      (own: RenderedGitSource) => ({
        ...own,
        kustomize: {
          images: [
            `controller=docker.io/adyanth/cloudflare-operator:0.14.0@${digest("9")}`,
          ],
        },
      }),
    ],
    [
      "the commit without its kustomize images",
      ({ kustomize: _kustomize, ...own }: RenderedGitSource) => own,
    ],
    [
      "another path",
      (own: RenderedGitSource) => ({ ...own, path: "config/crd" }),
    ],
  ])("refuses %s", async (_name, mutate) => {
    await expect(
      inspectUnsyncedTarget(
        async () => writtenApplication(detail, mutate(ownSource(detail))),
        detail,
        target,
        reason,
      ),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: expect.stringContaining("differing from history 7"),
    });
  });

  test("a Helm target never matches a Git body", async () => {
    const { gitSource: _git, ...helmTarget } = target;
    await expect(
      inspectUnsyncedTarget(
        async () => writtenApplication(detail, ownSource(detail)),
        detail,
        helmTarget,
        reason,
      ),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });
});

describe("never-requested sync readback of a Git source", () => {
  const detail = gitDetail({
    "step-apply-safety": "succeeded",
    "step-sync": "running",
  });
  const stage = {
    operationId: "0c1f4f3e-21a8-4c55-9ad5-36a1b8e3b8a2",
    status: "running",
    startedAt: at(30),
  };

  test("accepts this deployment's own written body", () => {
    const settled = inspectNeverRequestedSync(
      writtenApplication(detail, ownSource(detail)),
      detail,
      target,
      { stage, reason },
    );
    expect(settled.evidence.summary).toContain(
      "own unsynced apply-safety body",
    );
  });

  test("refuses a body at another kustomize digest", () => {
    const own = ownSource(detail);
    expect(() =>
      inspectNeverRequestedSync(
        writtenApplication(detail, {
          ...own,
          kustomize: {
            images: [
              `controller=docker.io/adyanth/cloudflare-operator:0.14.1@${digest("f")}`,
            ],
          },
        }),
        detail,
        target,
        { stage, reason },
      ),
    ).toThrow(/neither history 7 nor this deployment's selected source/u);
  });
});
