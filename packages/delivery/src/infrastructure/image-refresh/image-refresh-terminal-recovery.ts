import { z } from "zod";
import {
  assertImageRefreshJob,
  IMAGE_REFRESH_NAMESPACE,
} from "@shepherdjerred/ops-model/image-refresh-job.ts";
import { DeliveryError } from "#domain/error.ts";
import type { Database } from "#infrastructure/database.ts";
import { lock } from "#infrastructure/delivery-records.ts";
import type { ObservedKubernetesResource } from "#infrastructure/kubernetes/image-refresh-reader.ts";
import { readImageRefreshIntent } from "./image-refresh-intents.ts";
import { ImageRefreshPodMetadataSchema } from "./image-refresh-kubernetes-schema.ts";

type Intent = Awaited<ReturnType<typeof readImageRefreshIntent>>;

type RecoveryIntent = Pick<
  Intent,
  | "id"
  | "runnerImage"
  | "jobNamespace"
  | "jobName"
  | "jobUid"
  | "attestedPodUid"
  | "attestedPodName"
>;

function verifyTerminalAttestedPod(
  rawPod: unknown,
  expected: {
    namespace: string;
    jobName: string;
    jobUid: string;
    podName: string;
    podUid: string;
  },
) {
  const pod = z
    .object({
      metadata: ImageRefreshPodMetadataSchema,
      status: z.object({ phase: z.enum(["Succeeded", "Failed"]) }),
    })
    .parse(rawPod);
  if (
    pod.metadata.uid !== expected.podUid ||
    pod.metadata.name !== expected.podName ||
    pod.metadata.namespace !== expected.namespace ||
    !pod.metadata.ownerReferences.some(
      (owner) =>
        owner.kind === "Job" &&
        owner.controller === true &&
        owner.name === expected.jobName &&
        owner.uid === expected.jobUid,
    )
  )
    throw new DeliveryError(
      "FORBIDDEN",
      "Image refresh Pod does not match the bound Job",
    );
}

async function verifyAttestedPodTerminalOrAbsent(
  intent: RecoveryIntent,
  bound: { namespace: string; jobName: string; jobUid: string },
  readPodOrAbsent: (
    namespace: string,
    name: string,
  ) => Promise<ObservedKubernetesResource>,
) {
  if (intent.attestedPodName === null || intent.attestedPodUid === null) return;
  const observedPod = await readPodOrAbsent(
    bound.namespace,
    intent.attestedPodName,
  );
  if (!observedPod.found) return;
  verifyTerminalAttestedPod(observedPod.value, {
    ...bound,
    podName: intent.attestedPodName,
    podUid: intent.attestedPodUid,
  });
}

/** Verify terminal or absent Kubernetes evidence independently of source or image results. */
export async function verifyTerminalImageRefreshJob(
  intent: RecoveryIntent,
  reader: {
    readJobOrAbsent: (
      namespace: string,
      name: string,
    ) => Promise<ObservedKubernetesResource>;
    readPodOrAbsent: (
      namespace: string,
      name: string,
    ) => Promise<ObservedKubernetesResource>;
  },
) {
  const { jobNamespace: namespace, jobName: name, jobUid: uid } = intent;
  if (namespace !== IMAGE_REFRESH_NAMESPACE || name === null || uid === null)
    throw new DeliveryError(
      "FORBIDDEN",
      "Image refresh has no trusted Job binding",
    );
  const observedJob = await reader.readJobOrAbsent(namespace, name);
  if (!observedJob.found) {
    if ((intent.attestedPodUid === null) !== (intent.attestedPodName === null))
      throw new DeliveryError(
        "FORBIDDEN",
        "Image refresh has no trusted Pod binding",
      );
    await verifyAttestedPodTerminalOrAbsent(
      intent,
      { namespace, jobName: name, jobUid: uid },
      reader.readPodOrAbsent,
    );
    return;
  }
  assertImageRefreshJob(
    observedJob.value,
    { intentId: intent.id, runnerImage: intent.runnerImage },
    uid,
  );
  const job = z
    .object({
      status: z
        .object({
          conditions: z.array(
            z.object({ type: z.string(), status: z.string() }),
          ),
        })
        .optional(),
    })
    .parse(observedJob.value);
  const terminal = (job.status?.conditions ?? []).filter(
    (condition) =>
      (condition.type === "Complete" || condition.type === "Failed") &&
      condition.status === "True",
  );
  if (terminal.length !== 1)
    throw new DeliveryError(
      "PAUSED",
      "Image refresh Job is not conclusively terminal",
    );
  if (intent.attestedPodUid === null || intent.attestedPodName === null) {
    if (
      intent.attestedPodUid !== null ||
      intent.attestedPodName !== null ||
      terminal[0]?.type !== "Failed"
    )
      throw new DeliveryError(
        "FORBIDDEN",
        "Image refresh has no trusted Pod binding",
      );
    return;
  }
  await verifyAttestedPodTerminalOrAbsent(
    intent,
    { namespace, jobName: name, jobUid: uid },
    reader.readPodOrAbsent,
  );
}

/** The owner can discard only an independently verified terminal Job, without publishing results. */
export async function recoverTerminalImageRefresh(
  database: Database,
  id: string,
  principalId: string,
  verify: (intent: Intent) => Promise<void>,
) {
  const intent = await readImageRefreshIntent(database, id);
  if (intent.requestedBy !== principalId)
    throw new DeliveryError(
      "FORBIDDEN",
      "Only the image refresh owner can recover it",
    );
  if (intent.state === "canceled") return intent;
  if (intent.state !== "bound")
    throw new DeliveryError("CONFLICT", "Image refresh is not bound to a Job");
  await verify(intent);
  return database.$transaction(async (tx) => {
    await lock(tx, "image-refresh-intents");
    const current = await tx.imageRefreshIntent.findUniqueOrThrow({
      where: { id },
    });
    if (current.state === "canceled" && current.requestedBy === principalId)
      return current;
    if (
      current.state !== "bound" ||
      current.requestedBy !== principalId ||
      current.jobUid !== intent.jobUid ||
      current.jobName !== intent.jobName ||
      current.jobNamespace !== intent.jobNamespace ||
      current.runnerImage !== intent.runnerImage ||
      current.attestedPodUid !== intent.attestedPodUid ||
      current.attestedPodName !== intent.attestedPodName
    )
      throw new DeliveryError(
        "CONFLICT",
        "Image refresh changed during recovery",
      );
    return tx.imageRefreshIntent.update({
      where: { id },
      data: { state: "canceled" },
    });
  });
}
