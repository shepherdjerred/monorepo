import {
  BatchV1Api,
  CoreV1Api,
  KubeConfig,
  type V1Job,
} from "@kubernetes/client-node";
import { Context } from "@temporalio/activity";
import { ApplicationFailure } from "@temporalio/common";
import { effectSignal } from "#lib/delivery/model/effect-signal.ts";
import { z } from "zod";
import {
  deliveryJobManifest,
  assertMatchingDeliveryJob,
} from "./job-manifest.ts";
import { requireExecutableDeliveryJobRequest } from "./job-request-limit.ts";
import {
  DELIVERY_JOB_RESULT_PREFIX,
  DeliveryJobReceiptSchema,
  type DeliveryJobRequest,
  type DeliveryJobReceipt,
} from "#shared/delivery-job.ts";
import { redactSecrets } from "#shared/redact.ts";
import { reportFailedDeliveryJob } from "./job-reporting.ts";

const FAILED_STAGE_LOG_TAIL_LIMIT = 1500;

function secretEnvTokens(): string[] {
  return Object.entries(Bun.env)
    .filter(
      ([key, value]) =>
        value !== undefined &&
        /TOKEN|SECRET|PASSWORD|KEY|CREDENTIAL|AUTH/iu.test(key),
    )
    .map(([, value = ""]) => value);
}

function statusCode(error: unknown) {
  return z.object({ code: z.number() }).safeParse(error).data?.code;
}

export type DeliveryJobContinuation = {
  createIfAbsent: boolean;
  expectedReceipt?: DeliveryJobReceipt;
};
function assertContinuation(
  observed: V1Job,
  expected: V1Job,
  prior?: DeliveryJobReceipt,
) {
  if (prior === undefined) return;
  const metadata = z
    .object({
      namespace: z.string(),
      name: z.string(),
      annotations: z.record(z.string(), z.string()),
    })
    .parse(expected.metadata);
  if (
    prior.namespace !== metadata.namespace ||
    prior.name !== metadata.name ||
    prior.requestId !==
      metadata.annotations["delivery.shepherdjerred.com/request"] ||
    prior.uid !== observed.metadata?.uid ||
    prior.specFingerprint !==
      metadata.annotations["delivery.shepherdjerred.com/fingerprint"]
  )
    throw new Error(
      "Recorded Delivery Job incarnation changed; retain ownership",
    );
}
export async function getOrCreateDeliveryJob(
  jobs: Pick<BatchV1Api, "readNamespacedJob" | "createNamespacedJob">,
  expected: V1Job,
  target: { namespace: string; name: string },
  continuation?: DeliveryJobContinuation,
): Promise<V1Job> {
  const { namespace, name } = target;
  let observed: V1Job;
  try {
    observed = await jobs.readNamespacedJob({ namespace, name });
  } catch (error) {
    if (statusCode(error) !== 404) throw error;
    if (
      continuation?.createIfAbsent === false ||
      continuation?.expectedReceipt !== undefined
    )
      throw new Error(
        "Recorded Delivery Job is absent; retain ownership rather than repeat its external effects",
        { cause: error },
      );
    try {
      observed = await jobs.createNamespacedJob({ namespace, body: expected });
    } catch (createError) {
      if (statusCode(createError) !== 409) throw createError;
      observed = await jobs.readNamespacedJob({ namespace, name });
    }
  }
  assertMatchingDeliveryJob(observed, expected);
  assertContinuation(observed, expected, continuation?.expectedReceipt);
  return observed;
}

/**
 * The recorded Job itself reached its Failed condition: a known, terminal
 * outcome, unlike a lost lease, a replaced Job or a deadline, whose outcome
 * the executor cannot see.
 */
export class DeliveryJobFailedError extends Error {
  override readonly name = "DeliveryJobFailedError";
}

async function readFailedStageLogTail(
  pods: Pick<CoreV1Api, "listNamespacedPod" | "readNamespacedPodLog">,
  receipt: DeliveryJobReceipt,
): Promise<string> {
  try {
    const listed = await pods.listNamespacedPod({
      namespace: receipt.namespace,
      labelSelector: `job-name=${receipt.name}`,
    });
    const owned = listed.items.find(
      (pod) =>
        pod.metadata?.ownerReferences?.some(
          (owner) => owner.kind === "Job" && owner.uid === receipt.uid,
        ) === true,
    );
    const podName = owned?.metadata?.name;
    if (podName === undefined) return "";
    const raw = await pods.readNamespacedPodLog({
      namespace: receipt.namespace,
      name: podName,
      container: "stage",
      tailLines: 40,
      limitBytes: 8192,
    });
    const cleaned = raw
      .split("\n")
      .filter((line) => !line.startsWith(DELIVERY_JOB_RESULT_PREFIX))
      .join("\n")
      .trim()
      .slice(-FAILED_STAGE_LOG_TAIL_LIMIT);
    return redactSecrets(cleaned, secretEnvTokens());
  } catch {
    return "";
  }
}

async function waitForJob(
  clients: { jobs: BatchV1Api; pods: CoreV1Api },
  expected: V1Job,
  context: {
    receipt: DeliveryJobReceipt;
    recipe: DeliveryJobRequest["recipe"];
  },
  runtime: DeliveryJobRuntime,
): Promise<void> {
  const { jobs, pods } = clients;
  const { receipt, recipe } = context;
  const deadline = Date.now() + 2 * 60 * 60 * 1000;
  for (;;) {
    runtime.heartbeat(receipt);
    if (runtime.cancellationSignal.aborted)
      throw new Error(
        "Delivery Job canceled; inspect its recorded UID before recovery",
      );
    const job = await jobs.readNamespacedJob({
      namespace: receipt.namespace,
      name: receipt.name,
    });
    assertMatchingDeliveryJob(job, expected);
    if (job.metadata?.uid !== receipt.uid)
      throw new Error(
        "Delivery Job was replaced after its receipt was recorded",
      );
    if (
      job.status?.conditions?.some(
        (condition) =>
          condition.type === "Failed" && condition.status === "True",
      ) === true
    ) {
      const logTail = await readFailedStageLogTail(pods, receipt);
      const suffix = logTail === "" ? "" : `\n${logTail}`;
      const failure = new DeliveryJobFailedError(
        `Delivery Job failed; inspect its recorded UID and bounded stage logs${suffix}`,
      );
      emitJobFailure(runtime, receipt, recipe, failure);
      throw failure;
    }
    if (
      job.status?.conditions?.some(
        (condition) =>
          condition.type === "Complete" && condition.status === "True",
      ) === true
    )
      return;
    if (Date.now() > deadline)
      throw ApplicationFailure.nonRetryable(
        "Delivery Job exceeded its admission/execution deadline; retain ownership until inspected",
        "DeliveryJobDeadline",
      );
    await Bun.sleep(10_000);
  }
}

function emitJobFailure(
  runtime: DeliveryJobRuntime,
  receipt: DeliveryJobReceipt,
  recipe: DeliveryJobRequest["recipe"],
  failure: Error,
): void {
  try {
    (runtime.reportJobFailure ?? reportFailedDeliveryJob)(
      receipt,
      recipe,
      failure,
    );
  } catch {
    // Reporting must not alter Job ownership or the original failure.
  }
}

/** A lost create response never creates another name or retries a terminal Job. */
export type DeliveryJobRuntime = {
  kubernetes: KubeConfig;
  heartbeat: (receipt: DeliveryJobReceipt) => void;
  cancellationSignal: AbortSignal;
  reportJobFailure?: typeof reportFailedDeliveryJob;
};
function activityRuntime(): DeliveryJobRuntime {
  const kubernetes = new KubeConfig();
  kubernetes.loadFromCluster();
  const context = Context.current();
  return {
    kubernetes,
    heartbeat: (receipt) => {
      context.heartbeat(receipt);
    },
    // A model step's Job wait also stops once its lease is lost (D7).
    cancellationSignal: effectSignal(),
  };
}
export async function runDeliveryJob(
  input: DeliveryJobRequest,
  onReceipt: (receipt: DeliveryJobReceipt) => Promise<void>,
  continuation?: DeliveryJobContinuation,
  runtime: DeliveryJobRuntime = activityRuntime(),
): Promise<unknown> {
  const config = runtime.kubernetes;
  const jobs = config.makeApiClient(BatchV1Api);
  const pods = config.makeApiClient(CoreV1Api);
  requireExecutableDeliveryJobRequest(input);
  const expected = deliveryJobManifest(input);
  const namespace = z.string().parse(expected.metadata?.namespace);
  const name = z.string().parse(expected.metadata?.name);
  const job = await getOrCreateDeliveryJob(
    jobs,
    expected,
    { namespace, name },
    continuation,
  );
  assertMatchingDeliveryJob(job, expected);
  const receipt = DeliveryJobReceiptSchema.parse({
    namespace,
    name,
    uid: job.metadata?.uid,
    specFingerprint:
      expected.metadata?.annotations?.[
        "delivery.shepherdjerred.com/fingerprint"
      ],
    requestId: input.deploymentId,
  });
  await onReceipt(receipt);
  await waitForJob(
    { jobs, pods },
    expected,
    { receipt, recipe: input.recipe },
    runtime,
  );
  const listed = await pods.listNamespacedPod({
    namespace,
    labelSelector: `job-name=${name}`,
  });
  const owned = listed.items.filter(
    (pod) =>
      pod.metadata?.ownerReferences?.some(
        (owner) => owner.kind === "Job" && owner.uid === receipt.uid,
      ) === true,
  );
  if (owned.length !== 1 || owned[0]?.metadata?.name === undefined)
    throw new Error("Completed delivery Job has no unique owned Pod");
  const logs = await pods.readNamespacedPodLog({
    namespace,
    name: owned[0].metadata.name,
    container: "stage",
    limitBytes: ["tofu-plan", "platform-recovery"].includes(input.recipe)
      ? 16 * 1024 * 1024
      : 1_000_000,
  });
  const results = logs
    .split("\n")
    .filter((line) => line.startsWith(DELIVERY_JOB_RESULT_PREFIX));
  if (results.length !== 1)
    throw new Error("Delivery Job has no unique structured result receipt");
  const result: unknown = JSON.parse(
    z.string().parse(results[0]).slice(DELIVERY_JOB_RESULT_PREFIX.length),
  );
  return result;
}
