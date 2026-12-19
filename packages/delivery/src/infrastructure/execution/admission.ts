import { Prisma } from "#generated/prisma/client.ts";
import { DeliveryError } from "#domain/error.ts";
import {
  PipelineRevisionSchema,
  type Environment,
  type StoredRecipeDefinition,
} from "#shared/contract.ts";
import {
  type AdmissionSnapshot,
  AdmissionSnapshotSchema,
} from "#shared/model/admission-contract.ts";
import { RecipeDefinitionSchema } from "#shared/model/recipe-contract.ts";
import { isExternalConditionStageKey } from "#shared/model/stage-keys.ts";
import {
  recipeInstances,
  recipeRunners,
} from "#shared/model/recipe-bindings.ts";
import {
  artifact,
  orderKey,
  type Transaction,
} from "#infrastructure/delivery-data.ts";
import { liveSet } from "#infrastructure/composition/automatic.ts";
import { required, wire } from "#infrastructure/delivery-records.ts";
import { targetInstances } from "./ownership.ts";
import { legacyPipelineOf } from "./legacy-recipe.ts";

/** A model recipe, or null for a pre-cutover pipeline. */
export function modelRecipeOf(definition: StoredRecipeDefinition) {
  const parsed = RecipeDefinitionSchema.safeParse(definition);
  return parsed.success && legacyPipelineOf(definition) === null
    ? parsed.data
    : null;
}

/**
 * Whether a model recipe defers acquiring the shared `platform` lock until its
 * mutating `step-apply` stage starts, rather than holding it across read-only
 * `step-plan` and human `step-approve` (AI-907).
 */
export function defersPlatformLockToApply(
  definition: StoredRecipeDefinition,
): boolean {
  return modelRecipeOf(definition)?.kind === "tofu";
}

/** Instances a deployment locks in canonical order and whether claim takes the shared lock (T1). */
export function admissionTargets(
  definition: StoredRecipeDefinition,
  application: string | null,
) {
  const model = modelRecipeOf(definition);
  if (model === null) {
    const legacy = required(legacyPipelineOf(definition), "Recipe");
    return { instances: targetInstances(legacy, application), shared: false };
  }
  return {
    instances: recipeInstances(model).toSorted(),
    shared: sharedLockAtClaim(model),
  };
}

function sharedLockAtClaim(
  definition: ReturnType<typeof modelRecipeOf>,
): boolean {
  if (definition === null) return false;
  switch (definition.kind) {
    case "kubernetes-application":
      return definition.sharedLock === "platform";
    case "tofu":
      return false;
    case "operator-run":
      return (
        definition.wrapped.kind !== "host" &&
        (definition.wrapped.kind === "tofu" ||
          sharedLockAtClaim(definition.wrapped))
      );
    case "compound":
      return definition.subRecipes.some((sub) =>
        sharedLockAtClaim(sub.definition),
      );
    case "static-site":
    case "channel":
      return false;
  }
}

function keyAtLeast(candidate: string | null, floor: string | null) {
  // A manual set revision carries no order key; any acceptance satisfies it.
  return floor === null || (candidate !== null && candidate >= floor);
}

/**
 * A brand-new service's RBAC grant lands in argocd/prod's declared
 * configuration; wait for argocd/prod to accept its declared binding before
 * the initial deployment calls ArgoCD (AI-906).
 */
function requireInitialArgoBinding(
  dependent: { acceptedDeploymentId: string | null } | null,
  prerequisiteId: string,
  prerequisite: {
    declaredConfigurationId: string;
    pipelineRevisionId: string;
  },
  accepted: { configurationId: string; pipelineRevisionId: string },
) {
  if (
    prerequisiteId !== "argocd/prod" ||
    dependent?.acceptedDeploymentId !== null
  )
    return;
  if (
    accepted.configurationId !== prerequisite.declaredConfigurationId ||
    accepted.pipelineRevisionId !== prerequisite.pipelineRevisionId
  )
    throw new DeliveryError(
      "BUSY",
      `Waiting for ${prerequisiteId} to accept its declared configuration ${prerequisite.declaredConfigurationId} and recipe ${prerequisite.pipelineRevisionId}`,
    );
}

/** Every prerequisite edge holds now; the accepted selections it found (Z1). */
async function prerequisites(
  tx: Transaction,
  row: { environmentId: string; versionSetRevisionId: string },
  options: { initialClaim: boolean },
): Promise<AdmissionSnapshot["prerequisites"]> {
  const dependent = options.initialClaim
    ? await tx.environment.findUniqueOrThrow({
        where: { id: row.environmentId },
        select: { acceptedDeploymentId: true },
      })
    : null;
  const selected = await tx.versionSet.findUniqueOrThrow({
    where: { id: row.versionSetRevisionId },
  });
  const floor = orderKey(selected.orderMajor, selected.orderMinor);
  const frozen: AdmissionSnapshot["prerequisites"] = [];
  for (const edge of await tx.prerequisiteEdge.findMany({
    where: { dependentId: row.environmentId },
    orderBy: { prerequisiteId: "asc" },
  })) {
    const prerequisite = await tx.environment.findUniqueOrThrow({
      where: { id: edge.prerequisiteId },
    });
    const accepted =
      prerequisite.acceptedDeploymentId === null
        ? null
        : await tx.deployment.findUniqueOrThrow({
            where: { id: prerequisite.acceptedDeploymentId },
            include: { configuration: false },
          });
    const set =
      accepted === null
        ? null
        : await tx.versionSet.findUniqueOrThrow({
            where: { id: accepted.versionSetRevisionId },
          });
    const key = set === null ? null : orderKey(set.orderMajor, set.orderMinor);
    if (
      accepted === null ||
      set === null ||
      (edge.rule === "same-or-later-order-key" && !keyAtLeast(key, floor))
    )
      throw new DeliveryError(
        "BUSY",
        `Waiting for ${edge.prerequisiteId} to accept a qualifying selection (${edge.rule})`,
      );
    requireInitialArgoBinding(
      dependent,
      edge.prerequisiteId,
      prerequisite,
      accepted,
    );
    frozen.push({
      environmentId: edge.prerequisiteId,
      rule:
        edge.rule === "any-accepted"
          ? "any-accepted"
          : "same-or-later-order-key",
      deploymentId: accepted.id,
      versionSetRevisionId: set.id,
      orderKey: key,
    });
  }
  return frozen;
}

async function runners(
  tx: Transaction,
  definition: ReturnType<typeof modelRecipeOf>,
): Promise<AdmissionSnapshot["runners"]> {
  if (definition === null) return [];
  const frozen: AdmissionSnapshot["runners"] = [];
  for (const runner of recipeRunners(definition)) {
    const live = await liveSet(tx, runner.service);
    const entry = live?.entries.find(
      (candidate) => candidate.component === runner.component,
    );
    if (entry === undefined)
      throw new DeliveryError(
        "BUSY",
        `Runner ${runner.service} ${runner.component} has no live artifact yet`,
      );
    frozen.push({ ...runner, artifact: await artifact(tx, entry.artifactId) });
  }
  return frozen;
}

/** Freeze what admission found; any unmet input keeps the deployment queued (Z1). */
export async function freezeAdmission(
  tx: Transaction,
  row: { environmentId: string; versionSetRevisionId: string },
  definition: StoredRecipeDefinition,
): Promise<AdmissionSnapshot> {
  return AdmissionSnapshotSchema.parse({
    prerequisites: await prerequisites(tx, row, { initialClaim: true }),
    runners: await runners(tx, modelRecipeOf(definition)),
  });
}

/** A retried deployment rechecks its prerequisites against today's acceptances (Z1). */
export async function recheckAdmission(
  tx: Transaction,
  row: {
    environmentId: string;
    versionSetRevisionId: string;
    admissionSnapshot: unknown;
  },
) {
  if (row.admissionSnapshot === null) return;
  AdmissionSnapshotSchema.parse(row.admissionSnapshot);
  await prerequisites(tx, row, { initialClaim: false });
}

/**
 * Serialize worker claims on either end of a promotion edge while the other
 * end owns a rollout or its recovery. The source's live routing must stay on
 * the promoted candidate through promote-time verification (AI-857, AI-1124).
 * An owning promotion keeps its frozen source through catalog changes. Host
 * retirements preserve the candidate and remain unblocked.
 */
export async function requireRelatedWorkerRolloutsIdle(
  tx: Transaction,
  row: {
    id: string;
    environmentId: string;
    kind: string;
    workerSnapshot: unknown;
  },
  promotionSourceId: string | null,
) {
  if (row.workerSnapshot === null || row.kind === "retire-host") return;
  const blocker = await tx.deployment.findFirst({
    where: {
      id: { not: row.id },
      OR: [{ status: "running" }, { recoveryRequired: true }],
      kind: { not: "retire-host" },
      NOT: [
        { workerSnapshot: { equals: Prisma.DbNull } },
        { workerSnapshot: { equals: Prisma.JsonNull } },
      ],
      AND: {
        OR: [
          { environment: { promotionSourceEnvironmentId: row.environmentId } },
          { kind: "promote", sourceEnvironmentId: row.environmentId },
          ...(promotionSourceId === null
            ? []
            : [{ environmentId: promotionSourceId }]),
        ],
      },
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, environmentId: true },
  });
  if (blocker !== null) {
    const relation =
      blocker.environmentId === promotionSourceId
        ? "promotion source"
        : "dependent";
    throw new DeliveryError(
      "BUSY",
      `Waiting for ${relation} worker rollout ${blocker.id} in ${blocker.environmentId} to settle before advancing ${row.environmentId}`,
    );
  }
}

export async function admissionDefinition(tx: Transaction, id: string) {
  return PipelineRevisionSchema.parse(
    wire(required(await tx.pipeline.findUnique({ where: { id } }), "Pipeline")),
  ).definition;
}

/** Read the queued target and input gates without taking ownership. */
export async function inspectQueuedAdmission(
  tx: Transaction,
  row: Parameters<typeof requireRelatedWorkerRolloutsIdle>[1] & {
    versionSetRevisionId: string;
  },
  input: Pick<Environment, "promotionSourceEnvironmentId"> & {
    definition: StoredRecipeDefinition;
    instances: string[];
  },
): Promise<AdmissionSnapshot> {
  const { definition, instances, promotionSourceEnvironmentId } = input;
  if (instances.length === 0)
    throw new DeliveryError("INVALID", "Pipeline has no deployment target");
  for (const instance of instances) {
    const held = await tx.targetLock.findUnique({ where: { instance } });
    if (held !== null && held.deploymentId !== row.id)
      throw new DeliveryError(
        "BUSY",
        `Deployment target ${instance} is owned by another deployment`,
      );
  }
  await requireRelatedWorkerRolloutsIdle(tx, row, promotionSourceEnvironmentId);
  // Freeze prerequisites, runners and accepted-elsewhere artifacts before
  // any ownership is taken (Z1).
  return freezeAdmission(tx, row, definition);
}

/** Refuses when another self-hosted deployment is running or quarantined (D8). */
export async function requireNoSelfHostedBarrierHolder(
  tx: Transaction,
  deploymentId: string,
) {
  const holder = await tx.deployment.findFirst({
    where: {
      id: { not: deploymentId },
      service: { selfHosted: true },
      OR: [{ status: "running" }, { recoveryRequired: true }],
    },
    select: { id: true, environmentId: true },
  });
  if (holder !== null)
    throw new DeliveryError(
      "BUSY",
      `Self-hosted deployment ${holder.id} of ${holder.environmentId} holds the dispatch barrier`,
    );
}

/**
 * Settling a read-only external-condition gate lets its deployment go on to
 * change its target. A deployment parked at such a gate does not hold a
 * self-hosted release's drain (D8), so the gate settles only under
 * `delivery:claim` while no self-hosted deployment holds the dispatch
 * barrier; on BUSY the executor keeps waiting at the gate.
 */
export function leavesExternalCondition(input: {
  key: string;
  status: string;
}) {
  return input.status === "succeeded" && isExternalConditionStageKey(input.key);
}

/** Refuses an external-condition gate's settlement under the dispatch barrier (D8). */
export async function admitExternalConditionExit(
  tx: Transaction,
  row: { id: string },
  existing: { status: string } | null,
  input: { key: string; status: string },
) {
  // A replay of the settlement it already recorded changes nothing.
  if (!leavesExternalCondition(input) || existing?.status === "succeeded")
    return;
  await requireNoSelfHostedBarrierHolder(tx, row.id);
}
