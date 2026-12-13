import { expect, test, vi } from "vitest";
import { completedJobFixture } from "./fixtures/completed-job.ts";
import { verifyTerminalImageRefreshJob } from "./image-refresh-terminal-recovery.ts";

test("recovery requires a verified terminal bound Job and the attested terminal Pod", async () => {
  const id = "00000000-0000-4000-8000-000000000001";
  const runnerImage = `docker.io/shepherdjerred/ci-base@sha256:${"c".repeat(64)}`;
  const job = completedJobFixture(id, runnerImage);
  const pod = {
    metadata: {
      name: "pod",
      namespace: job.metadata.namespace,
      uid: "pod-uid",
      ownerReferences: [
        {
          kind: "Job",
          name: job.metadata.name,
          uid: "job-uid",
          controller: true,
        },
      ],
    },
    status: { phase: "Succeeded" },
  };
  const intent = {
    id,
    runnerImage,
    jobNamespace: job.metadata.namespace,
    jobName: job.metadata.name,
    jobUid: "job-uid",
    attestedPodUid: "pod-uid",
    attestedPodName: "pod",
  };
  const reader = {
    readJob: vi.fn(async () => job),
    readPod: vi.fn(async () => pod),
  };
  await expect(
    verifyTerminalImageRefreshJob(intent, reader),
  ).resolves.toBeUndefined();
  await expect(
    verifyTerminalImageRefreshJob(intent, {
      ...reader,
      readJob: async () => ({ ...job, status: { conditions: [] } }),
    }),
  ).rejects.toThrow("not conclusively terminal");
  await expect(
    verifyTerminalImageRefreshJob(intent, {
      ...reader,
      readJob: async () => ({
        ...job,
        metadata: { ...job.metadata, uid: "forged" },
      }),
    }),
  ).rejects.toThrow();
  await expect(
    verifyTerminalImageRefreshJob(intent, {
      ...reader,
      readPod: async () => ({
        ...pod,
        metadata: { ...pod.metadata, uid: "forged" },
      }),
    }),
  ).rejects.toThrow("does not match");
  await expect(
    verifyTerminalImageRefreshJob(intent, {
      ...reader,
      readPod: async () => ({ ...pod, status: { phase: "Running" } }),
    }),
  ).rejects.toThrow();
  await expect(
    verifyTerminalImageRefreshJob(
      { ...intent, attestedPodUid: null, attestedPodName: null },
      reader,
    ),
  ).rejects.toThrow("no trusted Pod");
  await expect(
    verifyTerminalImageRefreshJob(
      { ...intent, attestedPodUid: null, attestedPodName: null },
      {
        ...reader,
        readJob: async () => ({
          ...job,
          status: { conditions: [{ type: "Failed", status: "True" }] },
        }),
      },
    ),
  ).resolves.toBeUndefined();
});
