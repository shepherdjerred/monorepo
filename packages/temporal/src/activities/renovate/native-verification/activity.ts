import { hostname } from "node:os";
import { Context } from "@temporalio/activity";
import { CoreV1Api, KubeConfig } from "@kubernetes/client-node";
import {
  RENOVATE_VERIFICATION_CONTROLLER_ACCOUNT,
  RENOVATE_VERIFICATION_IMAGE_PATTERN,
} from "homelab/src/renovate-verification-policy.ts";
import {
  RenovateVerificationJobIdentitySchema,
  type RenovateVerificationRequest,
} from "#lib/renovate-verification/contract.ts";
import { runRenovateVerificationJob } from "#lib/renovate-verification/job.ts";

type NativeProposal = Omit<
  RenovateVerificationRequest,
  "version" | "runnerImage"
>;

const pinnedTemporalImage = new RegExp(
  RENOVATE_VERIFICATION_IMAGE_PATTERN,
  "u",
);

function qualifyDockerImage(image: string): string {
  const reference = image.replace(/^docker-pullable:\/\//u, "");
  return reference.startsWith("docker.io/")
    ? reference
    : `docker.io/${reference}`;
}

async function runningControllerImage(): Promise<string> {
  const cluster = new KubeConfig();
  cluster.loadFromCluster();
  const pod = await cluster.makeApiClient(CoreV1Api).readNamespacedPod({
    namespace: "temporal",
    name: hostname(),
  });
  if (pod.spec?.serviceAccountName !== RENOVATE_VERIFICATION_CONTROLLER_ACCOUNT)
    throw new Error(
      "Renovate verification must run from the trusted infra worker.",
    );
  const container = pod.spec.containers.find(
    ({ name }) => name === RENOVATE_VERIFICATION_CONTROLLER_ACCOUNT,
  );
  const status = pod.status?.containerStatuses?.find(
    ({ name }) => name === container?.name,
  );
  for (const image of [container?.image, status?.imageID]) {
    if (image === undefined) continue;
    const reference = qualifyDockerImage(image);
    if (pinnedTemporalImage.test(reference)) return reference;
  }
  throw new Error("Could not determine the running Temporal image digest.");
}

export const renovateVerificationActivities = {
  async verifyRenovateProposal(input: NativeProposal) {
    const context = Context.current();
    const { activityId, workflowExecution } = context.info;
    if (workflowExecution === undefined)
      throw new Error(
        "Native Renovate verification requires a Workflow execution.",
      );
    const heartbeatDetails: unknown = context.info.heartbeatDetails;
    const runnerImage = await runningControllerImage();
    const priorJob =
      RenovateVerificationJobIdentitySchema.safeParse(heartbeatDetails);
    return await runRenovateVerificationJob(
      { ...input, version: 1, runnerImage },
      {
        operationId: `${workflowExecution.runId}:${activityId}`,
        signal: context.cancellationSignal,
        ...(priorJob.success ? { priorJob: priorJob.data } : {}),
        heartbeat: (job) => {
          context.heartbeat(job);
        },
        onSubmitted: (job) => {
          context.heartbeat(job);
          return Promise.resolve();
        },
      },
    );
  },
};
