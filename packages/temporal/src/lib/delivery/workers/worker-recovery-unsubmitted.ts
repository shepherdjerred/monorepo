import { z } from "zod";
import type { DeploymentDetail } from "@shepherdjerred/delivery/contract";
import { canonicalJson } from "homelab/scripts/canonical-json.ts";
import { deliveryOperationId } from "#lib/delivery/selection.ts";
import { workerSourceFingerprint } from "./worker-source.ts";
import {
  failedOperation,
  recoverySync,
} from "./worker-recovery-failed-sync.ts";
import {
  requireUnsyncedModelSource,
  type ModelWorkerRecovery,
} from "./worker-recovery-model.ts";

const Info = z.array(z.object({ name: z.string(), value: z.string() }));
const Source = z.record(z.string(), z.unknown());
const Instant = z.iso.datetime({ offset: true });

const UnsubmittedSyncSchema = z.object({
  metadata: z.object({
    annotations: z.record(z.string(), z.string()).default({}),
  }),
  operation: z.null().optional(),
  spec: z.object({
    source: Source,
    sources: z.tuple([]).optional(),
    syncPolicy: z
      .object({
        automated: z.object({ enabled: z.boolean().nullish() }).nullish(),
      })
      .nullish(),
  }),
  status: z.object({
    operationState: z.object({
      phase: z.literal("Succeeded"),
      startedAt: Instant,
      finishedAt: Instant,
      operation: z.object({
        info: Info.nullish(),
        initiatedBy: z
          .object({
            automated: z.boolean().optional(),
            username: z.string().optional(),
          })
          .nullish(),
      }),
      syncResult: z.object({ source: Source }),
    }),
    history: z
      .array(
        z.object({
          id: z.number().int(),
          deployedAt: Instant.optional(),
          source: Source,
        }),
      )
      .min(1),
  }),
});

/** Whether the Application's last operation carries this deployment's request. */
export function carriesRequest(observed: unknown, requestId: string): boolean {
  const parsed = z
    .object({
      status: z.object({
        operationState: z
          .object({ operation: z.object({ info: Info.nullish() }) })
          .optional(),
      }),
    })
    .safeParse(observed);
  return (
    parsed.success &&
    (parsed.data.status.operationState?.operation.info ?? []).some(
      (entry) =>
        entry.name === "ci.sjer.red/request-id" && entry.value === requestId,
    )
  );
}

function uniqueInfo(info: z.infer<typeof Info>, name: string) {
  const values = info.filter((entry) => entry.name === name);
  if (values.length !== 1 || values[0] === undefined)
    throw new Error(`The last Argo operation has no unique ${name}`);
  return values[0].value;
}

function describePriorOperation(
  operation: z.infer<
    typeof UnsubmittedSyncSchema
  >["status"]["operationState"]["operation"],
  previousDeploymentId: string,
  modelRequestId: string,
): string {
  const info = operation.info ?? [];
  if (info.length === 0) {
    if (
      operation.initiatedBy?.automated === true &&
      operation.initiatedBy.username === undefined
    )
      return "is an automated Argo self-heal sync";
    throw new Error(
      "The last Argo operation has no unique ci.sjer.red/request-id",
    );
  }
  const request = uniqueInfo(info, "ci.sjer.red/request-id");
  const receipt = z.uuid().parse(uniqueInfo(info, "ci.sjer.red/operation-id"));
  if (request === modelRequestId)
    throw new Error(
      "This deployment's sync request reached the worker Application",
    );
  if (request !== deliveryOperationId(previousDeploymentId))
    throw new Error(
      "The worker Application's last operation is not the previous accepted release's sync",
    );
  return `${receipt} is the previous accepted release's request ${request}`;
}

/**
 * The worker sub-recipe recorded its sync, but sync-managed failed before it
 * submitted any Argo operation (AI-1480): its own pre-sync guard re-read the
 * Application and refused, here on a transient connection reset. The state is
 * a written, never-synced body, proven only when Argo has applied nothing
 * since the previous accepted release:
 *
 * - nothing is in flight, the Application belongs to this environment, and
 *   its automation is explicitly off;
 * - the last operation is either the previous accepted deployment's request or
 *   an automated Argo self-heal sync with no request metadata, never this
 *   deployment's, and it started and finished before this deployment started;
 * - that operation synced the latest history source, and replacing
 *   `spec.source` with it reproduces the prior-source fingerprint this
 *   deployment recorded before writing, so apply-safety changed nothing else;
 * - `spec.source` is exactly this deployment's rendered body
 *   (`requireUnsyncedModelSource`).
 *
 * Anything else throws, and the reader keeps the deployment's lock.
 */
export function requireUnsubmittedSync(
  observed: unknown,
  detail: DeploymentDetail,
  model: ModelWorkerRecovery,
): string {
  if (!model.failedSync || !model.wroteBody)
    throw new Error(
      "An unsubmitted worker sync requires a succeeded apply-safety and an open sync step with nothing after it",
    );
  const { deployment, environment } = detail;
  const previous = deployment.previousAcceptedDeploymentId;
  if (previous === null || deployment.startedAt === null)
    throw new Error(
      "An unsubmitted worker sync requires a started deployment with a previous accepted release",
    );
  const parsed = UnsubmittedSyncSchema.safeParse(observed);
  if (!parsed.success)
    throw new Error(
      "The worker Application is not a quiescent single-source Application with a succeeded prior sync",
    );
  const application = parsed.data;
  if (
    application.metadata.annotations[
      "delivery.shepherdjerred.com/environment"
    ] !== environment.id
  )
    throw new Error("The worker Application is not owned by this environment");
  const automated = application.spec.syncPolicy?.automated;
  if (
    automated !== undefined &&
    automated !== null &&
    automated.enabled !== false
  )
    throw new Error("The worker Application's automated sync is enabled");
  const operation = application.status.operationState;
  const priorOperation = describePriorOperation(
    operation.operation,
    previous,
    model.requestId,
  );
  const started = Date.parse(deployment.startedAt);
  if (
    !(Date.parse(operation.startedAt) < started) ||
    !(Date.parse(operation.finishedAt) < started)
  )
    throw new Error(
      "The worker Application's last operation ran after this deployment started",
    );
  const latest = application.status.history.reduce((left, right) =>
    left.id > right.id ? left : right,
  );
  if (
    latest.deployedAt !== undefined &&
    !(Date.parse(latest.deployedAt) < started)
  )
    throw new Error(
      "The worker Application's latest history entry ran after this deployment started",
    );
  if (
    canonicalJson(operation.syncResult.source) !== canonicalJson(latest.source)
  )
    throw new Error(
      "The worker Application's last sync result is not its latest history source",
    );
  const prior = detail.stages.find(
    (stage) =>
      stage.key === "worker-prior-source" && stage.status === "succeeded",
  );
  const raw = Source.parse(observed);
  const rebuilt = workerSourceFingerprint({
    ...raw,
    spec: { ...Source.parse(raw["spec"]), source: latest.source },
  });
  if (prior === undefined || prior.operationId !== rebuilt)
    throw new Error(
      "The worker Application before this deployment's write is not its recorded prior source",
    );
  if (
    requireUnsyncedModelSource(observed, detail, {
      ...model,
      written: true,
    }) !== "written"
  )
    throw new Error(
      "The worker Application does not hold this deployment's written body",
    );
  return `; sync request ${model.requestId} never reached Argo: the last operation ${priorOperation}, finished ${operation.finishedAt} before this deployment started ${deployment.startedAt}, and synced history ${String(latest.id)}, which reproduces the recorded prior source`;
}

/**
 * The worker sub-recipe stopped at its sync step, and the Application's last
 * operation is neither this deployment's request nor a terminal failure: the
 * only reading left is a sync that never reached Argo, proven strictly.
 */
export function stoppedBeforeSubmission(
  observed: unknown,
  model: ModelWorkerRecovery,
): boolean {
  return (
    model.failedSync &&
    !carriesRequest(observed, model.requestId) &&
    !failedOperation(observed)
  );
}

/** The `written` settlement of an unsubmitted sync, re-proven on every read. */
export function classifyUnsubmittedSync(
  before: unknown,
  detail: DeploymentDetail,
  model: ModelWorkerRecovery,
) {
  const note = requireUnsubmittedSync(before, detail, model);
  return {
    unappliedBootstrap: false,
    operated: false,
    owned: undefined,
    source: "written" as const,
    receipt: undefined,
    note,
    sync: (raw: unknown) => {
      if (requireUnsubmittedSync(raw, detail, model) !== note)
        throw new Error("Unsubmitted worker sync changed during proof");
      return recoverySync(raw, false);
    },
  };
}
