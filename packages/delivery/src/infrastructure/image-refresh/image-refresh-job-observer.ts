import {
  assertImageRefreshJob,
  imageRefreshJobManifest,
} from "@shepherdjerred/ops-model/image-refresh-job.ts";
import { DeliveryError } from "#domain/error.ts";
import { z } from "zod";
import type {
  ImageRefreshJobReceipt,
  readImageRefreshIntent,
} from "./image-refresh-intents.ts";
import type { createImageRefreshVerifier } from "./image-refresh-verifier.ts";

/** Read a recorded Job and validate its identity and frozen specification. */
export async function readBoundImageRefreshJob(
  intent: Pick<
    Awaited<ReturnType<typeof readImageRefreshIntent>>,
    "id" | "runnerImage" | "jobNamespace" | "jobName" | "jobUid"
  >,
  readJob: (namespace: string, name: string) => Promise<unknown>,
) {
  const { jobNamespace: namespace, jobName: name, jobUid: uid } = intent;
  if (namespace === null || name === null || uid === null)
    throw new DeliveryError(
      "FORBIDDEN",
      "Image refresh has no trusted Job binding",
    );
  const raw = await readJob(namespace, name);
  assertImageRefreshJob(
    raw,
    { intentId: intent.id, runnerImage: intent.runnerImage },
    uid,
  );
  return { raw, namespace, name, uid };
}

/** A Job-supplied UID, fingerprint or annotation is never authority on its own. */
export function createImageRefreshJobObserver(input: {
  approvedRunnerImage: string;
  readJob: (namespace: string, name: string) => Promise<unknown>;
  sourceVerifier: ReturnType<typeof createImageRefreshVerifier>;
}) {
  return async (
    intent: Awaited<ReturnType<typeof readImageRefreshIntent>>,
    receipt: ImageRefreshJobReceipt,
  ) => {
    if (intent.runnerImage !== input.approvedRunnerImage)
      throw new DeliveryError(
        "INVALID",
        "Image refresh runner is not approved",
      );
    await input.sourceVerifier.source({
      requestId: intent.id,
      sourceRevision: intent.sourceRevision,
      sourceCiUrl: intent.sourceCiUrl,
    });
    const request = { intentId: intent.id, runnerImage: intent.runnerImage };
    const expected = imageRefreshJobManifest(request);
    if (
      receipt.requestId !== intent.id ||
      receipt.namespace !== expected.metadata.namespace ||
      receipt.name !== expected.metadata.name ||
      receipt.specFingerprint !==
        expected.metadata.annotations["delivery.shepherdjerred.com/fingerprint"]
    )
      throw new DeliveryError(
        "INVALID",
        "Image refresh Job receipt differs from its frozen manifest",
      );
    const raw = await input.readJob(receipt.namespace, receipt.name);
    const admission = z
      .object({
        metadata: z.object({ labels: z.record(z.string(), z.string()) }),
        spec: z.object({ suspend: z.literal(true) }),
      })
      .parse(raw);
    if (admission.metadata.labels["kueue.x-k8s.io/queue-name"] !== undefined)
      throw new DeliveryError(
        "INVALID",
        "Image refresh Job must be bound before queue admission",
      );
    try {
      assertImageRefreshJob(raw, request, receipt.uid);
    } catch {
      throw new DeliveryError(
        "INVALID",
        "Observed image refresh Job differs from its frozen manifest",
      );
    }
  };
}
