import { Context } from "@temporalio/activity";
import { ApplicationFailure } from "@temporalio/common";
import {
  effectSignal,
  interruptedByWorkerShutdown,
} from "#lib/delivery/model/effect-signal.ts";
import type { DeliveryModelStepResult } from "#shared/delivery-executor.ts";
import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type {
  DeploymentDetail,
  EvidenceInput,
} from "@shepherdjerred/delivery/contract";
import { canonicalJson } from "homelab/scripts/canonical-json.ts";
import { childSyncTimeoutSeconds } from "homelab/scripts/argocd/argocd-sync-policy.ts";
import { CHILD_SYNC_TIMEOUT_FLOORS } from "homelab/scripts/argocd/argocd.ts";
import { unchangedArgoHistoryId } from "#lib/delivery/argocd-proof.ts";
import { verifyOciChart } from "./oci-chart.ts";
import { isTransientArgoError, retryTransientArgo } from "./argo-retry.ts";
import {
  readCandidateApplication,
  writeApplicationBody,
} from "./application-write.ts";
import {
  getArgoApplication,
  setArgoSelfHeal,
} from "#lib/delivery/argo-client.ts";
import {
  renderApplication,
  type RenderedApplication,
} from "#lib/delivery/model/application.ts";
import { applicationProgress } from "#lib/delivery/model/application-proof.ts";
import { assertApplicationArtifactCompatibility } from "#lib/delivery/model/application-artifact-compatibility.ts";
import type { KubernetesApplicationRecipe } from "#lib/delivery/model/recipe.ts";
import { ApplicationArtifactCompatibilityError } from "#lib/delivery/model/tracked-worker-compatibility.ts";
import { deliveryOperationId } from "#lib/delivery/selection.ts";
import {
  argoRequest,
  GuardedArgoCommandError,
  runGuardedArgoCommand,
} from "#activities/delivery/argocd.ts";
import { recordStage, requireOwned, stageOf } from "./stages.ts";
import {
  workerRetirementFence,
  workerRolloutPreflight,
} from "./worker-rollout.ts";
import { forumBaselineFence } from "./forum-bundle.ts";
import { minecraftChartReadUri } from "./minecraft-upgrade.ts";
import { settledRouteRetirement } from "#lib/delivery/model/route-retirement-readback.ts";
import {
  EVIDENCE_SUMMARY_LIMIT,
  restoreWrittenBody,
  readbackTimeout,
  settleRefusedSyncGuard,
  syncPruneDecision,
  type ApplicationStep,
} from "./refused-sync.ts";
import { reconciliationEvidence } from "./reconciliation-evidence.ts";
import { pruneAfterSync } from "./retired-host-prune.ts";

const DEFAULT_READBACK_TIMEOUT_SECONDS = 600;
const READBACK_INTERVAL_MS = 5000;
const CHART_READ_RETRY_DELAYS_MS = [5000, 10_000, 20_000] as const;

/** A Charts restart can interrupt this GET, before Delivery writes to ArgoCD. */
async function fetchChartSource(uri: string, redirect: "error" | "follow") {
  const cancellation = effectSignal();
  for (let attempt = 0; ; attempt++) {
    cancellation.throwIfAborted();
    const response = await fetch(uri, {
      method: "GET",
      signal: AbortSignal.any([cancellation, AbortSignal.timeout(30_000)]),
      redirect,
    });
    if (response.ok) return response;
    const wait = CHART_READ_RETRY_DELAYS_MS[attempt];
    if (wait === undefined || ![502, 503, 504].includes(response.status))
      throw new Error(
        `Source inspection returned HTTP ${response.status.toString()}`,
      );
    await response.body?.cancel();
    await delay(wait, undefined, { signal: cancellation });
  }
}

/**
 * HTTPS chart bytes must match the artifact digest, and an OCI chart's tag
 * must still resolve to it; other stores serve the recorded version. The
 * digest binds the bytes, so ordinary reads follow a release host's redirect
 * to its download storage. A historical ChartMuseum URI maps to a direct
 * archive read from the exact Charts mirror the Minecraft recipe names.
 */
async function verifySourceBytes(
  rendered: RenderedApplication,
  operationId: string,
  readUri: string,
): Promise<{ evidence: EvidenceInput; archiveBytes: Uint8Array | null }> {
  const artifact = rendered.sourceArtifact;
  if (artifact.uri.startsWith("oci://"))
    return {
      evidence: await verifyOciChart(artifact, operationId, effectSignal()),
      archiveBytes: null,
    };
  if (!artifact.uri.startsWith("https://"))
    return {
      evidence: {
        kind: "preflight",
        operationId,
        summary: `Source ${artifact.id} ${artifact.version} is bound by its recorded digest ${artifact.digest}; its store serves it by version`,
      },
      archiveBytes: null,
    };
  const mapped = readUri !== artifact.uri;
  const response = await fetchChartSource(readUri, mapped ? "error" : "follow");
  const archiveBytes = new Uint8Array(await response.arrayBuffer());
  const digest = `sha256:${createHash("sha256").update(archiveBytes).digest("hex")}`;
  if (digest !== artifact.digest)
    throw new Error(
      "Published source bytes differ from the immutable artifact digest",
    );
  return {
    evidence: {
      kind: "preflight",
      operationId,
      summary: `Source ${artifact.id} bytes match ${artifact.digest}${mapped ? ` at ${readUri}` : ""}`,
    },
    archiveBytes,
  };
}

async function settleRefusedApplySafety(
  step: ApplicationStep,
  outcome: string,
  error: unknown,
): Promise<never> {
  const { current, rendered, key, operationId } = step;
  const reason =
    error instanceof GuardedArgoCommandError
      ? error.output
      : error instanceof Error
        ? error.message
        : "the apply-safety preflight failed";
  // ArgoCD not answering decides nothing about safety, so it is not a refusal.
  const unavailable = isTransientArgoError(error);
  const target = `${rendered.name} at ${rendered.revision}`;
  const summary = unavailable
    ? `ArgoCD did not complete apply-safety for ${target} after retries, before any sync; ${outcome}. ${reason}`
    : `Apply-safety refused ${target} before any sync; ${outcome}. ${reason}`;
  await recordStage(current, key, "failed", {
    operationId,
    message: `${key}: ${unavailable ? "ArgoCD unavailable" : "refused"} before sync; ${outcome}`,
    evidence: [
      {
        kind: "preflight",
        operationId,
        summary: summary.slice(0, EVIDENCE_SUMMARY_LIMIT),
      },
    ],
  });
  throw ApplicationFailure.nonRetryable(
    `${unavailable ? "ArgoCD was unavailable for" : "Apply safety refused"} ${rendered.name}; ${outcome}, and nothing was synced`,
    unavailable ? "DeliveryArgoUnavailable" : "DeliveryApplySafetyRefused",
  );
}

/** Read back after a failed body write to prove no candidate body or operation landed. */
async function proveUnwrittenBody(
  rendered: RenderedApplication,
  priorRead: { read: false } | { read: true; value: unknown },
): Promise<string | null> {
  if (!priorRead.read) return null;
  let raw: unknown;
  try {
    raw = await readCandidateApplication(rendered);
  } catch {
    return null;
  }
  if (raw === null)
    return priorRead.value === null
      ? "the Application was never created"
      : null;
  const historyId = unchangedArgoHistoryId(raw, priorRead.value, rendered.name);
  return historyId === null
    ? null
    : `Application body is unchanged and spec.source matches history ${historyId.toString()}`;
}

async function writeBodyOrRefuse(
  step: ApplicationStep,
): Promise<"created" | "updated"> {
  let priorRead: { read: false } | { read: true; value: unknown } = {
    read: false,
  };
  try {
    return await writeApplicationBody(step, (value) => {
      priorRead = { read: true, value };
    });
  } catch (error) {
    const unchanged = await proveUnwrittenBody(step.rendered, priorRead);
    if (unchanged === null) throw error;
    return await settleRefusedApplySafety(step, unchanged, error);
  }
}

/**
 * The apply-safety step: verify the source, write the full body with
 * automation off, then prove the managed resources at the exact revision
 * apply safely, all recorded as one stage before the sync step.
 */
export async function applySafety(
  current: DeploymentDetail,
  recipe: KubernetesApplicationRecipe,
  key: string,
) {
  const rendered = renderApplication(current, recipe);
  const operationId = deliveryOperationId(current.deployment.id);
  const { evidence: source, archiveBytes } = await verifySourceBytes(
    rendered,
    operationId,
    minecraftChartReadUri(current, recipe, rendered),
  );
  // A worker pool's images and routes are proved before its hosts change.
  await workerRolloutPreflight(current);
  // A forum's first upgrade re-observes its original baseline before the
  // candidate source replaces the one that baseline fingerprinted.
  if (stageOf(current, key) === undefined)
    await forumBaselineFence(current, recipe);
  await recordStage(current, key, "running", { operationId });
  const step = { current, rendered, key, operationId };
  try {
    await assertApplicationArtifactCompatibility(current, recipe, archiveBytes);
  } catch (error) {
    if (error instanceof ApplicationArtifactCompatibilityError)
      return await settleRefusedApplySafety(
        step,
        "nothing was written to ArgoCD",
        error,
      );
    throw error;
  }
  const written = await writeBodyOrRefuse(step);
  try {
    // Read-only, and it re-reads the Application on every attempt.
    const details = { operationId, application: rendered.name };
    await retryTransientArgo(details, async () => {
      await runGuardedArgoCommand(
        ["assert-apply-safe", rendered.name, "--revision", rendered.revision],
        details,
      );
    });
  } catch (error) {
    effectSignal().throwIfAborted();
    // Nothing was synced: undo the write and settle failed (AI-446, AI-439);
    // only if the undo itself fails does the stage stay running for recovery.
    const undone = await restoreWrittenBody(rendered, written).catch(() => {
      throw error;
    });
    await settleRefusedApplySafety(step, undone, error);
  }
  const bodySha = createHash("sha256")
    .update(canonicalJson(rendered.body))
    .digest("hex");
  await recordStage(current, key, "succeeded", {
    operationId,
    evidence: [
      source,
      {
        kind: "preflight",
        operationId,
        summary: `Application ${rendered.name} ${written} from the recipe's full body (sha256 ${bodySha}); managed resources at ${rendered.revision} are apply-safe`,
      },
    ],
  });
}

async function waitForReadback(
  rendered: RenderedApplication,
  requestId: string,
  deploymentId: string,
) {
  const timeoutSeconds = childSyncTimeoutSeconds(
    rendered.name,
    DEFAULT_READBACK_TIMEOUT_SECONDS,
    CHILD_SYNC_TIMEOUT_FLOORS,
  );
  const maxAttempts = Math.ceil((timeoutSeconds * 1000) / READBACK_INTERVAL_MS);
  let incarnation: string | undefined;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    await requireOwned(deploymentId);
    const raw = await getArgoApplication(rendered.name, {
      signal: effectSignal(),
    });
    if (raw === null)
      throw new Error(`Application ${rendered.name} disappeared while syncing`);
    const progress = applicationProgress(raw, rendered, requestId);
    if (incarnation !== undefined && incarnation !== progress.uid)
      throw new Error("Application incarnation changed while waiting");
    incarnation = progress.uid;
    if (progress.settled) {
      const clean = await settledRouteRetirement({
        rendered,
        requestId,
        previous: progress,
        read: argoRequest,
      });
      if (clean !== null) return clean;
    }
    Context.current().heartbeat({ requestId, attempt });
    await Bun.sleep(READBACK_INTERVAL_MS);
  }
  throw readbackTimeout(rendered.name);
}

/**
 * Guarded, request-identified sync of the rendered source and its readback proof.
 * Self-hosted executor shutdown returns `{ waiting: false, executorReplaced: true }` (D8).
 */
export async function sync(
  current: DeploymentDetail,
  recipe: KubernetesApplicationRecipe,
  key: string,
): Promise<DeliveryModelStepResult> {
  try {
    await syncOwned(current, recipe, key);
    return { waiting: false };
  } catch (error) {
    if (!current.selfHosted || !interruptedByWorkerShutdown()) throw error;
    const requestId = deliveryOperationId(current.deployment.id);
    Context.current().log.info(
      `The ${key} step was interrupted by its own executor's replacement; it resumes by reading back request ${requestId}`,
      error instanceof Error ? { cause: error.message } : {},
    );
    return { waiting: false, executorReplaced: true };
  }
}

async function syncOwned(
  current: DeploymentDetail,
  recipe: KubernetesApplicationRecipe,
  key: string,
) {
  const rendered = renderApplication(current, recipe);
  const requestId = deliveryOperationId(current.deployment.id);
  const syncTimeoutSeconds = childSyncTimeoutSeconds(
    rendered.name,
    1200,
    CHILD_SYNC_TIMEOUT_FLOORS,
  );
  const raw = await getArgoApplication(rendered.name, {
    signal: effectSignal(),
  });
  if (raw === null)
    throw new Error(
      `Application ${rendered.name} is missing; the apply-safety step writes it first`,
    );
  const before = applicationProgress(raw, rendered, requestId);
  // A retirement re-proves its host drained and unrouted immediately before
  // the sync scales it to zero, as v1 does; a requested sync only reads back.
  if (!before.requested) await workerRetirementFence(current);
  // Every attempt, resumed ones included, records the same intent before any
  // Argo effect: the server accepts it only from the executor that owns the
  // deployment under a live lease (D7), which a read cannot prove.
  await recordStage(current, key, "running", { operationId: requestId });
  if (!before.requested) {
    let prune: boolean;
    try {
      prune = await syncPruneDecision(current, recipe, rendered, {
        application: raw,
      });
    } catch (error) {
      return await settleRefusedSyncGuard(
        { current, rendered, key, operationId: requestId },
        error,
      );
    }
    await runGuardedArgoCommand(
      [
        "sync-managed",
        rendered.name,
        "--revision",
        rendered.revision,
        "--request-id",
        requestId,
        ...(prune ? ["--prune"] : []),
        "--timeout",
        syncTimeoutSeconds.toString(),
      ],
      { operationId: requestId, application: rendered.name },
    );
  }
  const synced = await waitForReadback(
    rendered,
    requestId,
    current.deployment.id,
  );
  const pruned = await pruneAfterSync({
    current,
    rendered,
    requestId,
    operationId: synced.operationId,
    resumed: before.requested,
    timeoutSeconds: syncTimeoutSeconds,
  });
  const proof =
    pruned.length === 0
      ? synced
      : await waitForReadback(rendered, requestId, current.deployment.id);
  await recordStage(current, key, "succeeded", {
    operationId: requestId,
    evidence: [...reconciliationEvidence(proof, rendered), ...pruned],
  });
}

/**
 * After acceptance, ArgoCD self-heals the accepted exact source with pruning
 * off (T4), where the adapter decided it may: never for self-hosted or
 * data-layer targets.
 */
export async function enableSelfHeal(
  current: DeploymentDetail,
  recipe: KubernetesApplicationRecipe,
) {
  if (!current.selfHeals) return null;
  const rendered = renderApplication(current, recipe);
  return await setArgoSelfHeal(
    rendered.name,
    { environmentId: rendered.environmentId, expectedSource: rendered.source },
    { signal: effectSignal() },
  );
}
