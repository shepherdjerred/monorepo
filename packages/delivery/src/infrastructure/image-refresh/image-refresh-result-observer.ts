import { z } from "zod";
import { assertImageRefreshJob } from "@shepherdjerred/ops-model/image-refresh-job.ts";
import { DeliveryError } from "#domain/error.ts";
import type { ArtifactVersion } from "#shared/contract.ts";
import { ImageRefreshPodMetadataSchema } from "./image-refresh-kubernetes-schema.ts";
import { StaleImageRefreshSource } from "./image-refresh-verifier.ts";
import {
  parseImageRefreshReceiptLog,
  validateImageRefreshReceipt,
} from "./image-refresh-receipt.ts";

const Pod = z.object({
  metadata: ImageRefreshPodMetadataSchema,
  status: z.object({
    phase: z.literal("Succeeded"),
    containerStatuses: z.array(
      z.object({
        name: z.string(),
        state: z.object({ terminated: z.object({ exitCode: z.literal(0) }) }),
      }),
    ),
  }),
});
const Job = z.object({
  status: z.object({
    conditions: z.array(z.object({ type: z.string(), status: z.string() })),
  }),
});

/** Independently inspect the bound successful Job and attested Pod, then verify each fresh OCI digest. */
export async function observeImageRefreshResult(input: {
  intent: {
    id: string;
    sourceRevision: string;
    sourceCiUrl: string;
    runnerImage: string;
    targets: string[];
    originalArtifacts: ArtifactVersion[];
    jobNamespace: string;
    jobName: string;
    jobUid: string;
    attestedPodUid: string;
  };
  readJob: (namespace: string, name: string) => Promise<unknown>;
  podName: string;
  approvedRunnerImage: string;
  readPod: (namespace: string, name: string) => Promise<unknown>;
  readBoundedLogs: (namespace: string, name: string) => Promise<string>;
  verifySource: () => Promise<void>;
  verifyDigest: (image: string, digest: string) => Promise<string[]>;
}) {
  const { intent } = input;
  if (intent.jobNamespace !== "delivery-image-refresh-jobs")
    throw new DeliveryError(
      "FORBIDDEN",
      "Unexpected image refresh Job namespace",
    );
  const rawJob = await input.readJob(intent.jobNamespace, intent.jobName);
  assertImageRefreshJob(
    rawJob,
    { intentId: intent.id, runnerImage: intent.runnerImage },
    intent.jobUid,
  );
  const job = Job.parse(rawJob);
  if (
    !job.status.conditions.some(
      (condition) =>
        condition.type === "Complete" && condition.status === "True",
    ) ||
    job.status.conditions.some(
      (condition) => condition.type === "Failed" && condition.status === "True",
    )
  )
    throw new DeliveryError(
      "PAUSED",
      "Image refresh Job has not completed successfully",
    );
  const pod = Pod.parse(
    await input.readPod(intent.jobNamespace, input.podName),
  );
  if (
    pod.metadata.uid !== intent.attestedPodUid ||
    pod.metadata.name !== input.podName ||
    pod.metadata.namespace !== intent.jobNamespace ||
    !pod.metadata.ownerReferences.some(
      (owner) =>
        owner.kind === "Job" &&
        owner.controller === true &&
        owner.uid === intent.jobUid &&
        owner.name === intent.jobName,
    ) ||
    !pod.status.containerStatuses.some(
      (container) => container.name === "stage",
    )
  )
    throw new DeliveryError(
      "FORBIDDEN",
      "Image refresh result Pod does not match the attested Job",
    );
  if (intent.runnerImage !== input.approvedRunnerImage)
    throw new StaleImageRefreshSource(
      "Image refresh runner approval changed before settlement",
    );
  const receipt = validateImageRefreshReceipt(
    parseImageRefreshReceiptLog(
      await input.readBoundedLogs(intent.jobNamespace, pod.metadata.name),
    ),
    {
      requestId: intent.id,
      sourceRevision: intent.sourceRevision,
      targets: intent.targets,
      originalArtifacts: intent.originalArtifacts,
    },
  );
  const runtimeDigests: Record<string, string[]> = {};
  for (const [image, digest] of Object.entries(receipt.digests))
    runtimeDigests[image] = await input.verifyDigest(image, digest);
  await input.verifySource();
  return { receipt, runtimeDigests };
}
