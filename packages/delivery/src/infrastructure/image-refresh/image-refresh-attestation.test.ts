import { generateKeyPairSync } from "node:crypto";
import { expect, test, vi } from "vitest";
import {
  authorizeImageRefreshPod,
  IMAGE_REFRESH_AUDIENCE,
} from "./image-refresh-attestation.ts";
import { verifyImageRefreshAttestation } from "#shared/image-refresh/image-refresh-attestation.ts";

const keys = generateKeyPairSync("ed25519");
const namespace = "delivery-image-refresh-jobs" as const;
const intentId = "c0c988d5-1111-4111-8111-111111111111";
const intent = {
  state: "bound",
  version: 1 as const,
  intentId,
  sourceRevision: "a".repeat(40),
  sourceCiUrl: "https://ci.example/repos/1/pipeline/1",
  sourcePipelineNumber: 1,
  runnerImage: `docker.io/shepherdjerred/ci-base@sha256:${"b".repeat(64)}`,
  catalogV2: false,
  originalArtifacts: [],
  targets: ["delivery"],
  job: {
    namespace,
    name: "job",
    uid: "job-uid",
    specFingerprint: "c".repeat(64),
  },
};
const review = {
  status: {
    authenticated: true,
    audiences: [IMAGE_REFRESH_AUDIENCE],
    user: {
      username: `system:serviceaccount:${namespace}:delivery-image-refresh`,
      extra: {
        "authentication.kubernetes.io/pod-name": ["pod"],
        "authentication.kubernetes.io/pod-uid": ["pod-uid"],
      },
    },
  },
};
const pod = {
  metadata: {
    namespace,
    name: "pod",
    uid: "pod-uid",
    ownerReferences: [
      { kind: "Job", controller: true, name: "job", uid: "job-uid" },
    ],
  },
  spec: { serviceAccountName: "delivery-image-refresh" },
};
const job = { metadata: { namespace, name: "job", uid: "job-uid" } };
function options() {
  return {
    token: "test-token",
    intentId,
    approvedRunnerImage: intent.runnerImage,
    signingKey: keys.privateKey,
    readIntent: vi.fn(async () => intent),
    reviewToken: vi.fn(async () => review),
    readPod: vi.fn(async () => pod),
    readJob: vi.fn(async () => job),
    verifyJobSpec: vi.fn(() => Promise.resolve()),
    verifySource: vi.fn(() => Promise.resolve()),
    claimPod: vi.fn(() => Promise.resolve()),
  };
}

test("signs only a pod owned by the observed bound Job", async () => {
  const input = options();
  const signed = await authorizeImageRefreshPod(input);
  expect(
    verifyImageRefreshAttestation(signed, keys.publicKey, {
      intentId,
      podUid: "pod-uid",
    }).job.uid,
  ).toBe("job-uid");
  expect(input.reviewToken).toHaveBeenCalledWith(
    "test-token",
    IMAGE_REFRESH_AUDIENCE,
  );
  expect(input.verifyJobSpec).toHaveBeenCalledOnce();
  expect(input.verifySource).toHaveBeenCalledOnce();
});

test("refuses wrong audience, pod UID, owner Job, runner, and failed independent proof", async () => {
  const badAudience = options();
  badAudience.reviewToken.mockResolvedValue({
    ...review,
    status: { ...review.status, audiences: ["other"] },
  });
  await expect(authorizeImageRefreshPod(badAudience)).rejects.toThrow();
  const badPod = options();
  badPod.readPod.mockResolvedValue({
    ...pod,
    metadata: { ...pod.metadata, uid: "replacement" },
  });
  await expect(authorizeImageRefreshPod(badPod)).rejects.toThrow();
  const badJob = options();
  badJob.readJob.mockResolvedValue({
    metadata: { ...job.metadata, uid: "replacement" },
  });
  await expect(authorizeImageRefreshPod(badJob)).rejects.toThrow();
  await expect(
    authorizeImageRefreshPod({ ...options(), approvedRunnerImage: "other" }),
  ).rejects.toThrow();
  const badSpec = options();
  badSpec.verifyJobSpec.mockRejectedValue(new Error("mismatch"));
  await expect(authorizeImageRefreshPod(badSpec)).rejects.toThrow("mismatch");
  const stale = options();
  stale.verifySource.mockRejectedValue(new Error("stale"));
  await expect(authorizeImageRefreshPod(stale)).rejects.toThrow("stale");
});
