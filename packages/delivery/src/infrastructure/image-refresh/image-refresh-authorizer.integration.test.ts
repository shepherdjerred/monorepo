import { generateKeyPairSync } from "node:crypto";
import { expect, test, vi } from "vitest";
import { imageRefreshJobManifest } from "@shepherdjerred/ops-model/image-refresh-job.ts";
import { useDeliveryFixture } from "#testing/delivery-fixture.ts";
import { verifyImageRefreshAttestation } from "#shared/image-refresh/image-refresh-attestation.ts";
import {
  createImageRefreshAuthorizer,
  IMAGE_REFRESH_AUDIENCE,
} from "./image-refresh-attestation.ts";
import {
  bindImageRefreshJob,
  cancelUnboundImageRefresh,
  createImageRefreshIntent,
} from "./image-refresh-intents.ts";
import { createImageRefreshJobObserver } from "./image-refresh-job-observer.ts";

const context = useDeliveryFixture();
const keys = generateKeyPairSync("ed25519");
const id = "c0c988d5-1111-4111-8111-111111111111";
const runnerImage = `docker.io/shepherdjerred/ci-base@sha256:${"b".repeat(64)}`;
const desired = imageRefreshJobManifest({ intentId: id, runnerImage });
const job = { ...desired, metadata: { ...desired.metadata, uid: "job-uid" } };
const pod = {
  metadata: {
    namespace: desired.metadata.namespace,
    name: "pod",
    uid: "pod-uid",
    ownerReferences: [
      {
        kind: "Job",
        controller: true,
        name: desired.metadata.name,
        uid: "job-uid",
      },
    ],
  },
  spec: { serviceAccountName: "delivery-image-refresh" },
};
const review = {
  status: {
    authenticated: true,
    audiences: [IMAGE_REFRESH_AUDIENCE],
    user: {
      username:
        "system:serviceaccount:delivery-image-refresh-jobs:delivery-image-refresh",
      extra: {
        "authentication.kubernetes.io/pod-name": ["pod"],
        "authentication.kubernetes.io/pod-uid": ["pod-uid"],
      },
    },
  },
};

test("authorizes only a bound Job matching the entire server-derived execution spec", async () => {
  const database = context.cluster.database;
  await database.imageRefreshIntent.create({
    data: {
      id,
      serviceId: "delivery",
      state: "bound",
      requestedBy: "scheduler",
      sourceRevision: "a".repeat(40),
      sourceCiUrl: "https://ci.example/repos/1/pipeline/1",
      sourcePipelineNumber: 1,
      runnerImage,
      catalogV2: false,
      originalArtifacts: [],
      targets: ["delivery"],
      jobNamespace: desired.metadata.namespace,
      jobName: desired.metadata.name,
      jobUid: "job-uid",
      specFingerprint:
        desired.metadata.annotations["delivery.shepherdjerred.com/fingerprint"],
    },
  });
  const readJob = vi.fn(async () => job);
  const authorizer = createImageRefreshAuthorizer({
    database,
    approvedRunnerImage: runnerImage,
    signingKey: keys.privateKey,
    reviewToken: async () => review,
    readPod: async () => pod,
    readJob,
    sourceVerifier: { source: () => Promise.resolve() },
  });
  expect(
    verifyImageRefreshAttestation(
      await authorizer(id, "token"),
      keys.publicKey,
      { intentId: id, podUid: "pod-uid" },
    ).sourcePipelineNumber,
  ).toBe(1);
  // Lost response may be retried by the same Pod, but another incarnation cannot replay it.
  await expect(authorizer(id, "token")).resolves.toBeDefined();
  const other = createImageRefreshAuthorizer({
    database,
    approvedRunnerImage: runnerImage,
    signingKey: keys.privateKey,
    reviewToken: async () => ({
      status: {
        ...review.status,
        user: {
          ...review.status.user,
          extra: {
            "authentication.kubernetes.io/pod-name": ["pod"],
            "authentication.kubernetes.io/pod-uid": ["other-pod"],
          },
        },
      },
    }),
    readPod: async () => ({
      ...pod,
      metadata: { ...pod.metadata, uid: "other-pod" },
    }),
    readJob,
    sourceVerifier: { source: () => Promise.resolve() },
  });
  await expect(other(id, "token")).rejects.toThrow();
  readJob.mockResolvedValueOnce({
    ...job,
    spec: {
      ...job.spec,
      template: {
        ...job.spec.template,
        spec: { ...job.spec.template.spec, serviceAccountName: "attacker" },
      },
    },
  });
  await expect(authorizer(id, "token")).rejects.toThrow();
  await database.imageRefreshIntent.update({
    where: { id },
    data: { state: "canceled" },
  });
  await expect(authorizer(id, "token")).rejects.toThrow();
});

test("a Job created after cancellation remains unqueued and cannot bind or receive attestation", async () => {
  const database = context.cluster.database;
  await createImageRefreshIntent(
    database,
    {
      requestId: id,
      serviceId: "delivery",
      sourceRevision: "a".repeat(40),
      sourceCiUrl: "https://ci.example/repos/1/pipeline/1",
    },
    "scheduler",
    () => Promise.resolve(),
    () =>
      Promise.resolve({
        sourcePipelineNumber: 1,
        runnerImage,
        catalogV2: false,
        originalArtifacts: [],
        targets: ["delivery"],
      }),
  );
  const canceled = await cancelUnboundImageRefresh(database, id, "scheduler");
  expect(canceled.state).toBe("canceled");
  // The delayed creation result is the exact protected manifest, still fenced before queue admission.
  expect(job.spec.suspend).toBe(true);
  expect(Object.hasOwn(job.metadata.labels, "kueue.x-k8s.io/queue-name")).toBe(
    false,
  );
  const sourceVerifier = { source: () => Promise.resolve() };
  const verify = createImageRefreshJobObserver({
    approvedRunnerImage: runnerImage,
    readJob: () => Promise.resolve(job),
    sourceVerifier,
  });
  await expect(
    bindImageRefreshJob(
      database,
      id,
      {
        namespace: desired.metadata.namespace,
        name: desired.metadata.name,
        uid: "job-uid",
        specFingerprint:
          desired.metadata.annotations[
            "delivery.shepherdjerred.com/fingerprint"
          ],
        requestId: id,
      },
      "scheduler",
      verify,
    ),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  const readPod = vi.fn(() => Promise.resolve(pod));
  const authorizer = createImageRefreshAuthorizer({
    database,
    approvedRunnerImage: runnerImage,
    signingKey: keys.privateKey,
    reviewToken: () => Promise.resolve(review),
    readPod,
    readJob: () => Promise.resolve(job),
    sourceVerifier,
  });
  await expect(authorizer(id, "token")).rejects.toThrow();
  expect(readPod).not.toHaveBeenCalled();
  const stored = await database.imageRefreshIntent.findUniqueOrThrow({
    where: { id },
  });
  expect(stored).toMatchObject({
    state: "canceled",
    jobUid: null,
    attestedPodUid: null,
  });
});
