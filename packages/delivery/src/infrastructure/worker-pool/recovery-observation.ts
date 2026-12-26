import { DELIVERY_KUBERNETES_READERS } from "@shepherdjerred/ops-model/delivery-readers.ts";
import {
  WORKER_RECOVERY_OBSERVATION_BOUNDS,
  WorkerPoolSnapshotSchema,
  WorkerRecoveryObservationSchema,
  workerHostSpecification,
  type Principal,
  type WorkerRecoveryObservation,
} from "#shared/contract.ts";
import {
  stepApplicationOf,
  workerRolloutOf,
} from "#shared/model/recipe-view.ts";
import { DeliveryError } from "#domain/error.ts";
import { requireScope } from "#infrastructure/auth.ts";
import type { DeliveryContext } from "#infrastructure/delivery-context.ts";
import type { detail as deploymentDetail } from "#infrastructure/delivery-read.ts";
import { findIntent } from "#infrastructure/recovery-intents.ts";
import type { ApplicationReader } from "#infrastructure/kubernetes/application-reader.ts";
import {
  listKubernetes,
  projectedReader,
  type KubernetesRead,
} from "#infrastructure/kubernetes/projected-reader.ts";

export type WorkerRecoveryReaders = {
  /** `delivery-application-reader`. */
  readApplication: ApplicationReader;
  /** `delivery-worker-recovery-reader`. */
  readKubernetes: KubernetesRead;
};

/** The projected `delivery-worker-recovery-reader` identity. */
export function createWorkerRecoveryReader(
  read?: KubernetesRead,
): KubernetesRead {
  return projectedReader(DELIVERY_KUBERNETES_READERS.workerRecovery, read);
}

const namespaces: readonly string[] =
  DELIVERY_KUBERNETES_READERS.workerRecovery.namespaces;

/**
 * Worker recovery proves its target with the API's own readers, never the
 * executor's ArgoCD token (D5, I2): the frozen deployment's Application and
 * every Deployment and worker Pod in its pool's namespace, read fresh on each call
 * while the intent is pending. The executor relays these into its proof,
 * which the API settles under the same generation and fingerprint checks.
 * The target comes from what the deployment froze, its recipe and worker
 * pool, never the environment's current binding: a compound recipe need not
 * list its worker Application first, and a rebind moves the binding while
 * recovery still owns the frozen target.
 */
export async function observeWorkerRecovery(
  delivery: DeliveryContext & { readonly detail: typeof deploymentDetail },
  intentId: string,
  actor: Principal,
  readers: WorkerRecoveryReaders | undefined,
): Promise<WorkerRecoveryObservation> {
  requireScope(actor, "execute");
  const intent = await findIntent(delivery.database, intentId, "worker");
  if (intent.status !== "pending")
    throw new DeliveryError(
      "CONFLICT",
      "Only a pending worker recovery is observed",
    );
  if (readers === undefined)
    throw new DeliveryError(
      "PAUSED",
      "Independent worker recovery readers are not configured; keep target ownership",
    );
  const detail = await delivery.detail(intent.deploymentId);
  // The frozen pool names its fixed host; rollouts and retirements alike.
  const pool = WorkerPoolSnapshotSchema.parse(detail.deployment.workerSnapshot);
  const host = workerHostSpecification(pool.target);
  const definition = detail.pipeline.definition;
  const application = stepApplicationOf(definition, "worker-rollout")?.name;
  const allowedApplications =
    pool.target === "central"
      ? ["temporal", "temporal-workers"]
      : [host.application];
  if (
    application === undefined ||
    pool.environmentId !== detail.deployment.environmentId ||
    workerRolloutOf(definition)?.target !== pool.target ||
    !allowedApplications.includes(application)
  )
    throw new DeliveryError(
      "INVALID",
      "Worker recovery requires the frozen recipe to roll its pool's canonical host Application",
    );
  const namespace = host.kubernetesNamespace;
  if (!namespaces.includes(namespace))
    throw new DeliveryError(
      "INVALID",
      `Worker namespace ${namespace} has no declared recovery reader grant`,
    );
  const observed = await readers.readApplication(application);
  if (observed === null)
    throw new DeliveryError(
      "CONFLICT",
      `Application ${application} does not exist; keep target ownership`,
    );
  // A retired host keeps its Deployment at zero replicas, so the namespace
  // gains one with every rollout and the whole list outgrows any single
  // bounded response. Deployments carry no label to select on and every
  // proof needs each host's whole object, so both lists are read in pages.
  const [deployments, pods] = await Promise.all([
    listKubernetes(
      readers.readKubernetes,
      `/apis/apps/v1/namespaces/${namespace}/deployments`,
      { maxItems: WORKER_RECOVERY_OBSERVATION_BOUNDS.deployments },
    ),
    // Only worker hosts carry the family label every proof filters on.
    listKubernetes(
      readers.readKubernetes,
      `/api/v1/namespaces/${namespace}/pods?labelSelector=worker-family`,
      { maxItems: WORKER_RECOVERY_OBSERVATION_BOUNDS.pods },
    ),
  ]);
  return WorkerRecoveryObservationSchema.parse({
    application: observed,
    deployments,
    pods,
  });
}
