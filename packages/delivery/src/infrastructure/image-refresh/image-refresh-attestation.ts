import { z } from "zod";
import type { KeyObject } from "node:crypto";
import { DeliveryError } from "#domain/error.ts";
import { signImageRefreshAttestation } from "#shared/image-refresh/image-refresh-attestation.ts";
import {
  assertImageRefreshJob,
  imageRefreshJobManifest,
} from "@shepherdjerred/ops-model/image-refresh-job.ts";
import {
  ImageRefreshFrozenInputSchema,
  readImageRefreshIntent,
} from "./image-refresh-intents.ts";
import type { Database } from "#infrastructure/database.ts";
import type { createImageRefreshVerifier } from "./image-refresh-verifier.ts";
import type { ImageRefreshAttestationPayload } from "#shared/image-refresh/image-refresh-attestation.ts";
import { ImageRefreshPodMetadataSchema } from "./image-refresh-kubernetes-schema.ts";

const NAMESPACE = "delivery-image-refresh-jobs";
export const IMAGE_REFRESH_AUDIENCE = "delivery-image-refresh";
const ReviewSchema = z.object({
  status: z.object({
    authenticated: z.literal(true),
    audiences: z.array(z.string()),
    user: z.object({
      username: z.string(),
      extra: z.record(z.string(), z.array(z.string())),
    }),
  }),
});
const PodSchema = z.object({
  metadata: ImageRefreshPodMetadataSchema,
  spec: z.object({ serviceAccountName: z.string() }),
});
const JobSchema = z
  .object({
    metadata: z.object({
      name: z.string(),
      namespace: z.string(),
      uid: z.string(),
    }),
  })
  .loose();
type BoundIntent = Omit<ImageRefreshAttestationPayload, "podUid"> & {
  state: string;
};

function tokenPodIdentity(extra: Record<string, string[]>) {
  const names = extra["authentication.kubernetes.io/pod-name"];
  const uids = extra["authentication.kubernetes.io/pod-uid"];
  if (
    names?.length !== 1 ||
    uids?.length !== 1 ||
    names[0] === undefined ||
    uids[0] === undefined ||
    !/^[a-z0-9](?:[-a-z0-9]*[a-z0-9])?$/u.test(names[0]) ||
    names[0].length > 253
  )
    throw new DeliveryError(
      "FORBIDDEN",
      "Pod-bound image refresh identity is required",
    );
  return { name: names[0], uid: uids[0] };
}

/** Authenticate the pod and independently observe its native Job before signing. */
export async function authorizeImageRefreshPod(input: {
  token: string;
  intentId: string;
  approvedRunnerImage: string;
  signingKey: KeyObject | string;
  readIntent: (id: string) => Promise<BoundIntent>;
  reviewToken: (token: string, audience: string) => Promise<unknown>;
  readPod: (namespace: string, name: string) => Promise<unknown>;
  readJob: (namespace: string, name: string) => Promise<unknown>;
  verifyJobSpec: (intent: BoundIntent, rawJob: unknown) => Promise<void>;
  verifySource: (intent: BoundIntent) => Promise<void>;
  claimPod: (
    intentId: string,
    podUid: string,
    podName: string,
  ) => Promise<void>;
}) {
  const review = ReviewSchema.parse(
    await input.reviewToken(input.token, IMAGE_REFRESH_AUDIENCE),
  );
  const user = review.status.user;
  if (
    !review.status.audiences.includes(IMAGE_REFRESH_AUDIENCE) ||
    user.username !==
      `system:serviceaccount:${NAMESPACE}:delivery-image-refresh`
  )
    throw new DeliveryError(
      "FORBIDDEN",
      "Image refresh Job identity is not authorized",
    );
  const identity = tokenPodIdentity(user.extra);
  const intent = await input.readIntent(input.intentId);
  if (
    intent.state !== "bound" ||
    intent.intentId !== input.intentId ||
    intent.runnerImage !== input.approvedRunnerImage
  )
    throw new DeliveryError(
      "FORBIDDEN",
      "Image refresh intent is not authorized for this runner",
    );
  const pod = PodSchema.parse(await input.readPod(NAMESPACE, identity.name));
  if (
    pod.metadata.namespace !== NAMESPACE ||
    pod.metadata.name !== identity.name ||
    pod.metadata.uid !== identity.uid ||
    pod.spec.serviceAccountName !== "delivery-image-refresh" ||
    !pod.metadata.ownerReferences.some(
      (owner) =>
        owner.kind === "Job" &&
        owner.controller === true &&
        owner.name === intent.job.name &&
        owner.uid === intent.job.uid,
    )
  )
    throw new DeliveryError(
      "FORBIDDEN",
      "Pod is not owned by the bound image refresh Job",
    );
  const rawJob = await input.readJob(NAMESPACE, intent.job.name);
  const job = JobSchema.parse(rawJob);
  if (
    job.metadata.namespace !== NAMESPACE ||
    job.metadata.name !== intent.job.name ||
    job.metadata.uid !== intent.job.uid
  )
    throw new DeliveryError("FORBIDDEN", "Image refresh Job identity changed");
  await input.verifyJobSpec(intent, rawJob);
  await input.verifySource(intent);
  await input.claimPod(input.intentId, pod.metadata.uid, pod.metadata.name);
  const { state: _state, ...payload } = intent;
  return signImageRefreshAttestation(
    { ...payload, podUid: pod.metadata.uid },
    input.signingKey,
  );
}

/** Assemble the signer only from projected readers and a GitOps-approved runner digest. */
export function createImageRefreshAuthorizer(input: {
  database: Database;
  approvedRunnerImage: string;
  signingKey: KeyObject | string;
  reviewToken: (token: string, audience: string) => Promise<unknown>;
  readPod: (namespace: string, name: string) => Promise<unknown>;
  readJob: (namespace: string, name: string) => Promise<unknown>;
  sourceVerifier: ReturnType<typeof createImageRefreshVerifier>;
}) {
  return (intentId: string, token: string) =>
    authorizeImageRefreshPod({
      token,
      intentId,
      approvedRunnerImage: input.approvedRunnerImage,
      signingKey: input.signingKey,
      reviewToken: input.reviewToken,
      readPod: input.readPod,
      readJob: input.readJob,
      claimPod: async (id, podUid, podName) => {
        const result = await input.database.imageRefreshIntent.updateMany({
          where: {
            id,
            state: "bound",
            OR: [
              { attestedPodUid: null, attestedPodName: null },
              { attestedPodUid: podUid, attestedPodName: podName },
            ],
          },
          data: { attestedPodUid: podUid, attestedPodName: podName },
        });
        if (result.count !== 1)
          throw new DeliveryError(
            "FORBIDDEN",
            "Image refresh intent is not available to this Pod",
          );
      },
      readIntent: async (id) => {
        const intent = await readImageRefreshIntent(input.database, id);
        if (
          intent.jobNamespace === null ||
          intent.jobName === null ||
          intent.jobUid === null ||
          intent.specFingerprint === null
        )
          throw new DeliveryError(
            "FORBIDDEN",
            "Image refresh Job is not bound",
          );
        const frozen = ImageRefreshFrozenInputSchema.parse({
          sourcePipelineNumber: intent.sourcePipelineNumber,
          runnerImage: intent.runnerImage,
          catalogV2: intent.catalogV2,
          originalArtifacts: intent.originalArtifacts,
          targets: intent.targets,
        });
        const expected = imageRefreshJobManifest({
          intentId: id,
          runnerImage: frozen.runnerImage,
        });
        if (
          expected.metadata.name !== intent.jobName ||
          expected.metadata.namespace !== intent.jobNamespace ||
          expected.metadata.annotations[
            "delivery.shepherdjerred.com/fingerprint"
          ] !== intent.specFingerprint
        )
          throw new DeliveryError(
            "FORBIDDEN",
            "Image refresh Job does not match its frozen manifest",
          );
        return {
          version: 1,
          intentId: id,
          sourceRevision: intent.sourceRevision,
          sourceCiUrl: intent.sourceCiUrl,
          ...frozen,
          job: {
            namespace: "delivery-image-refresh-jobs",
            name: intent.jobName,
            uid: intent.jobUid,
            specFingerprint: intent.specFingerprint,
          },
          state: intent.state,
        };
      },
      verifyJobSpec: (intent, raw) => {
        assertImageRefreshJob(
          raw,
          { intentId: intent.intentId, runnerImage: intent.runnerImage },
          intent.job.uid,
        );
        return Promise.resolve();
      },
      verifySource: async (intent) =>
        input.sourceVerifier.source({
          requestId: intent.intentId,
          sourceRevision: intent.sourceRevision,
          sourceCiUrl: intent.sourceCiUrl,
        }),
    });
}
