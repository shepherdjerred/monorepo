import { expect, test, vi } from "vitest";
import type { ObservedKubernetesResource } from "#infrastructure/kubernetes/image-refresh-reader.ts";
import { completedJobFixture } from "./fixtures/completed-job.ts";
import { verifyTerminalImageRefreshJob } from "./image-refresh-terminal-recovery.ts";

const found = (value: unknown): ObservedKubernetesResource => ({
  found: true,
  value,
});
const absent = (): ObservedKubernetesResource => ({ found: false });

function fixture() {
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
    readJobOrAbsent: vi.fn(async () => found(job)),
    readPodOrAbsent: vi.fn(async () => found(pod)),
  };
  return { job, pod, intent, reader };
}

test("recovery requires a verified terminal bound Job and the attested terminal Pod", async () => {
  const { job, pod, intent, reader } = fixture();
  await expect(
    verifyTerminalImageRefreshJob(intent, reader),
  ).resolves.toBeUndefined();
  await expect(
    verifyTerminalImageRefreshJob(intent, {
      ...reader,
      readJobOrAbsent: async () =>
        found({ ...job, status: { conditions: [] } }),
    }),
  ).rejects.toThrow("not conclusively terminal");
  await expect(
    verifyTerminalImageRefreshJob(intent, {
      ...reader,
      readJobOrAbsent: async () =>
        found({
          ...job,
          metadata: { ...job.metadata, uid: "forged" },
        }),
    }),
  ).rejects.toThrow();
  await expect(
    verifyTerminalImageRefreshJob(intent, {
      ...reader,
      readPodOrAbsent: async () =>
        found({
          ...pod,
          metadata: { ...pod.metadata, uid: "forged" },
        }),
    }),
  ).rejects.toThrow("does not match");
  await expect(
    verifyTerminalImageRefreshJob(intent, {
      ...reader,
      readPodOrAbsent: async () =>
        found({ ...pod, status: { phase: "Running" } }),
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
        readJobOrAbsent: async () =>
          found({
            ...job,
            status: { conditions: [{ type: "Failed", status: "True" }] },
          }),
      },
    ),
  ).resolves.toBeUndefined();
});

test("recovery accepts an authoritatively absent Job only when any attested Pod is terminal or absent", async () => {
  const { pod, intent, reader } = fixture();
  await expect(
    verifyTerminalImageRefreshJob(intent, {
      readJobOrAbsent: async () => absent(),
      readPodOrAbsent: async () => absent(),
    }),
  ).resolves.toBeUndefined();
  await expect(
    verifyTerminalImageRefreshJob(intent, {
      readJobOrAbsent: async () => absent(),
      readPodOrAbsent: async () =>
        found({ ...pod, status: { phase: "Failed" } }),
    }),
  ).resolves.toBeUndefined();
  await expect(
    verifyTerminalImageRefreshJob(intent, {
      readJobOrAbsent: async () => absent(),
      readPodOrAbsent: async () =>
        found({ ...pod, status: { phase: "Running" } }),
    }),
  ).rejects.toThrow();
  await expect(
    verifyTerminalImageRefreshJob(intent, {
      readJobOrAbsent: async () => absent(),
      readPodOrAbsent: async () =>
        found({
          ...pod,
          metadata: { ...pod.metadata, uid: "forged" },
        }),
    }),
  ).rejects.toThrow("does not match");
  await expect(
    verifyTerminalImageRefreshJob(
      { ...intent, attestedPodUid: null, attestedPodName: null },
      {
        readJobOrAbsent: async () => absent(),
        readPodOrAbsent: reader.readPodOrAbsent,
      },
    ),
  ).resolves.toBeUndefined();
  await expect(
    verifyTerminalImageRefreshJob(
      { ...intent, attestedPodUid: "pod-uid", attestedPodName: null },
      {
        readJobOrAbsent: async () => absent(),
        readPodOrAbsent: async () => absent(),
      },
    ),
  ).rejects.toThrow("no trusted Pod");
  await expect(
    verifyTerminalImageRefreshJob(intent, {
      readJobOrAbsent: reader.readJobOrAbsent,
      readPodOrAbsent: async () => absent(),
    }),
  ).resolves.toBeUndefined();
});
