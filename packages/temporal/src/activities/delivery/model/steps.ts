import { ApplicationFailure, Context } from "@temporalio/activity";
import { z } from "zod";
import { withActivityHeartbeat } from "#activities/activity-heartbeat.ts";
import type { EvidenceInput } from "@shepherdjerred/delivery/contract";
import type { RecipeDefinition } from "@shepherdjerred/delivery/model-contract";
import { deliveryRequest } from "#lib/delivery/client.ts";
import type { DeliveryModelStepResult } from "#shared/delivery-executor.ts";
import {
  deploymentSteps,
  oracleProbes,
  requireModelRecipe,
  requireSettledBefore,
  requireStep,
  resumeAt,
  stepRecipe,
  type KubernetesApplicationRecipe,
  type ModelStep,
} from "#lib/delivery/model/recipe.ts";
import { applySafety, enableSelfHeal, sync } from "./kubernetes.ts";
import { oracleEvidence, runTestStep } from "./oracle.ts";
import { awaitAttestations } from "./operator-run.ts";
import { runWorkerRolloutStep } from "./worker-rollout.ts";
import { runMinecraftUpgradeStep } from "./minecraft-upgrade.ts";
import { runPlayersOfflineStep } from "./players-offline.ts";
import { runStreamIdleStep } from "./stream-idle.ts";
import { runChannelStep } from "./channel.ts";
import { stepLease, withLeaseRenewal } from "./lease.ts";
import { runStaticSiteStep } from "./static-site.ts";
import { requireSyncedBefore } from "./step-order.ts";
import { runForumBundleStep } from "./forum-bundle.ts";
import {
  deploymentDetail,
  deploymentPath,
  executorIdentity,
  requireOwned,
} from "./stages.ts";

/** The frozen step keys and the first unsettled one (intent before effect). */
export async function planDeliveryModel(id: string) {
  const current = await requireOwned(id);
  const steps = deploymentSteps(current);
  return {
    keys: steps.map((step) => step.key),
    resumeAt: resumeAt(steps, current.stages),
    // Tofu steps hold platform authority and run on its own queue.
    platform: steps
      .filter((step) => step.adapter === "tofu")
      .map((step) => step.key),
    // A self-hosted service's executor hands off after applying (D8).
    handoff: current.selfHosted,
    // Steps the Workflow may run again after a transient failure.
    retryable: steps
      .filter((step) => retryable(current, step))
      .map((step) => step.key),
  };
}

/**
 * A step that resumes safely: an Application's apply-safety and sync (by
 * request id), a site activation (by its receipt) and a Tofu plan (by its Job
 * name). Never a Tofu apply, Minecraft, control-plane, host retirement or
 * operator-run work.
 */
function retryable(
  current: Awaited<ReturnType<typeof requireOwned>>,
  step: ModelStep,
): boolean {
  if (current.deployment.kind === "retire-host") return false;
  if (step.adapter === "static-site") return true;
  if (step.adapter === "tofu") return step.kind === "plan";
  if (step.adapter !== "kubernetes") return false;
  if (!["apply-safety", "sync", "static-site"].includes(step.step.kind))
    return false;
  const owner = stepRecipe(requireModelRecipe(current), step.key);
  return (
    owner.kind === "kubernetes-application" &&
    owner.application.name !== "delivery-control-plane" &&
    owner.steps.every((member) => member.kind !== "minecraft-upgrade")
  );
}

/** Each step renews the lease under the executor's own identity (D7). */
export async function renewDeliveryLease(id: string) {
  await deliveryRequest(
    `${deploymentPath(id)}/lease`,
    z.unknown(),
    executorIdentity(),
  );
}

function kubernetes(recipe: RecipeDefinition): KubernetesApplicationRecipe {
  if (recipe.kind !== "kubernetes-application")
    throw new Error(`A ${recipe.kind} recipe has no Kubernetes steps`);
  return recipe;
}

function missingAdapter(kind: string): never {
  throw ApplicationFailure.nonRetryable(
    `This executor version has no ${kind} step adapter; the deployment stays owned for inspection`,
    "DeliveryModelAdapterMissing",
  );
}

async function runKubernetesStep(
  current: Awaited<ReturnType<typeof requireOwned>>,
  recipe: KubernetesApplicationRecipe,
  steps: readonly ModelStep[],
  frozen: Extract<ModelStep, { adapter: "kubernetes" }>,
): Promise<DeliveryModelStepResult> {
  const { key, step } = frozen;
  switch (step.kind) {
    case "apply-safety":
      await applySafety(current, recipe, key);
      return { waiting: false };
    case "sync":
      return await sync(current, recipe, key);
    case "worker-rollout":
      requireSettledBefore(steps, current.stages, key);
      await runWorkerRolloutStep(current, key);
      return { waiting: false };
    case "minecraft-upgrade":
      requireSettledBefore(steps, current.stages, key);
      return await runMinecraftUpgradeStep(current, key);
    case "players-offline":
      requireSettledBefore(steps, current.stages, key);
      return await runPlayersOfflineStep(current, key);
    case "stream-idle":
      requireSettledBefore(steps, current.stages, key);
      return await runStreamIdleStep(current, key, step.holdLimitMinutes);
    case "static-site":
      requireSyncedBefore(steps, key, step.kind);
      requireSettledBefore(steps, current.stages, key);
      await runStaticSiteStep(current, step.policy, key);
      return { waiting: false };
    case "archive":
      return missingAdapter("archive");
    case "forum-bundle":
      requireSyncedBefore(steps, key, step.kind);
      requireSettledBefore(steps, current.stages, key);
      await runForumBundleStep(current, recipe, key);
      return { waiting: false };
  }
}

/**
 * Runs one frozen step by key; a settled step is a no-op so a resumed run
 * never repeats it. `waiting` asks the Workflow to run it again later;
 * `executorReplaced` asks a self-hosted deployment Workflow to renew the lease
 * and run the interrupted sync step again on the replacement worker. The lease
 * is renewed for as long as the step runs.
 */
export async function runDeliveryModelStep(
  id: string,
  key: string,
): Promise<DeliveryModelStepResult> {
  const current = await requireOwned(id);
  const settled = current.stages.some(
    (stage) => stage.key === key && stage.status === "succeeded",
  );
  return settled
    ? { waiting: false }
    : await withLeaseRenewal(
        stepLease(current),
        async () => await runOwnedStep(current, key),
      );
}

async function runOwnedStep(
  current: Awaited<ReturnType<typeof requireOwned>>,
  key: string,
): Promise<DeliveryModelStepResult> {
  const recipe = requireModelRecipe(current);
  const steps = deploymentSteps(current);
  const step = requireStep(steps, key);
  // A compound recipe's step runs against its own sub-recipe.
  const owner = stepRecipe(recipe, key);
  switch (step.adapter) {
    case "kubernetes":
      return await runKubernetesStep(current, kubernetes(owner), steps, step);
    case "static-site":
      // A compound recipe's site sub-recipe never runs ahead of its earlier
      // members, as an Application's site step does not (T3).
      requireSettledBefore(steps, current.stages, key);
      await runStaticSiteStep(current, step.policy, key);
      return { waiting: false };
    case "test":
      await runTestStep(current, kubernetes(owner), step);
      return { waiting: false };
    case "operator-run":
      // Attestations name the deployment's own operator-run recipe.
      if (owner !== recipe) return missingAdapter("compound operator-run");
      if (owner.kind !== "operator-run")
        throw new Error(`A ${owner.kind} recipe has no attestation step`);
      return await awaitAttestations(current, owner, key);
    case "tofu":
      throw new Error(
        `Tofu step ${key} runs on the platform queue, never the Delivery queue`,
      );
    case "channel":
      if (owner.kind !== "channel")
        throw new Error(`A ${owner.kind} recipe has no channel step`);
      await runChannelStep(current, owner, step);
      return { waiting: false };
  }
}

/** The oracle after every step settled (4.14). */
export async function acceptDeliveryModel(
  id: string,
): Promise<EvidenceInput[]> {
  return await withActivityHeartbeat(
    Context.current(),
    async () => {
      const current = await requireOwned(id);
      const recipe = requireModelRecipe(current);
      return await oracleEvidence(
        current,
        deploymentSteps(current).map((step) => step.key),
        oracleProbes(recipe),
      );
    },
    { stage: "accept-delivery-model" },
  );
}

/**
 * The Application recipes self-heal turns on after acceptance: the recipe's
 * own, or each kubernetes-application sub-recipe of a compound recipe,
 * rendered exactly as its sync step rendered it (T4).
 */
function selfHealingRecipes(
  recipe: RecipeDefinition,
): KubernetesApplicationRecipe[] {
  switch (recipe.kind) {
    case "kubernetes-application":
      return [recipe];
    case "compound":
      return recipe.subRecipes.flatMap((sub) =>
        sub.definition.kind === "kubernetes-application"
          ? [sub.definition]
          : [],
      );
    case "static-site":
    case "tofu":
    case "channel":
    case "operator-run":
      return [];
  }
}

/**
 * After acceptance: self-heal on the accepted exact source (T4). It returns
 * null: histories recorded while the retired cold-start snapshot existed
 * returned a snapshot to write here, and the Workflow keeps that branch
 * only for their replay.
 */
export async function settleDeliveryModel(id: string): Promise<null> {
  const current = await deploymentDetail(id);
  if (
    current.deployment.status !== "succeeded" ||
    current.environment.acceptedDeploymentId !== id
  )
    return null;
  for (const application of selfHealingRecipes(requireModelRecipe(current)))
    await enableSelfHeal(current, application);
  return null;
}
