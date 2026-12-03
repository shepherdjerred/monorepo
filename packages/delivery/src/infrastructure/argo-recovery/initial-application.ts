import { DeliveryError } from "#domain/error.ts";
import type { ApplicationReader } from "#infrastructure/kubernetes/application-reader.ts";
import { fingerprint } from "#infrastructure/delivery-records.ts";
import { deliveryWorkflowId, type DeploymentDetail } from "#shared/contract.ts";
import { recordedByStage } from "#shared/evidence/scope.ts";
import { renderApplication } from "#shared/model/application-render.ts";
import type { RecipeDefinition } from "#shared/model/recipe-contract.ts";
import { deliveryOperationId } from "#shared/operation-id.ts";
import {
  ARTIFACTS_FIRST_RELEASE,
  proveInitialApplication,
  type FirstReleaseNamespaceReader,
} from "./first-release-native.ts";
import type { SettledApplicationReadback, SyncTarget } from "./unsynced.ts";

type Stage = DeploymentDetail["stages"][number];
type OrdinaryRecipe = Extract<
  RecipeDefinition,
  { kind: "kubernetes-application" }
>;

/** The original writer records a body hash and exact stage ownership, but no UID. */
function creationReceipt(
  detail: DeploymentDetail,
  safety: Stage,
  body: ReturnType<typeof renderApplication>,
) {
  const id = detail.deployment.id;
  const digest = fingerprint(body);
  const revision = body.spec.source.targetRevision;
  const summary = `Application ${body.metadata.name} created from the recipe's full body (sha256 ${digest}); managed resources at ${revision} are apply-safe`;
  const receipts = detail.evidence.filter(
    (entry) =>
      recordedByStage(entry.id, id, safety.key) &&
      entry.summary.startsWith("Application "),
  );
  const receipt = receipts[0];
  if (
    digest !== ARTIFACTS_FIRST_RELEASE.bodyDigest ||
    receipts.length !== 1 ||
    receipt?.summary !== summary ||
    receipt.kind !== "preflight" ||
    receipt.deploymentId !== id ||
    receipt.operationId !== safety.operationId
  )
    throw new DeliveryError(
      "CONFLICT",
      `Application ${body.metadata.name} has no unique exact full-body creation receipt for its apply-safety stage; keep target ownership`,
    );
  return digest;
}

function hasFirstReleaseCustody(detail: DeploymentDetail, target: SyncTarget) {
  const { deployment, environment } = detail;
  return (
    deployment.status === "failed" &&
    deployment.kind === "deploy" &&
    deployment.recoveryRequired &&
    deployment.workflowId === deliveryWorkflowId(deployment.id) &&
    deployment.workflowRunId !== null &&
    deployment.handoffAt === null &&
    !detail.selfHosted &&
    deployment.expectedGeneration === 0 &&
    environment.lifecycle === "active" &&
    environment.generation === 0 &&
    environment.application === target.application &&
    deployment.environmentId === environment.id &&
    environment.activeDeploymentId === deployment.id &&
    environment.acceptedDeploymentId === null &&
    environment.acceptedVersionSetRevisionId === null &&
    environment.observedVersionSetRevisionId === null &&
    deployment.previousAcceptedDeploymentId === null &&
    deployment.previousAcceptedVersionSetRevisionId === null &&
    detail.previousAcceptedVersionSet === null
  );
}

function requireInitialStages(detail: DeploymentDetail, target: SyncTarget) {
  const { deployment, stages } = detail;
  const identity = deliveryOperationId(deployment.id);
  const safety = stages.find((entry) => entry.key === target.applySafetyStage);
  const sync = stages.find((entry) => entry.key === target.stage);
  if (
    !hasFirstReleaseCustody(detail, target) ||
    stages.length !== 2 ||
    safety?.status !== "succeeded" ||
    sync?.status !== "running" ||
    safety.deploymentId !== deployment.id ||
    sync.deploymentId !== deployment.id ||
    safety.operationId !== identity ||
    sync.operationId !== identity ||
    deployment.startedAt === null ||
    deployment.finishedAt === null ||
    safety.startedAt === null ||
    sync.startedAt === null ||
    Date.parse(deployment.startedAt) > Date.parse(safety.startedAt) ||
    Date.parse(safety.startedAt) > Date.parse(safety.updatedAt) ||
    Date.parse(safety.updatedAt) > Date.parse(sync.startedAt) ||
    Date.parse(sync.startedAt) > Date.parse(deployment.finishedAt)
  )
    throw new DeliveryError(
      "CONFLICT",
      `Application ${target.application} is not an owned first deployment with an exact open sync stage; keep target ownership`,
    );
  return {
    safety,
    identity,
    creationWindow: {
      startedAt: safety.startedAt,
      finishedAt: safety.updatedAt,
      deploymentFinishedAt: deployment.finishedAt,
    },
  };
}

function matchesVerifiedSelection(detail: DeploymentDetail) {
  const { deployment, environment, pipeline, versionSet } = detail;
  const expected = ARTIFACTS_FIRST_RELEASE;
  const chart = versionSet.components[expected.component];
  return (
    environment.id === expected.environment &&
    pipeline.id === expected.recipe &&
    deployment.pipelineRevisionId === pipeline.id &&
    deployment.versionSetRevisionId === versionSet.id &&
    deployment.configurationId === detail.configuration.id &&
    chart?.kind === "chart" &&
    chart.uri === expected.uri &&
    chart.version === expected.version &&
    chart.digest === expected.digest
  );
}

/** Specialized and compound releases keep their existing recovery readers. */
export function initialApplicationRecipe(
  detail: DeploymentDetail,
): OrdinaryRecipe | null {
  const { definition } = detail.pipeline;
  const expected = ARTIFACTS_FIRST_RELEASE;
  return matchesVerifiedSelection(detail) &&
    definition.kind === "kubernetes-application" &&
    definition.chartComponent === expected.component &&
    definition.application.name === expected.application &&
    definition.application.destination.server ===
      "https://kubernetes.default.svc" &&
    definition.application.destination.namespace === expected.namespace &&
    definition.application.lifecycle === "retain" &&
    definition.steps.length === 2 &&
    definition.steps[0]?.kind === "apply-safety" &&
    definition.steps[1]?.kind === "sync" &&
    !definition.steps.some((step) => step.pointOfNoReturn)
    ? definition
    : null;
}

export async function inspectInitialApplication(input: {
  raw: unknown;
  detail: DeploymentDetail;
  recipe: OrdinaryRecipe;
  target: SyncTarget;
  reason: string;
  readApplication: ApplicationReader;
  readNamespace: FirstReleaseNamespaceReader | undefined;
}): Promise<SettledApplicationReadback> {
  const {
    raw,
    detail,
    recipe,
    target,
    reason,
    readApplication,
    readNamespace,
  } = input;
  const { safety, identity, creationWindow } = requireInitialStages(
    detail,
    target,
  );
  const body = renderApplication({
    recipe,
    environmentId: detail.environment.id,
    configuration: detail.configuration.content,
    artifacts: detail.versionSet.components,
  });
  const digest = creationReceipt(detail, safety, body);
  const observed = proveInitialApplication(raw, body, creationWindow);
  if (readNamespace === undefined)
    throw new DeliveryError(
      "PAUSED",
      `Independent first-release namespace readback for ${target.application} is unavailable; keep target ownership`,
    );
  await readNamespace(body.spec.destination.namespace);
  const after = await readApplication(target.application);
  const reread = proveInitialApplication(after, body, creationWindow);
  if (
    reread.uid !== observed.uid ||
    reread.resourceVersion !== observed.resourceVersion
  )
    throw new DeliveryError(
      "CONFLICT",
      `Application ${target.application} changed during the independent namespace read; keep target ownership`,
    );
  return {
    identity,
    evidence: {
      kind: "reconciliation",
      operationId: identity,
      summary: `Independent first-release Application readback: ${target.application}, UID ${observed.uid}, resourceVersion ${observed.resourceVersion}, created ${observed.creationTimestamp} during apply-safety, exact full body sha256 ${digest}. No Argo operation or history exists, and the compared destination namespace ${body.spec.destination.namespace} is absent. ${reason}`,
    },
  };
}
