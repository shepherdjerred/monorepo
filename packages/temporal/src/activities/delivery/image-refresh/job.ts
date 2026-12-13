import {
  BatchV1Api,
  KubeConfig,
  PatchStrategy,
  setHeaderOptions,
  V1Job,
} from "@kubernetes/client-node";
import { z } from "zod";
import {
  imageRefreshJobManifest,
  assertImageRefreshJob,
  IMAGE_REFRESH_NAMESPACE,
  IMAGE_REFRESH_QUEUE,
} from "@shepherdjerred/ops-model/image-refresh-job.ts";
import { deliveryRequest } from "#lib/delivery/client.ts";

const Intent = z
  .object({
    id: z.uuid(),
    runnerImage: z
      .string()
      .regex(/^docker\.io\/shepherdjerred\/ci-base@sha256:[a-f0-9]{64}$/u),
    state: z.enum([
      "requested",
      "bound",
      "succeeded",
      "failed",
      "canceled",
      "superseded",
    ]),
    jobNamespace: z.string().nullable(),
    jobName: z.string().nullable(),
    jobUid: z.string().nullable(),
    specFingerprint: z.string().nullable(),
  })
  .loose();
export type RefreshIntent = z.infer<typeof Intent>;
const namespace = IMAGE_REFRESH_NAMESPACE;

function jobs() {
  const config = new KubeConfig();
  config.loadFromCluster();
  return config.makeApiClient(BatchV1Api);
}
function is404(error: unknown) {
  return z.object({ code: z.literal(404) }).safeParse(error).success;
}
async function loadIntent(id: string) {
  const intent = await deliveryRequest(
    `image-refresh/intents/${encodeURIComponent(id)}`,
    Intent,
  );
  if (intent.id !== id)
    throw new Error("Delivery returned a different image refresh intent");
  return intent;
}
async function recoverOnError<T, C>(
  id: string,
  canceled: C,
  operation: () => Promise<T>,
): Promise<T | C> {
  try {
    return await operation();
  } catch (error) {
    const current = await loadIntent(id).catch(() => null);
    if (current?.state === "canceled") return canceled;
    throw error;
  }
}
function expected(intent: RefreshIntent) {
  return imageRefreshJobManifest({
    intentId: intent.id,
    runnerImage: intent.runnerImage,
  });
}
function receipt(intent: RefreshIntent, job: V1Job) {
  const model = expected(intent);
  const uid = z.string().min(1).parse(job.metadata?.uid);
  assertImageRefreshJob(
    job,
    { intentId: intent.id, runnerImage: intent.runnerImage },
    uid,
  );
  return {
    namespace,
    name: model.metadata.name,
    uid,
    specFingerprint:
      model.metadata.annotations["delivery.shepherdjerred.com/fingerprint"],
    requestId: intent.id,
  };
}
async function readJob(intent: RefreshIntent) {
  try {
    return await jobs().readNamespacedJob({
      namespace,
      name: expected(intent).metadata.name,
    });
  } catch (error) {
    if (is404(error)) return null;
    throw error;
  }
}

export const imageRefreshJobActivities = {
  /** This call must have one Temporal attempt; a lost response is read back. */
  async createImageRefreshJob(id: string) {
    const intent = await loadIntent(id);
    if (intent.state !== "requested" || intent.jobUid !== null)
      throw new Error("Only an unbound image refresh intent can create a Job");
    const manifest = expected(intent);
    const existing = await readJob(intent);
    if (existing !== null) return receipt(intent, existing);
    const created = await jobs().createNamespacedJob({
      namespace,
      body: Object.assign(new V1Job(), manifest),
    });
    return receipt(intent, created);
  },
  async readImageRefreshJob(id: string) {
    const intent = await loadIntent(id);
    const found = await readJob(intent);
    return found === null ? null : receipt(intent, found);
  },
  async assertUnqueuedImageRefreshJob(input: { id: string; uid: string }) {
    const intent = await loadIntent(input.id);
    if (intent.state !== "requested" || intent.jobUid !== null)
      throw new Error("Image refresh intent is no longer unbound");
    const found = await readJob(intent);
    if (found === null) throw new Error("Unbound image refresh Job is absent");
    const actual = receipt(intent, found);
    if (
      actual.uid !== input.uid ||
      found.spec?.suspend !== true ||
      found.metadata?.labels?.["kueue.x-k8s.io/queue-name"] !== undefined
    )
      throw new Error("Image refresh Job is replaced, queued or unsuspended");
    return actual;
  },
  /** Only a persisted native Job binding permits the queue-label CAS. */
  async admitImageRefreshJob(id: string) {
    return await recoverOnError(id, null, async () => {
      const intent = await loadIntent(id);
      if (intent.state === "canceled") return null;
      if (
        intent.state !== "bound" ||
        intent.jobUid === null ||
        intent.jobName === null ||
        intent.jobNamespace !== namespace ||
        intent.specFingerprint === null
      )
        throw new Error("Image refresh Job is not durably bound");
      const found = await readJob(intent);
      if (found === null)
        throw new Error("Bound image refresh Job is absent; retain ownership");
      const actual = receipt(intent, found);
      if (
        actual.uid !== intent.jobUid ||
        actual.name !== intent.jobName ||
        actual.specFingerprint !== intent.specFingerprint
      )
        throw new Error("Bound image refresh Job incarnation changed");
      if (
        found.metadata?.labels?.["kueue.x-k8s.io/queue-name"] ===
        IMAGE_REFRESH_QUEUE
      )
        return actual;
      if (found.spec?.suspend !== true)
        throw new Error("Unqueued image refresh Job is not suspended");
      const resourceVersion = z
        .string()
        .min(1)
        .parse(found.metadata?.resourceVersion);
      await jobs().patchNamespacedJob(
        {
          namespace,
          name: actual.name,
          body: [
            { op: "test", path: "/metadata/uid", value: actual.uid },
            {
              op: "test",
              path: "/metadata/resourceVersion",
              value: resourceVersion,
            },
            { op: "test", path: "/spec/suspend", value: true },
            {
              op: "add",
              path: "/metadata/labels/kueue.x-k8s.io~1queue-name",
              value: IMAGE_REFRESH_QUEUE,
            },
          ],
        },
        setHeaderOptions("Content-Type", PatchStrategy.JsonPatch),
      );
      return actual;
    });
  },
  async describeImageRefreshJob(id: string) {
    return await recoverOnError(id, "canceled" as const, async () => {
      const intent = await loadIntent(id);
      if (intent.state === "canceled") return "canceled" as const;
      if (intent.state !== "bound" || intent.jobUid === null)
        throw new Error("Image refresh Job has no active binding");
      const found = await readJob(intent);
      if (found === null || receipt(intent, found).uid !== intent.jobUid)
        throw new Error("Bound image refresh Job is absent or replaced");
      const conditions = found.status?.conditions ?? [];
      if (
        conditions.some(
          (condition) =>
            condition.type === "Failed" && condition.status === "True",
        )
      )
        return "failed" as const;
      if (
        conditions.some(
          (condition) =>
            condition.type === "Complete" && condition.status === "True",
        )
      )
        return "complete" as const;
      return "running" as const;
    });
  },
};
export type ImageRefreshJobActivities = typeof imageRefreshJobActivities;
