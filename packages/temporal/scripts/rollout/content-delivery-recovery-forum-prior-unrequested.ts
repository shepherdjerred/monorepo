import type { DeploymentDetail } from "@shepherdjerred/delivery/contract";
import { canonicalJson } from "homelab/scripts/canonical-json.ts";
import { z } from "zod";
import type { renderApplication } from "#lib/delivery/model/application.ts";
import { deliveryOperationId } from "#lib/delivery/selection.ts";

type ForumArgoTarget = {
  job: string;
  application: ReturnType<typeof renderApplication>;
};

const REQUEST_ID = "ci.sjer.red/request-id";

const LastOperation = z.object({
  phase: z.string(),
  operation: z.object({
    info: z
      .array(z.object({ name: z.string(), value: z.string() }))
      .default([]),
  }),
});

const Observed = z.object({
  status: z.object({ operationState: LastOperation }),
});

/** An Application whose last operation settled the prior release. */
const PriorSettled = z.object({
  metadata: z.object({ uid: z.string().min(1) }),
  operation: z.null().optional(),
  spec: z.object({
    syncPolicy: z
      .object({
        automated: z.object({ enabled: z.boolean().nullish() }).nullish(),
      })
      .nullish(),
  }),
  status: z.object({
    history: z
      .array(z.object({ id: z.int(), revision: z.string(), source: z.json() }))
      .min(1),
    operationState: LastOperation.extend({
      phase: z.literal("Succeeded"),
      finishedAt: z.iso.datetime({ offset: true }),
      operation: LastOperation.shape.operation.extend({
        initiatedBy: z
          .object({
            automated: z.boolean().optional(),
            username: z.string().optional(),
          })
          .nullish(),
      }),
      syncResult: z.object({
        revision: z.string(),
        source: z.json(),
        resources: z
          .array(z.object({ kind: z.string(), name: z.string() }))
          .default([]),
      }),
    }),
  }),
});

/** The last operation is the prior release's own request, or its self-heal. */
function belongsToPrior(
  operation: z.infer<
    typeof PriorSettled
  >["status"]["operationState"]["operation"],
  priorDeploymentId: string,
): boolean {
  const requests = operation.info.filter(({ name }) => name === REQUEST_ID);
  return requests.length === 0
    ? operation.initiatedBy?.automated === true &&
        operation.initiatedBy.username === undefined
    : requests.length === 1 &&
        requests[0]?.value === deliveryOperationId(priorDeploymentId);
}

/** The body was written, by a finished apply-safety, after that operation. */
function finishedBeforeApplySafety(
  finishedAt: string,
  failed: DeploymentDetail,
): boolean {
  const safety = failed.stages.find(({ key }) => key === "step-apply-safety");
  return (
    safety?.status === "succeeded" &&
    safety.startedAt !== null &&
    Date.parse(finishedAt) < Date.parse(safety.startedAt)
  );
}

/** Both the last operation and the latest history are exactly the prior. */
function syncedExactlyPrior(
  status: z.infer<typeof PriorSettled>["status"],
  prior: ForumArgoTarget,
): boolean {
  const { revision } = prior.application;
  const source = canonicalJson(prior.application.source);
  return [status.operationState.syncResult, status.history.at(-1)].every(
    (entry) =>
      entry?.revision === revision && canonicalJson(entry.source) === source,
  );
}

/**
 * Proves the guarded sync was refused before Argo received any request
 * (INC-218): apply-safety wrote this deployment's body, whose automation is
 * off, but the last operation still belongs to the prior release, synced
 * exactly its source, and finished before apply-safety started. Returns null
 * when the last operation is this deployment's own or did not succeed, which
 * the owned-operation proof decides; any other mismatch fails closed.
 *
 * The caller has already matched `spec.source` to this deployment's rendered
 * source, and separately proves the candidate Job and writers are absent.
 */
export function proveForumSyncNeverRequested(
  raw: unknown,
  current: ForumArgoTarget,
  prior: ForumArgoTarget,
  selection: { failed: DeploymentDetail; prior: DeploymentDetail },
): { uid: string; priorHistoryId: number; operation: string } | null {
  const { failed } = selection;
  const last = Observed.parse(raw).status.operationState;
  if (
    last.phase !== "Succeeded" ||
    last.operation.info.some(
      ({ name, value }) =>
        name === REQUEST_ID &&
        value === deliveryOperationId(failed.deployment.id),
    )
  )
    return null;
  const observed = PriorSettled.parse(raw);
  const state = observed.status.operationState;
  const history = observed.status.history.at(-1);
  const automated = observed.spec.syncPolicy?.automated;
  if (
    history === undefined ||
    !finishedBeforeApplySafety(state.finishedAt, failed) ||
    (automated != null && automated.enabled !== false) ||
    !belongsToPrior(state.operation, selection.prior.deployment.id) ||
    !syncedExactlyPrior(observed.status, prior) ||
    state.syncResult.resources.some(
      ({ kind, name }) => kind === "Job" && name === current.job,
    )
  )
    throw new Error(
      "Forum Argo history does not prove the sync was refused before any request reached Argo",
    );
  return {
    uid: observed.metadata.uid,
    priorHistoryId: history.id,
    operation: `prior/${state.finishedAt}`,
  };
}
