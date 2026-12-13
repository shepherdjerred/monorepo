import { z } from "zod";
import {
  assertImageRefreshJob,
  IMAGE_REFRESH_NAMESPACE,
} from "@shepherdjerred/ops-model/image-refresh-job.ts";
import { DeliveryError } from "#domain/error.ts";
import type { Database } from "#infrastructure/database.ts";
import { lock } from "#infrastructure/delivery-records.ts";
import { readImageRefreshIntent } from "./image-refresh-intents.ts";
import { ImageRefreshPodMetadataSchema } from "./image-refresh-kubernetes-schema.ts";

type Intent = Awaited<ReturnType<typeof readImageRefreshIntent>>;

/** Verify terminal Kubernetes evidence independently of source or image results. */
export async function verifyTerminalImageRefreshJob(
  intent: Intent,
  reader: {
    readJob: (namespace: string, name: string) => Promise<unknown>;
    readPod: (namespace: string, name: string) => Promise<unknown>;
  },
) {
  if (
    intent.jobNamespace !== IMAGE_REFRESH_NAMESPACE ||
    intent.jobName === null ||
    intent.jobUid === null
  )
    throw new DeliveryError(
      "FORBIDDEN",
      "Image refresh has no trusted Job binding",
    );
  const raw = await reader.readJob(intent.jobNamespace, intent.jobName);
  assertImageRefreshJob(
    raw,
    { intentId: intent.id, runnerImage: intent.runnerImage },
    intent.jobUid,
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
    .parse(raw);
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
  const pod = z
    .object({
      metadata: ImageRefreshPodMetadataSchema,
      status: z.object({ phase: z.enum(["Succeeded", "Failed"]) }),
    })
    .parse(await reader.readPod(intent.jobNamespace, intent.attestedPodName));
  if (
    pod.metadata.uid !== intent.attestedPodUid ||
    pod.metadata.name !== intent.attestedPodName ||
    pod.metadata.namespace !== intent.jobNamespace ||
    !pod.metadata.ownerReferences.some(
      (owner) =>
        owner.kind === "Job" &&
        owner.controller === true &&
        owner.name === intent.jobName &&
        owner.uid === intent.jobUid,
    )
  )
    throw new DeliveryError(
      "FORBIDDEN",
      "Image refresh Pod does not match the bound Job",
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
