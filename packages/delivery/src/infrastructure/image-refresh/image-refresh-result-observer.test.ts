import { expect, test, vi } from "vitest";
import { imageRefreshJobManifest } from "@shepherdjerred/ops-model/image-refresh-job.ts";
import { observeImageRefreshResult } from "./image-refresh-result-observer.ts";
import { StaleImageRefreshSource } from "./image-refresh-verifier.ts";

test("accepts only a successful bound Job and the attested Pod, with independently verified digests", async () => {
  const id = "00000000-0000-4000-8000-000000000001";
  const sourceRevision = "a".repeat(40);
  const digest = `sha256:${"b".repeat(64)}`;
  const runnerImage = `docker.io/shepherdjerred/ci-base@sha256:${"c".repeat(64)}`;
  const manifest = imageRefreshJobManifest({ intentId: id, runnerImage });
  for (const volume of manifest.spec.template.spec.volumes) {
    const source = volume.projected ?? volume.secret;
    if (source !== undefined) Object.assign(source, { defaultMode: 420 });
  }
  const job = {
    ...manifest,
    metadata: { ...manifest.metadata, uid: "job-uid" },
    status: { conditions: [{ type: "Complete", status: "True" }] },
  };
  const pod = {
    metadata: {
      name: "job-pod",
      namespace: "delivery-image-refresh-jobs",
      uid: "pod-uid",
      ownerReferences: [
        {
          kind: "Job",
          name: manifest.metadata.name,
          uid: "job-uid",
          controller: true,
        },
      ],
    },
    status: {
      phase: "Succeeded",
      containerStatuses: [
        { name: "stage", state: { terminated: { exitCode: 0 } } },
      ],
    },
  };
  const receipt = {
    requestId: id,
    sourceRevision,
    targets: ["delivery"],
    digests: { "shepherdjerred/delivery": digest },
    retained: [],
    osScans: [
      {
        image: "shepherdjerred/delivery",
        digest,
        platform: "linux/amd64",
        osDetected: true,
        high: 0,
        critical: 0,
      },
    ],
  };
  const input = {
    intent: {
      id,
      sourceRevision,
      sourceCiUrl: "https://ci.example/repos/1/pipeline/1",
      runnerImage,
      targets: ["delivery"],
      originalArtifacts: [],
      jobNamespace: "delivery-image-refresh-jobs",
      jobName: manifest.metadata.name,
      jobUid: "job-uid",
      attestedPodUid: "pod-uid",
    },
    podName: "job-pod",
    approvedRunnerImage: runnerImage,
    readJob: async () => job,
    readPod: async () => pod,
    readBoundedLogs: async () =>
      `DELIVERY_JOB_RESULT_V1=${JSON.stringify(receipt)}\n`,
    verifySource: vi.fn(() => Promise.resolve()),
    verifyDigest: vi.fn(async () => []),
  };
  await observeImageRefreshResult(input);
  await expect(
    observeImageRefreshResult({
      ...input,
      approvedRunnerImage: `docker.io/shepherdjerred/ci-base@sha256:${"d".repeat(64)}`,
    }),
  ).rejects.toBeInstanceOf(StaleImageRefreshSource);
  expect(input.verifyDigest).toHaveBeenCalledWith(
    "shepherdjerred/delivery",
    digest,
  );
  const forged = structuredClone(job);
  const token = forged.spec.template.spec.volumes.find(
    (volume) => volume.name === "token",
  );
  Object.assign(token!.projected!, { defaultMode: 384 });
  await expect(
    observeImageRefreshResult({ ...input, readJob: async () => forged }),
  ).rejects.toThrow("pod specification");
  await expect(
    observeImageRefreshResult({
      ...input,
      approvedRunnerImage: `docker.io/shepherdjerred/ci-base@sha256:${"d".repeat(64)}`,
      readJob: async () => forged,
    }),
  ).rejects.toThrow("pod specification");
  await expect(
    observeImageRefreshResult({
      ...input,
      readPod: async () => ({
        ...pod,
        metadata: { ...pod.metadata, uid: "other" },
      }),
    }),
  ).rejects.toThrow("attested Job");
  await expect(
    observeImageRefreshResult({
      ...input,
      readJob: async () => ({
        ...job,
        status: { conditions: [{ type: "Failed", status: "True" }] },
      }),
    }),
  ).rejects.toThrow("not completed successfully");
  await expect(
    observeImageRefreshResult({
      ...input,
      verifySource: async () => {
        throw new Error("source advanced");
      },
    }),
  ).rejects.toThrow("source advanced");
  await expect(
    observeImageRefreshResult({
      ...input,
      readBoundedLogs: async () =>
        "DELIVERY_JOB_RESULT_V1={}\nDELIVERY_JOB_RESULT_V1={}\n",
    }),
  ).rejects.toThrow("exactly one receipt");
});
