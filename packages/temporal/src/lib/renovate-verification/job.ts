import { setTimeout } from "node:timers/promises";
import {
  BatchV1Api,
  CoreV1Api,
  KubeConfig,
  type V1ConfigMap,
  type V1Job,
  type V1Pod,
} from "@kubernetes/client-node";
import {
  RENOVATE_VERIFICATION_CONTAINERS as containers,
  RENOVATE_VERIFICATION_JOB_DEADLINE_SECONDS,
  RENOVATE_VERIFICATION_NAMESPACE as namespace,
} from "homelab/src/renovate-verification-policy.ts";
import { z } from "zod/v4";
import {
  RenovateVerificationJobIdentitySchema,
  RenovateVerificationReceiptSchema,
  RenovateVerificationRequestSchema,
  type RenovateVerificationJobIdentity,
  type RenovateVerificationReceipt,
  type RenovateVerificationRequest,
} from "./contract.ts";
import {
  configMapMatches,
  containerDigest,
  jobMatches,
  renovateVerificationConfigMap,
  renovateVerificationJobManifest,
  requestForExistingJob,
  verificationJobIdentity,
  verificationPodMatches,
} from "./job-manifest.ts";

const POLL_INTERVAL_MS = 5000;
const JOB_OBSERVATION_TIMEOUT_MS =
  (RENOVATE_VERIFICATION_JOB_DEADLINE_SECONDS + 30) * 1000;
const MAX_TERMINATION_MESSAGE_BYTES = 1024;
const Uid = z.uuid();

export type RenovateVerificationJobClients = {
  jobs: Pick<BatchV1Api, "createNamespacedJob" | "readNamespacedJob">;
  core: Pick<
    CoreV1Api,
    | "createNamespacedConfigMap"
    | "readNamespacedConfigMap"
    | "listNamespacedPod"
  >;
};

export type RenovateVerificationJobRuntime = {
  operationId: string;
  signal: AbortSignal;
  priorJob?: RenovateVerificationJobIdentity;
  heartbeat?: (identity: RenovateVerificationJobIdentity) => void;
  onSubmitted?: (identity: RenovateVerificationJobIdentity) => Promise<void>;
};

type FailureCode = "api" | "failed" | "identity" | "receipt" | "timeout";
export class RenovateVerificationJobError extends Error {
  override readonly name = "RenovateVerificationJobError";

  constructor(
    readonly code: FailureCode,
    message: string,
  ) {
    super(message);
  }
}

function clientsFromCluster(): RenovateVerificationJobClients {
  const config = new KubeConfig();
  config.loadFromCluster();
  return {
    jobs: config.makeApiClient(BatchV1Api),
    core: config.makeApiClient(CoreV1Api),
  };
}

function statusCode(error: unknown): number | undefined {
  return z.object({ code: z.number() }).safeParse(error).data?.code;
}

async function getOrCreate<T>(input: {
  read: () => Promise<T>;
  create: () => Promise<T>;
  createIfAbsent: boolean;
  signal: AbortSignal;
}): Promise<T> {
  input.signal.throwIfAborted();
  try {
    return await input.read();
  } catch (error: unknown) {
    if (statusCode(error) !== 404) throw error;
    if (!input.createIfAbsent) {
      throw new RenovateVerificationJobError(
        "identity",
        "Recorded Renovate verification resource was removed",
      );
    }
  }
  input.signal.throwIfAborted();
  try {
    return await input.create();
  } catch (error: unknown) {
    if (statusCode(error) !== 409) throw error;
    input.signal.throwIfAborted();
    return await input.read();
  }
}

function assertJobIdentity(
  actual: V1Job,
  expected: V1Job,
  prior?: RenovateVerificationJobIdentity,
): RenovateVerificationJobIdentity {
  if (!jobMatches(actual, expected))
    throw new RenovateVerificationJobError(
      "identity",
      "Renovate verification Job differs from its immutable request or policy",
    );
  const current = verificationJobIdentity(actual);
  if (
    prior !== undefined &&
    (current.uid !== prior.uid ||
      current.name !== prior.name ||
      current.specFingerprint !== prior.specFingerprint)
  ) {
    throw new RenovateVerificationJobError(
      "identity",
      "Recorded Renovate verification Job was replaced",
    );
  }
  return current;
}

function assertConfigMap(
  actual: V1ConfigMap,
  expected: V1ConfigMap,
  priorUid?: string,
): string {
  if (
    !configMapMatches(actual, expected) ||
    (priorUid !== undefined && actual.metadata?.uid !== priorUid)
  ) {
    throw new RenovateVerificationJobError(
      "identity",
      "Renovate verification ConfigMap differs from the immutable request",
    );
  }
  return Uid.parse(actual.metadata?.uid);
}

function terminalCondition(job: V1Job, type: "Complete" | "Failed"): boolean {
  return (
    job.status?.conditions?.some(
      (condition) => condition.type === type && condition.status === "True",
    ) === true
  );
}

function ownedBy(pod: V1Pod, job: RenovateVerificationJobIdentity): boolean {
  const owners = pod.metadata?.ownerReferences ?? [];
  const owner = owners[0];
  return (
    pod.metadata?.namespace === job.namespace &&
    owners.length === 1 &&
    owner?.apiVersion === "batch/v1" &&
    owner.kind === "Job" &&
    owner.name === job.name &&
    owner.uid === job.uid &&
    owner.controller === true
  );
}

function parseTerminationMessage(
  message: string | undefined,
): RenovateVerificationReceipt {
  if (
    message !== undefined &&
    Buffer.byteLength(message) <= MAX_TERMINATION_MESSAGE_BYTES
  ) {
    try {
      return RenovateVerificationReceiptSchema.parse(JSON.parse(message));
    } catch {
      // Do not surface arbitrary process output in Workflow history.
    }
  }
  throw new RenovateVerificationJobError(
    "receipt",
    "Renovate verification did not emit a valid termination receipt",
  );
}

function successfulPodReceipt(
  pod: V1Pod,
  expected: V1Job,
  request: RenovateVerificationRequest,
): RenovateVerificationReceipt {
  if (
    pod.status?.phase !== "Succeeded" ||
    !verificationPodMatches(pod, expected)
  ) {
    throw new RenovateVerificationJobError(
      "receipt",
      "Renovate verification Pod did not complete with the expected policy",
    );
  }
  const init = pod.status.initContainerStatuses ?? [];
  const stages = pod.status.containerStatuses ?? [];
  const fetch = init.find(({ name }) => name === containers.fetch);
  const seal = init.find(({ name }) => name === containers.seal);
  const verify = stages[0];
  if (
    fetch === undefined ||
    seal === undefined ||
    init.length !== 2 ||
    stages.length !== 1 ||
    verify?.name !== containers.verify
  ) {
    throw new RenovateVerificationJobError(
      "receipt",
      "Renovate verification Pod is missing a trusted execution stage",
    );
  }
  const digest = containerDigest(verify, request.runnerImage);
  if (
    digest === undefined ||
    containerDigest(fetch, request.runnerImage) !== digest ||
    containerDigest(seal, request.runnerImage) !== digest
  ) {
    throw new RenovateVerificationJobError(
      "receipt",
      "Renovate verification stages did not all exit successfully on the same pinned image",
    );
  }
  const receipt = parseTerminationMessage(verify.state?.terminated?.message);
  if (
    receipt.baseSha !== request.baseSha ||
    receipt.diffSha256 !== request.diffSha256
  ) {
    throw new RenovateVerificationJobError(
      "receipt",
      "Renovate verification receipt is for another base or patch",
    );
  }
  return receipt;
}

async function waitForReceipt(input: {
  clients: RenovateVerificationJobClients;
  runtime: RenovateVerificationJobRuntime;
  identity: RenovateVerificationJobIdentity;
  expectedJob: V1Job;
  expectedConfigMap: V1ConfigMap;
  configMapUid: string;
  request: RenovateVerificationRequest;
}): Promise<RenovateVerificationReceipt> {
  const {
    clients,
    runtime,
    identity,
    expectedJob,
    expectedConfigMap,
    configMapUid,
    request,
  } = input;
  const { signal } = runtime;
  const { name, uid } = identity;
  const deadline = Date.now() + JOB_OBSERVATION_TIMEOUT_MS;
  for (;;) {
    signal.throwIfAborted();
    runtime.heartbeat?.(identity);
    const observed = await clients.jobs.readNamespacedJob({ name, namespace });
    signal.throwIfAborted();
    assertJobIdentity(observed, expectedJob, identity);
    if (terminalCondition(observed, "Failed")) {
      throw new RenovateVerificationJobError(
        "failed",
        "Renovate verification Job failed",
      );
    }
    if (terminalCondition(observed, "Complete")) {
      const listed = await clients.core.listNamespacedPod({
        namespace,
        labelSelector: `batch.kubernetes.io/controller-uid=${uid}`,
      });
      const pods = listed.items.filter((pod) => ownedBy(pod, identity));
      const pod = pods[0];
      if (
        pod === undefined ||
        pods.length !== 1 ||
        (listed.metadata?._continue ?? "") !== ""
      ) {
        throw new RenovateVerificationJobError(
          "receipt",
          "Renovate verification requires one uniquely owned terminal Pod",
        );
      }
      assertConfigMap(
        await clients.core.readNamespacedConfigMap({ name, namespace }),
        expectedConfigMap,
        configMapUid,
      );
      signal.throwIfAborted();
      return successfulPodReceipt(pod, expectedJob, request);
    }
    if (Date.now() >= deadline)
      throw new RenovateVerificationJobError(
        "timeout",
        "Renovate verification Job exceeded its observation deadline",
      );
    await setTimeout(POLL_INTERVAL_MS, undefined, { signal });
  }
}

export async function runRenovateVerificationJob(
  raw: RenovateVerificationRequest,
  runtime: RenovateVerificationJobRuntime,
  clients: RenovateVerificationJobClients = clientsFromCluster(),
): Promise<RenovateVerificationReceipt> {
  const submission = RenovateVerificationRequestSchema.parse(raw);
  const newJob = renovateVerificationJobManifest(
    submission,
    runtime.operationId,
  );
  const name = z.string().parse(newJob.metadata?.name);
  const { signal } = runtime;
  const prior =
    runtime.priorJob === undefined
      ? undefined
      : RenovateVerificationJobIdentitySchema.parse(runtime.priorJob);
  if (prior !== undefined && prior.name !== name) {
    throw new RenovateVerificationJobError(
      "identity",
      "Renovate verification operation does not match the recorded Job name",
    );
  }
  try {
    const job = await getOrCreate({
      read: () => clients.jobs.readNamespacedJob({ name, namespace }),
      create: () =>
        clients.jobs.createNamespacedJob({ namespace, body: newJob }),
      createIfAbsent: prior === undefined,
      signal,
    });
    const request = requestForExistingJob(submission, job);
    const expectedJob = renovateVerificationJobManifest(
      request,
      runtime.operationId,
    );
    const identity = assertJobIdentity(job, expectedJob, prior);
    runtime.heartbeat?.(identity);
    await runtime.onSubmitted?.(identity);
    const expectedConfigMap = renovateVerificationConfigMap(identity, request);
    const configMap = await getOrCreate({
      read: () => clients.core.readNamespacedConfigMap({ name, namespace }),
      create: () =>
        clients.core.createNamespacedConfigMap({
          namespace,
          body: expectedConfigMap,
        }),
      createIfAbsent:
        !terminalCondition(job, "Complete") &&
        !terminalCondition(job, "Failed"),
      signal,
    });
    const configMapUid = assertConfigMap(configMap, expectedConfigMap);
    return await waitForReceipt({
      clients,
      runtime,
      identity,
      expectedJob,
      expectedConfigMap,
      configMapUid,
      request,
    });
  } catch (error: unknown) {
    signal.throwIfAborted();
    if (error instanceof RenovateVerificationJobError) throw error;
    const status = statusCode(error);
    throw new RenovateVerificationJobError(
      "api",
      status === undefined
        ? "Could not validate the Kubernetes verification response"
        : `Kubernetes verification request returned HTTP ${status.toString()}`,
    );
  }
}
