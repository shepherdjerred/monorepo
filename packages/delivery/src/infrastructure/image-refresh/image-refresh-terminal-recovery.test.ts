import { expect, test, vi } from "vitest";
import { imageRefreshJobManifest } from "@shepherdjerred/ops-model/image-refresh-job.ts";
import {
  recoverTerminalImageRefresh,
  verifyTerminalImageRefreshJob,
} from "./image-refresh-terminal-recovery.ts";
import type { Database } from "#infrastructure/database.ts";

test("recovery requires a verified terminal bound Job and the attested terminal Pod", async () => {
  const id = "00000000-0000-4000-8000-000000000001";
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
      name: "pod",
      namespace: manifest.metadata.namespace,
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
    status: { phase: "Succeeded" },
  };
  const intent = {
    id,
    runnerImage,
    jobNamespace: manifest.metadata.namespace,
    jobName: manifest.metadata.name,
    jobUid: "job-uid",
    attestedPodUid: "pod-uid",
    attestedPodName: "pod",
  } as Parameters<typeof verifyTerminalImageRefreshJob>[0];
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

test("only the owner can discard verified terminal work and races are fenced", async () => {
  let row = {
    id: "intent",
    requestedBy: "owner",
    state: "bound",
    jobUid: "job",
    jobName: "name",
    jobNamespace: "namespace",
    runnerImage: "runner",
    attestedPodUid: "pod",
    attestedPodName: "pod-name",
  };
  const tx = {
    $queryRaw: async () => [],
    imageRefreshIntent: {
      findUniqueOrThrow: async () => ({ ...row }),
      update: async () => {
        row = { ...row, state: "canceled" };
        return { ...row };
      },
    },
  };
  const database = {
    imageRefreshIntent: { findUnique: async () => ({ ...row }) },
    $transaction: async (callback: (value: typeof tx) => Promise<unknown>) =>
      callback(tx),
  } as unknown as Database;
  const verify = vi.fn(async () => {});
  await expect(
    recoverTerminalImageRefresh(database, "intent", "other", verify),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect(verify).not.toHaveBeenCalled();
  await expect(
    recoverTerminalImageRefresh(database, "intent", "owner", async () => {
      throw new Error("Kubernetes unavailable");
    }),
  ).rejects.toThrow("Kubernetes unavailable");
  expect(row.state).toBe("bound");
  await expect(
    recoverTerminalImageRefresh(database, "intent", "owner", async () => {
      row = { ...row, attestedPodUid: "new-pod" };
    }),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  expect(row.state).toBe("bound");
  await expect(
    recoverTerminalImageRefresh(database, "intent", "owner", verify),
  ).resolves.toMatchObject({ state: "canceled" });
  verify.mockClear();
  await expect(
    recoverTerminalImageRefresh(database, "intent", "owner", verify),
  ).resolves.toMatchObject({ state: "canceled" });
  expect(verify).not.toHaveBeenCalled();
  await expect(
    recoverTerminalImageRefresh(database, "intent", "other", verify),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
});
