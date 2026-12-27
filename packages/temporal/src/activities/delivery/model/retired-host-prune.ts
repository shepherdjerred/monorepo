import { Context } from "@temporalio/activity";
import type {
  DeploymentDetail,
  EvidenceInput,
} from "@shepherdjerred/delivery/contract";
import { ManagedResourcesSchema } from "homelab/scripts/argocd/argocd-apply-safety.ts";
import {
  SELECTED_PRUNE_FLAG,
  SELECTED_PRUNE_LIMIT,
  type SelectedPrune,
} from "homelab/scripts/argocd/argocd-selected-prunes.ts";
import { getArgoApplication } from "#lib/delivery/argo-client.ts";
import { effectSignal } from "#lib/delivery/model/effect-signal.ts";
import {
  applicationProgress,
  requireRenderedSource,
} from "#lib/delivery/model/application-proof.ts";
import type { RenderedApplication } from "#lib/delivery/model/application.ts";
import {
  provenRetiredHostPrunes,
  type RetiredHostPrune,
} from "#lib/delivery/workers/worker-prune.ts";
import {
  argoRequest,
  runGuardedArgoCommand,
} from "#activities/delivery/argocd.ts";
import { deliveryPrunePendingObjects } from "#observability/delivery/metrics-delivery.ts";
import { requireOwned } from "./stages.ts";

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function decide(
  current: DeploymentDetail,
  rendered: RenderedApplication,
): Promise<RetiredHostPrune | null> {
  try {
    return await provenRetiredHostPrunes(current, rendered, argoRequest);
  } catch (error) {
    // An unfinished proof deletes nothing; the accepted sync stands.
    if (effectSignal().aborted) throw error;
    Context.current().log.warn("Retired worker host pruning declined", {
      application: rendered.name,
      reason: "proof-failed",
      message: message(error),
    });
    return null;
  }
}

/**
 * Whether the last operation is still the settled full sync `operationId`, so
 * a guarded prune command that failed never reached Argo.
 */
async function neverRequested(
  rendered: RenderedApplication,
  requestId: string,
  operationId: string,
): Promise<boolean> {
  const raw = await getArgoApplication(rendered.name, {
    signal: effectSignal(),
  });
  if (raw === null || requireRenderedSource(raw, rendered).operation != null)
    return false;
  const progress = applicationProgress(raw, rendered, requestId);
  return progress.settled && progress.operationId === operationId;
}

/**
 * After a worker Application's owned full sync settled, prunes the objects of
 * hosts proven retired and leaves every other obsolete object pending. It is a
 * second operation because Argo runs no hook and records no history for one
 * that names its resources. It carries the deployment's own request and
 * revision, so readback and worker recovery still find this deployment's
 * operation last. Resolves its evidence, or null when nothing was pruned.
 *
 * A refusal before Argo accepted the operation leaves the release as it was. A
 * failure after that fails the step, as a failed `--prune` sync does.
 */
export async function pruneRetiredHosts(input: {
  current: DeploymentDetail;
  rendered: RenderedApplication;
  requestId: string;
  /** The settled full sync this prune follows. */
  operationId: string;
  timeoutSeconds: number;
}): Promise<EvidenceInput | null> {
  const { current, rendered, requestId, operationId, timeoutSeconds } = input;
  const { log } = Context.current();
  const decision = await decide(current, rendered);
  if (decision === null) return null;
  const { selected, pending, refused } = decision;
  const report = (pruned: number) => {
    const application = rendered.name;
    deliveryPrunePendingObjects.set(
      { application, owner: "retained-host" },
      pending.retainedHost - pruned,
    );
    deliveryPrunePendingObjects.set(
      { application, owner: "other" },
      pending.other,
    );
  };
  if (refused.length > 0)
    log.info("Obsolete worker objects stay prune-pending", {
      application: rendered.name,
      pending,
      selected: selected.length,
      refused,
    });
  report(0);
  if (selected.length === 0) return null;
  await requireOwned(current.deployment.id);
  try {
    await runGuardedArgoCommand(
      [
        "sync-managed",
        rendered.name,
        "--revision",
        rendered.revision,
        "--request-id",
        requestId,
        SELECTED_PRUNE_FLAG,
        JSON.stringify(selected),
        "--timeout",
        timeoutSeconds.toString(),
      ],
      { operationId: requestId, application: rendered.name },
    );
  } catch (error) {
    if (
      effectSignal().aborted ||
      !(await neverRequested(rendered, requestId, operationId))
    )
      throw error;
    log.warn("Retired worker host pruning declined", {
      application: rendered.name,
      reason: "refused-before-any-operation",
      message: message(error),
    });
    return null;
  }
  report(selected.length);
  const kinds = Map.groupBy(selected, ({ kind }) => kind);
  return {
    kind: "reconciliation",
    operationId: requestId,
    summary: `Pruned ${selected.length.toString()} objects of proven retired worker hosts from ${rendered.name} at ${rendered.revision} after full sync ${operationId}: ${[...kinds].map(([kind, objects]) => `${objects.length.toString()} ${kind}`).join(", ")}`,
  };
}

function resourceIdentity(resource: {
  group?: string | undefined;
  kind: string;
  namespace?: string | undefined;
  name: string;
}): string {
  return `${resource.group ?? ""}/${resource.kind} ${resource.namespace ?? ""}/${resource.name}`;
}

async function remainingReviewedTargets(
  rendered: Pick<RenderedApplication, "name" | "revision">,
  selected: readonly SelectedPrune[],
  resumed: boolean,
): Promise<SelectedPrune[]> {
  if (!resumed) return [...selected];
  const raw: unknown = await argoRequest(
    `/api/v1/applications/${encodeURIComponent(rendered.name)}/managed-resources`,
  );
  const present = new Set(
    ManagedResourcesSchema.parse(raw).items.map((item) =>
      resourceIdentity(item),
    ),
  );
  return selected.filter((target) => present.has(resourceIdentity(target)));
}

function chunksOf<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size)
    chunks.push(items.slice(i, i + size));
  return chunks;
}

/**
 * After a deployment's owned full sync settled, prunes an operator-reviewed
 * list of obsolete objects in bounded `--prune-selected` operations.
 */
export async function pruneReviewedObjects(input: {
  current: {
    deployment: Pick<DeploymentDetail["deployment"], "id" | "pruneSelected">;
  };
  rendered: Pick<RenderedApplication, "name" | "revision">;
  requestId: string;
  operationId: string;
  resumed: boolean;
  timeoutSeconds: number;
}): Promise<EvidenceInput | null> {
  const { current, rendered, requestId, operationId, resumed, timeoutSeconds } =
    input;
  const selected = current.deployment.pruneSelected;
  if (selected === null || selected.length === 0) return null;
  const toPrune = await remainingReviewedTargets(rendered, selected, resumed);
  if (toPrune.length === 0)
    return {
      kind: "reconciliation",
      operationId: requestId,
      summary: `Reviewed prune list (${selected.length.toString()} objects) already absent from ${rendered.name} at ${rendered.revision} after full sync ${operationId}`,
    };
  const chunks = chunksOf(toPrune, SELECTED_PRUNE_LIMIT);
  for (const chunk of chunks) {
    await requireOwned(current.deployment.id);
    await runGuardedArgoCommand(
      [
        "sync-managed",
        rendered.name,
        "--revision",
        rendered.revision,
        "--request-id",
        requestId,
        SELECTED_PRUNE_FLAG,
        JSON.stringify(chunk),
        "--timeout",
        timeoutSeconds.toString(),
      ],
      { operationId: requestId, application: rendered.name },
    );
  }
  const kinds = Map.groupBy(toPrune, ({ kind }) => kind);
  return {
    kind: "reconciliation",
    operationId: requestId,
    summary: `Pruned ${toPrune.length.toString()} reviewed obsolete objects from ${rendered.name} at ${rendered.revision} in ${chunks.length.toString()} batch(es) after full sync ${operationId}: ${[...kinds].map(([kind, objects]) => `${objects.length.toString()} ${kind}`).join(", ")}`,
  };
}

/** Runs both retired-host and operator-reviewed selective prunes after a full sync. */
export async function pruneAfterSync(input: {
  current: DeploymentDetail;
  rendered: RenderedApplication;
  requestId: string;
  operationId: string;
  resumed: boolean;
  timeoutSeconds: number;
}): Promise<EvidenceInput[]> {
  const retired = await pruneRetiredHosts(input);
  const reviewed = await pruneReviewedObjects(input);
  return [
    ...(retired === null ? [] : [retired]),
    ...(reviewed === null ? [] : [reviewed]),
  ];
}
