import { z } from "zod";
import { DeliveryError } from "#domain/error.ts";
import type { DeploymentDetail, EvidenceInput } from "#shared/contract.ts";
import { deliveryOperationId } from "#shared/operation-id.ts";
import {
  helmSource,
  type RecipeDefinition,
  RecipeDefinitionSchema,
} from "#shared/model/recipe-contract.ts";
import type { KubernetesStep } from "#shared/model/recipe-steps.ts";
import {
  EXTERNAL_CONDITION_STEP_KINDS,
  stepStageKey,
  subRecipeStageKey,
} from "#shared/model/stage-keys.ts";
import type { ApplicationReader } from "#infrastructure/kubernetes/application-reader.ts";
import type { KubernetesRead } from "#infrastructure/kubernetes/projected-reader.ts";
import { inspectRecordedTestStageJobs } from "./test-stage-jobs.ts";
import { ArgoRecoverySchema, type SyncTarget } from "./unsynced.ts";

/** Pre-sync Application steps that read live state without mutating external targets. */
const READ_ONLY_PRE_SYNC_STEPS: ReadonlySet<KubernetesStep["kind"]> = new Set(
  EXTERNAL_CONDITION_STEP_KINDS,
);

export function modelSyncTarget(
  recipe: Extract<RecipeDefinition, { kind: "kubernetes-application" }>,
  index?: number,
): SyncTarget {
  const qualify = (key: string) =>
    index === undefined ? key : subRecipeStageKey(index, key);
  const stage = qualify(stepStageKey("step", "sync"));
  const applySafetyStage = qualify(stepStageKey("step", "apply-safety"));
  const readOnlyPreSync = recipe.steps
    .filter((step) => READ_ONLY_PRE_SYNC_STEPS.has(step.kind))
    .map((step) => qualify(stepStageKey("step", step.kind)));
  const helm = helmSource(recipe.application.source);
  return {
    application: recipe.application.name,
    stage,
    applySafetyStage,
    recipe,
    ...(helm === null
      ? {}
      : {
          helmChart: {
            repoURL: helm.repoURL,
            chart: helm.chart,
            chartComponent: recipe.chartComponent,
          },
        }),
    preSyncStages: [applySafetyStage, ...readOnlyPreSync],
    declaredStages: [
      ...recipe.steps.map((step) => qualify(stepStageKey("step", step.kind))),
      ...recipe.oracle.tests.map((test) =>
        qualify(stepStageKey("test", test.suite)),
      ),
    ],
  };
}

/** Deployment kinds a later release can simply redo or reverse. */
const REVERSIBLE_DEPLOYMENT_KINDS: ReadonlySet<string> = new Set([
  "deploy",
  "promote",
  "rollback",
  "rebind",
  "channel-publish",
]);

const REVERSIBLE_STEPS: ReadonlySet<KubernetesStep["kind"]> = new Set([
  "apply-safety",
  "sync",
  "worker-rollout",
  "static-site",
  "archive",
  ...EXTERNAL_CONDITION_STEP_KINDS,
]);

/**
 * The Applications a reversible recipe writes (none for a site or channel), or
 * null when it may not be released unproven: anything not listed here, such as
 * a cluster or Minecraft upgrade, operator-run work or a Forum migration.
 */
function reversibleTargets(
  recipe: RecipeDefinition,
  index?: number,
): SyncTarget[] | null {
  switch (recipe.kind) {
    case "kubernetes-application":
      // The independent control-plane upgrade is a cluster upgrade, not an app.
      return recipe.application.name !== "delivery-control-plane" &&
        recipe.steps.every((step) => REVERSIBLE_STEPS.has(step.kind))
        ? [modelSyncTarget(recipe, index)]
        : null;
    case "static-site":
    case "channel":
      return [];
    case "compound": {
      const members = recipe.subRecipes.map((sub, position) =>
        reversibleTargets(sub.definition, position),
      );
      return members.every((member) => member !== null) ? members.flat() : null;
    }
    case "tofu":
    case "operator-run":
      return null;
  }
}

/**
 * The Applications of a deployment a later release can redo or reverse, or
 * null when this one is not such a deployment.
 */
export function reversibleDeploymentTargets(
  definition: unknown,
  kind: string,
): SyncTarget[] | null {
  const model = RecipeDefinitionSchema.safeParse(definition);
  return model.success && REVERSIBLE_DEPLOYMENT_KINDS.has(kind)
    ? reversibleTargets(model.data)
    : null;
}

const QuietApplicationSchema = z.object({
  metadata: ArgoRecoverySchema.shape.metadata,
  operation: z.unknown().optional(),
  status: z.object({
    operationState: z
      .object({
        phase: z.enum(["Succeeded", "Failed", "Error"]),
        finishedAt: z.iso.datetime({ offset: true }),
      })
      .optional(),
    resources: z
      .array(
        z.object({
          kind: z.string(),
          health: z.object({ status: z.string() }).optional(),
        }),
      )
      .default([]),
  }),
});

/** ArgoCD reports these for a Job that has not finished. */
const UNFINISHED_JOB_HEALTH: ReadonlySet<string> = new Set([
  "Progressing",
  "Suspended",
  "Unknown",
]);

/**
 * An Application with nothing in flight: no requested or running operation and
 * no unfinished Job. What it now holds is not judged; the next release
 * rewrites it.
 */
function quietApplication(
  raw: unknown,
  detail: DeploymentDetail,
  application: string,
): EvidenceInput {
  const operationId = deliveryOperationId(
    `${detail.deployment.id}:quiet:${application}`,
  );
  const evidence = (observed: string): EvidenceInput => ({
    kind: "reconciliation",
    operationId,
    summary: `Quiet target: ${observed}`,
  });
  if (raw === null && detail.previousAcceptedVersionSet === null)
    return evidence(`${application} is absent before any accepted release`);
  const parsed = QuietApplicationSchema.safeParse(raw);
  const current = parsed.data;
  if (
    current?.metadata.name !== application ||
    current.metadata.annotations["delivery.shepherdjerred.com/environment"] !==
      detail.environment.id ||
    (current.operation !== undefined && current.operation !== null) ||
    current.status.resources.some(
      (entry) =>
        entry.kind === "Job" &&
        UNFINISHED_JOB_HEALTH.has(entry.health?.status ?? ""),
    )
  )
    throw new DeliveryError(
      "CONFLICT",
      `Application ${application} is not provably quiet; keep target ownership`,
    );
  const operation = current.status.operationState;
  return evidence(
    `${application} resourceVersion ${current.metadata.resourceVersion}, no operation in flight${operation === undefined ? "" : `, last ${operation.phase} at ${operation.finishedAt}`}`,
  );
}

/**
 * The quiet proof of a failed deployment that may simply be released: nothing
 * of it can still be changing its target. It never infers what was applied.
 */
export async function inspectQuietTargets(
  detail: DeploymentDetail,
  reason: string,
  options: {
    readApplication: ApplicationReader;
    readWorkerJobs?: KubernetesRead;
  },
): Promise<EvidenceInput[]> {
  const targets = reversibleDeploymentTargets(
    detail.pipeline.definition,
    detail.deployment.kind,
  );
  if (targets === null)
    throw new DeliveryError(
      "INVALID",
      "This target stays held until its own recovery proves it",
    );
  const tests = await inspectRecordedTestStageJobs(
    detail,
    targets,
    options.readWorkerJobs,
  );
  const quiet: EvidenceInput[] = [];
  for (const { application } of targets)
    quiet.push(
      quietApplication(
        await options.readApplication(application),
        detail,
        application,
      ),
    );
  if (quiet.length === 0)
    quiet.push({
      kind: "reconciliation",
      operationId: deliveryOperationId(`${detail.deployment.id}:quiet`),
      summary:
        "Quiet target: the stopped executor can no longer record the intent each write needs",
    });
  return [...quiet, ...tests, { kind: "preflight", summary: reason }];
}
