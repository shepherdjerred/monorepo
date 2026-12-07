import { z } from "zod";
import {
  IdentifierSchema,
  RecoverDeploymentSchema,
} from "@shepherdjerred/delivery/contract";
import {
  AttestationRequestSchema,
  PLAN_APPROVAL_STAGE_KEY,
  RecoveryIntentRequestSchema,
  catalogRevision,
} from "@shepherdjerred/delivery/model-contract";
import {
  DeliveryClientError,
  type DeliveryClient,
} from "@shepherdjerred/delivery/client";
import {
  generation,
  identifier,
  required,
  seconds,
  type DeployOptions,
} from "./common.ts";
import {
  readJson,
  reconcileDocument,
  requestId,
  requireMachine,
  type ModelOptions,
  type ModelResult,
} from "./model-io.ts";

/** Verbs of the Delivery model (`packages/delivery/docs/model.md`). */
export const MODEL_COMMANDS = [
  "start",
  "promote",
  "rollback",
  "candidates",
  "rebind",
  "monitor",
  "retire",
  "catalog",
  "attest",
  "approve-plan",
  "reject-plan",
  "recover",
  "recovery",
] as const;

/** The inspected Argo operation that settles an `argo` intent (4.15), when named. */
function settlement(options: DeployOptions) {
  return options["operation-id"] === undefined
    ? null
    : RecoverDeploymentSchema.parse({
        operationId: options["operation-id"],
        reason: options.reason,
      });
}

function recoveryRequest(options: DeployOptions, id: string) {
  return RecoveryIntentRequestSchema.parse({
    requestId: id,
    reason: options.reason,
    expectedGeneration: generation(required(options["expected-generation"])),
    ...(options.step === undefined ? {} : { step: options.step }),
    // Settling here reads back an Argo operation, so a deployment whose
    // recovery has its own command opens nothing.
    ...(options["operation-id"] === undefined ? {} : { expectedKind: "argo" }),
  });
}

function validateAdmin(
  command: string,
  positionals: string[],
  options: DeployOptions,
) {
  switch (command) {
    case "retire": {
      requireMachine(options, "Service retirement");
      if (options.reason === undefined || options.reason.trim() === "")
        throw new Error("--reason is required");
      return;
    }
    case "catalog": {
      if (positionals[0] !== "reconcile")
        throw new Error("Use deploy catalog reconcile [--file <PATH>]");
      requireMachine(options, "Catalog reconcile");
      return;
    }
    case "recovery": {
      if (options.pending !== (positionals.length === 0))
        throw new Error(
          "Use deploy recovery <INTENT_ID> or deploy recovery --pending",
        );
      if (!options.abandon) return;
      requireMachine(options, "Abandoning a recovery intent");
      if (options.reason === undefined || options.reason.trim() === "")
        throw new Error("--reason is required");
      return;
    }
    case "recover": {
      requireMachine(options, "A recovery intent");
      if (options["expected-generation"] === undefined)
        throw new Error("--expected-generation is required");
      recoveryRequest(options, options["request-id"] ?? "validation");
      settlement(options);
      return;
    }
  }
}

/** Flags that belong to one verb are refused on every other. */
function validateVerbFlags(command: string, options: DeployOptions) {
  if (options.override && !["start", "approve", "reject"].includes(command)) {
    throw new Error("--override applies to deploy start, approve and reject");
  }
  if (command !== "retire" && options["force-while-on-main"]) {
    throw new Error("--force-while-on-main applies to deploy retire");
  }
  if (command !== "recovery" && (options.abandon || options.pending)) {
    throw new Error("--abandon and --pending apply to deploy recovery");
  }
  if (options.pending && options.abandon) {
    throw new Error("--pending lists intents; --abandon closes one");
  }
}

/**
 * Checks that need no credential and no network, run before either is
 * resolved. Commands outside the model have nothing to check here.
 */
export function validateModelCommand(
  command: string,
  positionals: string[],
  options: ModelOptions,
) {
  validateVerbFlags(command, options);
  validateAdmin(command, positionals, options);
  switch (command) {
    case "rollback": {
      IdentifierSchema.parse(positionals[1]);
      return;
    }
    case "rebind": {
      if (options.recipe === undefined && options.configuration === undefined)
        throw new Error("Rebind names --recipe, --configuration, or both");
      return;
    }
    case "attest": {
      requireMachine(options, "Attestation");
      if (options.stage === undefined) throw new Error("--stage is required");
      if (options.evidence === undefined)
        throw new Error("--evidence is required");
      identifier(options.stage);
      return;
    }
    case "approve-plan":
    case "reject-plan": {
      if (options.machine)
        throw new Error(
          "A plan decision requires trusted human identity; omit --machine",
        );
      if (options.reason === undefined || options.reason.trim() === "")
        throw new Error("--reason is required");
      return;
    }
  }
}

/** The binding generation a mutation expects: the one just read, unless pinned. */
function expectedGeneration(
  options: ModelOptions,
  view: { bindingGeneration: number },
) {
  return options["expected-generation"] === undefined
    ? view.bindingGeneration
    : generation(options["expected-generation"]);
}

/**
 * Realise a set revision the way the recipe the release freezes asks:
 * `deploy`, or `channel-publish` and `operator-run` for those recipe kinds.
 * `--override` asks for the approval a non-eligible deploy needs (H4).
 */
async function start(
  client: DeliveryClient,
  environmentId: string,
  versionSetRevisionId: string,
  options: ModelOptions,
): ModelResult {
  // The server reports the kind of the declared recipe a release freezes,
  // read from the stored kind as admission reads it; the view's declared
  // kind is normalised and may differ for a v1 manual recipe (4.12).
  const [view, { releaseKind: kind }] = await Promise.all([
    client.selection(environmentId),
    client.environmentDetail(environmentId),
  ]);
  if (kind !== "deploy" && options.override)
    throw new Error(
      `Only a deploy takes an override; ${environmentId} runs ${kind}`,
    );
  const result = await client.createDeployment({
    requestId: requestId(options),
    environmentId,
    expectedGeneration: expectedGeneration(options, view),
    kind,
    versionSetRevisionId,
    ...(options.override ? { override: true } : {}),
  });
  return { result, exitCode: 0 };
}

/** `promote` takes the source's accepted selection; it names no set revision (M2). */
async function promote(
  client: DeliveryClient,
  sourceEnvironmentId: string,
  environmentId: string,
  options: ModelOptions,
): ModelResult {
  const [source, view] = await Promise.all([
    client.selection(sourceEnvironmentId),
    client.selection(environmentId),
  ]);
  if (source.accepted === null)
    throw new Error(`No accepted selection in ${sourceEnvironmentId}`);
  const result = await client.createDeployment({
    requestId: requestId(options),
    environmentId,
    expectedGeneration: expectedGeneration(options, view),
    kind: "promote",
    sourceEnvironmentId,
  });
  return { result, exitCode: 0 };
}

async function rollback(
  client: DeliveryClient,
  environmentId: string,
  deploymentId: string,
  options: ModelOptions,
): ModelResult {
  const [{ candidates }, view] = await Promise.all([
    client.rollbackCandidates(environmentId),
    client.selection(environmentId),
  ]);
  const candidate = candidates.find(
    (entry) => entry.deploymentId === deploymentId,
  );
  if (candidate === undefined)
    throw new Error(
      `${deploymentId} is not a previously accepted selection of ${environmentId}; run deploy candidates ${environmentId}`,
    );
  if (!candidate.eligible)
    throw new Error(
      `${deploymentId} is not eligible for rollback: ${candidate.reason ?? "no reason recorded"}`,
    );
  const result = await client.createDeployment({
    requestId: requestId(options),
    environmentId,
    expectedGeneration: expectedGeneration(options, view),
    kind: "rollback",
    selectionDeploymentId: deploymentId,
  });
  return { result, exitCode: 0 };
}

async function rebind(
  client: DeliveryClient,
  environmentId: string,
  options: ModelOptions,
): ModelResult {
  const view = await client.selection(environmentId);
  const result = await client.createDeployment({
    requestId: requestId(options),
    environmentId,
    expectedGeneration: expectedGeneration(options, view),
    kind: "rebind",
    ...(options.recipe === undefined
      ? {}
      : { recipeRevisionId: options.recipe }),
    ...(options.configuration === undefined
      ? {}
      : { configurationRevisionId: options.configuration }),
  });
  return { result, exitCode: 0 };
}

export async function attestWhenOwned(
  client: DeliveryClient,
  deploymentId: string,
  input: z.infer<typeof AttestationRequestSchema>,
  options: {
    timeoutMs: number;
    intervalMs: number;
    now?: () => number;
    sleep?: (duration: number) => Promise<void>;
  },
) {
  try {
    return await client.attest(deploymentId, input);
  } catch (error) {
    if (!(
      error instanceof DeliveryClientError &&
      error.status === 409 &&
      error.message.includes("Deployment must own the target")
    )) {
      throw error;
    }
  }
  const now = options.now ?? Date.now;
  const sleep =
    options.sleep ??
    ((duration: number) =>
      new Promise<void>((resolve) => {
        setTimeout(resolve, duration);
      }));
  const deadline = now() + options.timeoutMs;
  for (;;) {
    const detail = await client.deployment(deploymentId);
    const { status } = detail.deployment;
    if (status === "running") return client.attest(deploymentId, input);
    if (status !== "queued") {
      throw new Error(
        `Deployment ${deploymentId} cannot record stage attestations while status is "${status}" (expected "running")`,
      );
    }
    const remaining = deadline - now();
    if (remaining <= 0) {
      throw new Error(
        `Timed out waiting for deployment ${deploymentId} to claim its target (still status "queued"); check active barrier deployments with toolkit deploy status --json`,
      );
    }
    await sleep(Math.min(options.intervalMs, remaining));
  }
}

async function administer(
  client: DeliveryClient,
  command: string,
  target: string,
  options: ModelOptions,
): ModelResult {
  switch (command) {
    case "retire": {
      if (!options["force-while-on-main"]) {
        await options.assertServiceRetirableOnMain?.(target);
      }
      const result = await client.retireService(target, {
        requestId: requestId(options),
        reason: required(options.reason).trim(),
      });
      return { result, exitCode: 0 };
    }
    case "catalog": {
      const document = await reconcileDocument(options);
      options.catalogNotice?.(await catalogRevision(document));
      const result = await client.reconcileCatalog(document);
      return { result, exitCode: result.refused.length === 0 ? 0 : 1 };
    }
    case "recover": {
      const intent = await client.createRecoveryIntent(
        target,
        recoveryRequest(options, requestId(options)),
      );
      // Readback of the inspected operation settles an ordinary Argo intent.
      const settle = settlement(options);
      const result =
        settle === null
          ? intent
          : await client.settleRecoveryIntent(intent.id, settle);
      return { result, exitCode: 0 };
    }
    default: {
      const evidence = z
        .array(z.unknown())
        .parse(await readJson(required(options.evidence)));
      const input = AttestationRequestSchema.parse({
        stage: options.stage,
        evidence,
      });
      const result = await attestWhenOwned(client, target, input, {
        timeoutMs: seconds(options.timeout ?? "120") * 1000,
        intervalMs: seconds(options.interval ?? "2") * 1000,
      });
      return { result, exitCode: 0 };
    }
  }
}

/**
 * The plan a decision names: the deployment's own saved plan, or, once a
 * decision settled the approve step, the digest that decision bound. A
 * rejection deletes the saved plan, so a retry after a lost response reads
 * the settled digest and the server answers the identical repeat (4.13).
 */
function decidedPlanDigest(
  detail: Awaited<ReturnType<DeliveryClient["deployment"]>>,
  deploymentId: string,
) {
  if (detail.savedPlan !== null) return detail.savedPlan.planDigest;
  const settled = detail.stages.find(
    (stage) => stage.key === PLAN_APPROVAL_STAGE_KEY,
  );
  if (settled === undefined)
    throw new Error(`${deploymentId} has no saved plan to decide`);
  return settled.operationId;
}

/**
 * Decide the exact saved plan a model `tofu` recipe's approve step waits on
 * (section 5, 4.13): the digest comes from the deployment's own saved plan,
 * so a decision never names a plan the deployment did not produce. A
 * rejection discards the plan and ends the deployment failed (H3).
 */
async function decidePlan(
  client: DeliveryClient,
  deploymentId: string,
  options: ModelOptions,
  decision: "approved" | "rejected",
): ModelResult {
  const result = await client.approvePlan(deploymentId, {
    decision,
    planDigest: decidedPlanDigest(
      await client.deployment(deploymentId),
      deploymentId,
    ),
    reason: required(options.reason).trim(),
  });
  return { result, exitCode: 0 };
}

export async function runModelCommand(
  client: DeliveryClient,
  command: string,
  positionals: string[],
  options: ModelOptions,
): ModelResult {
  validateModelCommand(command, positionals, options);
  // Lists every pending intent; the one model read that names no target.
  if (command === "recovery" && options.pending)
    return { result: await client.pendingRecoveryIntents(), exitCode: 0 };
  const target = required(positionals[0]);
  switch (command) {
    case "start": {
      return start(client, target, required(positionals[1]), options);
    }
    case "promote": {
      return promote(client, target, required(positionals[1]), options);
    }
    case "rollback": {
      return rollback(client, target, required(positionals[1]), options);
    }
    case "rebind": {
      return rebind(client, target, options);
    }
    case "candidates": {
      return { result: await client.rollbackCandidates(target), exitCode: 0 };
    }
    case "monitor": {
      return { result: await client.monitor(target), exitCode: 0 };
    }
    case "recovery": {
      // Closes an intent whose deployment already ended without needing it.
      if (options.abandon)
        return {
          result: await client.abandonRecoveryIntent(target, {
            reason: required(options.reason).trim(),
          }),
          exitCode: 0,
        };
      return { result: await client.recoveryIntent(target), exitCode: 0 };
    }
    case "approve-plan": {
      return decidePlan(client, target, options, "approved");
    }
    case "reject-plan": {
      return decidePlan(client, target, options, "rejected");
    }
    default: {
      return administer(client, command, target, options);
    }
  }
}
