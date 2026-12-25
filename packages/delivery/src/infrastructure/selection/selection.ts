import { DeliveryError } from "#domain/error.ts";
import {
  PipelineRevisionSchema,
  type Environment,
  type PipelineRevision,
  type VersionSetRevision,
} from "#shared/contract.ts";
import type { CreateDeploymentV2 } from "#shared/model/contract.ts";
import {
  configurationRevision,
  version,
  type Transaction,
} from "#infrastructure/delivery-data.ts";
import type { Database } from "#infrastructure/database.ts";
import { required, wire } from "#infrastructure/delivery-records.ts";
import {
  optionalComponents,
  requiredComponents,
} from "#infrastructure/composition/automatic.ts";
import { RecipeDefinitionSchema } from "#shared/model/recipe-contract.ts";
import { recipeComponents } from "#shared/model/recipe-bindings.ts";
import {
  acceptedDeployment,
  carriedSetId,
  promotionSource,
  sourceRefusal,
} from "./promotion-source.ts";

/** The frozen inputs a request selects (model 4.9). */
export type FrozenSelection = {
  versionSet: VersionSetRevision;
  pipeline: PipelineRevision;
  configuration: Awaited<ReturnType<typeof configurationRevision>>;
  restoredDeploymentId: string | null;
  sourceEnvironmentId: string | null;
  /** Reasons the selected set revision is not eligible (4.12); empty when it is. */
  ineligible: string[];
};

async function pipelineRevision(tx: Transaction, id: string) {
  return PipelineRevisionSchema.parse(
    wire(required(await tx.pipeline.findUnique({ where: { id } }), "Recipe")),
  );
}

/** A pre-cutover platform recipe: it runs only through its exact typed request. */
export function legacyPlatformRecipe({ definition }: PipelineRevision) {
  return (
    definition.kind === "root-release" ||
    definition.kind === "control-plane" ||
    (definition.kind === "tofu" && "runnerImage" in definition)
  );
}

/**
 * The recipe and configuration a deploy or promote freezes: the binding the
 * catalog declares for the environment (4.12). The catalog is the authority
 * for every new selection, so a recipe or configuration change reaches the
 * environment with its next set revision, or with a `rebind` of the accepted
 * one (section 6). Only a rollback restores an older binding (P2).
 */
function declaredBinding(env: Environment) {
  return {
    recipeId: env.pipelineRevisionId,
    configurationId: env.declaredConfigurationId,
  };
}

async function serviceComponentEligibility(
  tx: Transaction | Database,
  env: Pick<Environment, "serviceId">,
  selected: VersionSetRevision,
) {
  const service = required(
    await tx.service.findUnique({ where: { id: env.serviceId } }),
    "Service",
  );
  const reasons: string[] = [];
  if (selected.lineage !== service.lineage)
    reasons.push(
      `set revision ${String(selected.revision)} is from a previous lineage (R5)`,
    );
  const components = new Set(Object.keys(selected.components));
  const missing = requiredComponents(service.components).filter(
    (name) => !components.has(name),
  );
  if (missing.length > 0)
    reasons.push(`set revision lacks ${missing.join(", ")} (K1)`);
  return { service, components, reasons };
}

/** Eligibility of a set revision for deploy and promote (4.12, K1, R5). */
async function eligibility(
  tx: Transaction,
  env: Environment,
  selected: VersionSetRevision,
): Promise<string[]> {
  const { reasons } = await serviceComponentEligibility(tx, env, selected);
  if (env.promotionSourceEnvironmentId !== null) {
    // Only the source's current, settled acceptance is eligible, never one
    // it has since replaced or one whose monitor alarmed (4.12, W3).
    const refused = await sourceRefusal(
      tx,
      env.promotionSourceEnvironmentId,
      env.serviceId,
      selected.id,
    );
    if (refused !== null) reasons.push(refused.reason);
  }
  return reasons;
}

/**
 * Eligibility of an accepted set revision for `rebind` against the service's
 * current lineage, required components, and the newly declared recipe's
 * required bound components (INC-121). A rebind must never freeze an
 * incomplete artifact set when a recipe or component list adds a required
 * component.
 */
export async function rebindEligibility(
  tx: Transaction | Database,
  env: Pick<Environment, "serviceId">,
  selected: VersionSetRevision,
  pipeline: Pick<PipelineRevision, "id" | "definition">,
): Promise<string[]> {
  const { service, components, reasons } = await serviceComponentEligibility(
    tx,
    env,
    selected,
  );
  const parsedRecipe = RecipeDefinitionSchema.safeParse(pipeline.definition);
  if (parsedRecipe.success) {
    const optional = optionalComponents(service.components);
    const missingRecipe = recipeComponents(parsedRecipe.data).filter(
      (name) => !optional.has(name) && !components.has(name),
    );
    if (missingRecipe.length > 0)
      reasons.push(
        `recipe ${pipeline.id} requires ${missingRecipe.join(", ")} which set revision ${String(selected.revision)} lacks`,
      );
  }
  return reasons;
}

async function rebindSelection(
  tx: Transaction,
  input: CreateDeploymentV2,
  env: Environment,
) {
  const accepted = await acceptedDeployment(tx, env);
  if (accepted === null)
    throw new DeliveryError(
      "CONFLICT",
      `${env.id} has no accepted selection to rebind`,
    );
  // The catalog is the authority for candidates: a rebind moves to the
  // declared revisions (section 6, configuration or recipe change).
  if (
    (input.recipeRevisionId !== undefined &&
      input.recipeRevisionId !== env.pipelineRevisionId) ||
    (input.configurationRevisionId !== undefined &&
      input.configurationRevisionId !== env.declaredConfigurationId)
  )
    throw new DeliveryError(
      "INVALID",
      `Rebind moves ${env.id} to its declared recipe ${env.pipelineRevisionId} and configuration ${env.declaredConfigurationId}`,
    );
  const recipeId = input.recipeRevisionId ?? accepted.pipelineRevisionId;
  const configurationId =
    input.configurationRevisionId ?? accepted.configurationId;
  if (
    recipeId === accepted.pipelineRevisionId &&
    configurationId === accepted.configurationId
  )
    throw new DeliveryError(
      "CONFLICT",
      `${env.id} already runs recipe ${recipeId} with configuration ${configurationId}`,
    );
  return {
    versionSetId: accepted.versionSetRevisionId,
    recipeId,
    configurationId,
  };
}

async function frozen(
  tx: Transaction,
  env: Pick<Environment, "serviceId">,
  ids: { versionSetId: string; recipeId: string; configurationId: string },
) {
  return {
    versionSet: await version(
      tx,
      await carriedSetId(tx, ids.versionSetId, env.serviceId),
    ),
    pipeline: await pipelineRevision(tx, ids.recipeId),
    configuration: await configurationRevision(tx, ids.configurationId),
  };
}

/**
 * The selection a model request freezes: `deploy` names a set revision and
 * `promote` takes the source's accepted one, both under the declared recipe
 * and configuration; `rollback` restores the named deployment's selection in
 * full, once `freezeSelection` has checked it is a candidate; `rebind` keeps the accepted set revision under the declared recipe
 * or configuration (4.9, 4.12, L2, P2).
 */
export async function selectDeployment(
  tx: Transaction,
  input: CreateDeploymentV2,
  env: Environment,
): Promise<FrozenSelection> {
  switch (input.kind) {
    case "deploy":
    case "channel-publish":
    case "operator-run": {
      const selected = await frozen(tx, env, {
        versionSetId: required(
          input.versionSetRevisionId ?? null,
          "Set revision",
        ),
        ...declaredBinding(env),
      });
      return {
        ...selected,
        restoredDeploymentId: null,
        sourceEnvironmentId: null,
        ineligible: await eligibility(tx, env, selected.versionSet),
      };
    }
    case "promote": {
      const versionSetId = await promotionSource(
        tx,
        env,
        input.sourceEnvironmentId,
      );
      const selected = await frozen(tx, env, {
        versionSetId,
        ...declaredBinding(env),
      });
      const reasons = await eligibility(tx, env, selected.versionSet);
      if (reasons.length > 0)
        throw new DeliveryError(
          "INVALID",
          `Promotion is not eligible: ${reasons.join("; ")}`,
        );
      return {
        ...selected,
        restoredDeploymentId: null,
        sourceEnvironmentId: input.sourceEnvironmentId ?? null,
        ineligible: [],
      };
    }
    case "rollback": {
      const restoredId = required(
        input.selectionDeploymentId ?? null,
        "Restored deployment",
      );
      const restored = required(
        await tx.deployment.findUnique({ where: { id: restoredId } }),
        "Restored deployment",
      );
      // A rollback restores the selection exactly as frozen, a previous
      // lineage included (R5, P2).
      return {
        ...(await frozen(tx, env, {
          versionSetId: restored.versionSetRevisionId,
          recipeId: restored.pipelineRevisionId,
          configurationId: restored.configurationId,
        })),
        restoredDeploymentId: restored.id,
        sourceEnvironmentId: null,
        ineligible: [],
      };
    }
    case "rebind": {
      const selected = await frozen(
        tx,
        env,
        await rebindSelection(tx, input, env),
      );
      const reasons = await rebindEligibility(
        tx,
        env,
        selected.versionSet,
        selected.pipeline,
      );
      if (reasons.length > 0)
        throw new DeliveryError(
          "CONFLICT",
          `awaiting_complete_artifacts: ${reasons.join("; ")}`,
        );
      return {
        ...selected,
        restoredDeploymentId: null,
        sourceEnvironmentId: null,
        ineligible: [],
      };
    }
    case "retire-host":
      throw new DeliveryError(
        "INVALID",
        "A retained host retires through the worker retirement request",
      );
  }
}

/** A recipe kind takes its matching deployment kind. */
export function requireKindForRecipe(
  kind: CreateDeploymentV2["kind"],
  pipeline: PipelineRevision,
) {
  const recipeKind = pipeline.definition.kind;
  const needs =
    recipeKind === "channel"
      ? "channel-publish"
      : recipeKind === "operator-run"
        ? "operator-run"
        : null;
  if (
    (needs !== null && kind === "deploy") ||
    (kind !== needs && (kind === "channel-publish" || kind === "operator-run"))
  )
    throw new DeliveryError(
      "INVALID",
      `A ${recipeKind} recipe is realised by ${needs ?? "deploy"}, not ${kind}`,
    );
}
