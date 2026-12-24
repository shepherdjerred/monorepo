import { z } from "zod";
import type {
  CompletePlatformRecovery,
  PlatformRecoveryContext,
  PlatformRecoveryIntent,
} from "@shepherdjerred/delivery/contract";
import { canonicalJson } from "homelab/scripts/canonical-json.ts";
import { stepStageKey } from "@shepherdjerred/delivery/model-contract";
import {
  DeliveryJobArchiveSchema,
  type DeliveryJobReceipt,
  type DeliveryJobRequest,
} from "#shared/delivery-job.ts";
import { modelRecipe } from "#lib/delivery/model/recipe.ts";
import { modelTofuSource } from "#lib/delivery/model/tofu.ts";
import { frozenRunnerImage } from "#lib/delivery/model/oracle-inputs.ts";

export const RecoveryActionSchema = z.enum(["inspect", "plan", "apply"]);
export const RecoveryJobInputSchema = z.strictObject({
  intentId: z.string().min(1),
  action: RecoveryActionSchema,
  attempt: z.number().int().min(1).max(20),
  expectedEnvironmentGeneration: z.number().int().nonnegative(),
  snapshotFingerprint: z.string().regex(/^[a-f0-9]{64}$/u),
  target: z.enum(["control-plane", "tofu"]),
  stack: z.string().optional(),
  /** A model tofu recipe's frozen stack archive, which the Job stages and verifies by digest (X8). */
  archive: DeliveryJobArchiveSchema.optional(),
});
export type RecoveryAction = z.infer<typeof RecoveryActionSchema>;

export function matchesCompletedPlatformJob(
  {
    status,
    podsAbsent: _podsAbsent,
    ...receipt
  }: CompletePlatformRecovery["nativeJobs"][number],
  expected: DeliveryJobReceipt,
): boolean {
  return (
    status === "Complete" && canonicalJson(receipt) === canonicalJson(expected)
  );
}

function jobInput(
  input: {
    intent: PlatformRecoveryIntent;
    action: RecoveryAction;
    attempt: number;
  },
  target: Pick<
    z.input<typeof RecoveryJobInputSchema>,
    "target" | "stack" | "archive"
  >,
) {
  return RecoveryJobInputSchema.parse({
    intentId: input.intent.id,
    action: input.action,
    attempt: input.attempt,
    expectedEnvironmentGeneration: input.intent.expectedEnvironmentGeneration,
    snapshotFingerprint: input.intent.snapshotFingerprint,
    ...target,
  });
}

function pinnedExecutorRevision(
  context: PlatformRecoveryContext,
  model: ReturnType<typeof modelRecipe>,
  input: { intent: PlatformRecoveryIntent; action: RecoveryAction },
) {
  const executor = input.intent.executionSource;
  if (executor === undefined) return;
  if (
    input.action !== "plan" ||
    model?.kind !== "tofu" ||
    model.stack !== "discord" ||
    context.deployment.deployment.platformSnapshot !== null
  )
    throw new Error(
      "Pinned recovery executor only supports a read-only Discord plan",
    );
  return executor.sourceRevision;
}

/** No provider values, encrypted plans, caller-selected commands or mutable context enter a Pod spec. */
export function recoveryExecutionJob(
  context: PlatformRecoveryContext,
  input: {
    intent: PlatformRecoveryIntent;
    action: RecoveryAction;
    attempt: number;
  },
): DeliveryJobRequest {
  const detail = context.deployment;
  const job = {
    deploymentId: input.intent.id,
    stageKey: `platform-recovery-${input.action}-${String(input.attempt)}`,
    recipe: "platform-recovery" as const,
  };
  const model = modelRecipe(detail);
  const revision = pinnedExecutorRevision(context, model, input);
  // A model tofu recipe runs with the runner its admission froze, from the
  // stack archive its selection froze, as its own steps did.
  if (model?.kind === "tofu" && detail.deployment.platformSnapshot === null) {
    const source = modelTofuSource(detail, model);
    return {
      ...job,
      runnerImage: frozenRunnerImage(detail, model.runner),
      // The harness must know every Job contract it proves, so it runs from a
      // qualified executor; only the stack comes from the frozen archive.
      sourceRevision:
        revision ??
        input.intent.jobExecutor?.sourceRevision ??
        source.sourceRevision,
      input: jobInput(input, {
        target: "tofu",
        stack: model.stack,
        archive: source.archive,
      }),
    };
  }
  const pipeline = detail.pipeline.definition;
  const snapshot =
    detail.deployment.platformSnapshot ??
    detail.deployment.controlPlaneSnapshot;
  if (
    snapshot === null ||
    (pipeline.kind !== "tofu" && pipeline.kind !== "control-plane") ||
    !("runnerImage" in pipeline)
  )
    throw new Error("Recovery lacks an immutable supported platform source");
  return {
    ...job,
    runnerImage: pipeline.runnerImage,
    sourceRevision: snapshot.source.sourceRevision,
    input: jobInput(input, {
      target: pipeline.kind,
      ...(pipeline.kind === "tofu" ? { stack: pipeline.stack } : {}),
    }),
  };
}

/**
 * True when a model tofu deployment failed before saving a plan and before
 * any apply stage started, so no external OpenTofu mutation could have been
 * authorized or submitted.
 */
export function isUnappliedModelTofuDeployment(
  detail: PlatformRecoveryContext["deployment"],
): boolean {
  if (detail.deployment.platformSnapshot !== null) return false;
  const recipe = modelRecipe(detail);
  if (recipe?.kind !== "tofu") return false;
  const savedPlan =
    ("savedPlan" in detail && detail.savedPlan != null) ||
    detail.stages.some(
      (stage) =>
        stage.key === stepStageKey("step", "plan") &&
        stage.status === "succeeded",
    );
  return (
    !savedPlan && detail.stages.every((stage) => !stage.key.endsWith("apply"))
  );
}
