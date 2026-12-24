import {
  V1ConfigMap,
  V1ContainerState,
  V1ContainerStateTerminated,
  V1ContainerStatus,
  V1Job,
  V1JobCondition,
  V1JobStatus,
  V1ObjectMeta,
  V1OwnerReference,
  V1Pod,
  V1PodSpec,
  V1PodStatus,
  V1Toleration,
} from "@kubernetes/client-node";
import { model } from "#lib/k8s-model.ts";
import { describe, expect, test, vi } from "vitest";
import {
  RenovateVerificationRequestSchema,
  type RenovateVerificationRequest,
  verificationHash,
} from "./contract.ts";
import {
  type RenovateVerificationJobClients,
  runRenovateVerificationJob,
} from "./job.ts";
import {
  renovateVerificationJobManifest,
  verificationJobIdentity,
} from "./job-manifest.ts";

const jobUid = "32c3ac21-f143-4ad1-83a6-a77a37fff5eb";
const configMapUid = "aa1dc066-cb21-48ec-ae12-9fbcb2805388";
const operationId = "workflow-run/activity-2";
const packageFile = "packages/the-storm/package.json";
const candidateId = "a".repeat(64);
const baseSha = "b".repeat(40);
const runnerImage = `docker.io/shepherdjerred/temporal-worker@sha256:${"c".repeat(64)}`;
const patch = [
  `diff --git a/${packageFile} b/${packageFile}`,
  `--- a/${packageFile}`,
  `+++ b/${packageFile}`,
  "@@ -1 +1 @@",
  '-{"dependencies":{"vec3":"0.1.8"}}',
  '+{"dependencies":{"vec3":"0.1.9"}}',
  "",
].join("\n");
const request: RenovateVerificationRequest = {
  version: 1,
  baseSha,
  patch,
  diffSha256: verificationHash(patch),
  changedFiles: [packageFile],
  candidateIds: [candidateId],
  candidates: [
    {
      id: candidateId,
      name: "vec3",
      ecosystem: "npm",
      targets: [
        {
          manager: "bun",
          datasource: "npm",
          packageName: "vec3",
          filePath: packageFile,
          currentValue: "0.1.8",
          targetValue: "0.1.9",
          currentVersion: "0.1.8",
          targetVersion: "0.1.9",
          currentDigest: null,
          digest: null,
        },
      ],
      urgency: "low",
      effort: "xs",
      needed: true,
      rationale: "Patch available",
      evidenceUrls: [],
      bake: { state: "ready", eligibleAt: null, reason: "Ready" },
      blockers: [],
    },
  ],
  runnerImage,
};
const receipt = {
  version: 1,
  baseSha,
  diffSha256: request.diffSha256,
  verificationSha256: "d".repeat(64),
};

function containerStatus(name: string, message?: string): V1ContainerStatus {
  return model(V1ContainerStatus, {
    name,
    // Containerd can report a bare image config digest separately from the
    // requested registry digest it records as the runtime image ID.
    image: `sha256:${"e".repeat(64)}`,
    imageID: runnerImage,
    ready: false,
    restartCount: 0,
    state: model(V1ContainerState, {
      terminated: model(V1ContainerStateTerminated, {
        exitCode: 0,
        ...(message !== undefined && { message }),
      }),
    }),
  });
}

function successfulPod(job: V1Job): V1Pod {
  const identity = verificationJobIdentity(job);
  const spec = job.spec?.template.spec;
  if (spec === undefined) throw new Error("Missing test Pod spec");
  return model(V1Pod, {
    metadata: model(V1ObjectMeta, {
      name: `${identity.name}-s95gg`,
      namespace: identity.namespace,
      labels: job.spec?.template.metadata?.labels ?? {},
      ownerReferences: [
        model(V1OwnerReference, {
          apiVersion: "batch/v1",
          kind: "Job",
          name: identity.name,
          uid: identity.uid,
          controller: true,
        }),
      ],
    }),
    spec: Object.assign(new V1PodSpec(), spec, {
      nodeName: "torvalds",
      priority: 0,
      preemptionPolicy: "PreemptLowerPriority",
      tolerations: [
        model(V1Toleration, {
          key: "node.kubernetes.io/not-ready",
          effect: "NoExecute",
          operator: "Exists",
          tolerationSeconds: 300,
        }),
        model(V1Toleration, {
          key: "node.kubernetes.io/memory-pressure",
          effect: "NoSchedule",
          operator: "Exists",
        }),
      ],
    }),
    status: model(V1PodStatus, {
      phase: "Succeeded",
      initContainerStatuses: [
        containerStatus("fetch"),
        containerStatus("seal-network"),
      ],
      containerStatuses: [containerStatus("verify", JSON.stringify(receipt))],
    }),
  });
}

function savedJob(body: V1Job): V1Job {
  return Object.assign(new V1Job(), body, {
    metadata: Object.assign(new V1ObjectMeta(), body.metadata, { uid: jobUid }),
  });
}

function fixture(ownedPods = (job: V1Job): V1Pod[] => [successfulPod(job)]) {
  let job: V1Job | undefined;
  let configMap: V1ConfigMap | undefined;
  const clients = {
    jobs: {
      readNamespacedJob: vi.fn(async () => {
        if (job === undefined)
          throw Object.assign(new Error("Job not found"), { code: 404 });
        return configMap === undefined
          ? job
          : Object.assign(new V1Job(), job, {
              status: model(V1JobStatus, {
                conditions: [
                  model(V1JobCondition, { type: "Complete", status: "True" }),
                ],
              }),
            });
      }),
      createNamespacedJob: vi.fn(async ({ body }: { body: V1Job }) => {
        job = savedJob(body);
        return job;
      }),
    },
    core: {
      readNamespacedConfigMap: vi.fn(async () => {
        if (configMap === undefined)
          throw Object.assign(new Error("ConfigMap not found"), { code: 404 });
        return configMap;
      }),
      createNamespacedConfigMap: vi.fn(
        async ({ body }: { body: V1ConfigMap }) => {
          if (job === undefined)
            throw new Error("ConfigMap requires its Job owner first");
          configMap = Object.assign(new V1ConfigMap(), body, {
            metadata: Object.assign(new V1ObjectMeta(), body.metadata, {
              uid: configMapUid,
            }),
          });
          return configMap;
        },
      ),
      listNamespacedPod: vi.fn(async () => {
        if (job === undefined) throw new Error("Missing test Job");
        return { items: ownedPods(job) };
      }),
    },
  } satisfies RenovateVerificationJobClients;
  const signal = new AbortController().signal;
  return { clients, runtime: { operationId, signal } };
}

describe("Renovate native verification request", () => {
  test("binds the exact patch and candidate paths", () => {
    expect(RenovateVerificationRequestSchema.safeParse(request).success).toBe(
      true,
    );
    for (const invalid of [
      { ...request, baseSha: "main" },
      { ...request, patch: patch.trimEnd() },
      { ...request, changedFiles: [packageFile, ".git/config"] },
      { ...request, changedFiles: ["bun.lock"] },
      { ...request, candidateIds: ["e".repeat(64)] },
      { ...request, credential: "unexpected" },
    ])
      expect(RenovateVerificationRequestSchema.safeParse(invalid).success).toBe(
        false,
      );
  });
});

describe("Renovate native verification Job", () => {
  test("declares matching requests and limits for every verifier container", () => {
    const pod = renovateVerificationJobManifest(request, operationId).spec
      ?.template.spec;
    const containerResources = [
      ...(pod?.initContainers ?? []),
      ...(pod?.containers ?? []),
    ].map(({ resources }) => resources);
    const expected = [
      { cpu: "2", memory: "2Gi" },
      { cpu: "50m", memory: "32Mi" },
      { cpu: "4", memory: "8Gi" },
    ];
    expect(containerResources.map((entry) => entry?.requests)).toEqual(
      expected,
    );
    expect(containerResources.map((entry) => entry?.limits)).toEqual(expected);
  });

  test("runs only once with separately mounted read-only verifier inputs", () => {
    const job = renovateVerificationJobManifest(request, operationId);
    const pod = job.spec?.template.spec;
    expect(job.spec).toMatchObject({
      backoffLimit: 0,
      completions: 1,
      parallelism: 1,
    });
    expect(pod).toMatchObject({
      automountServiceAccountToken: false,
      enableServiceLinks: false,
      imagePullSecrets: [{ name: "dockerhub-pull-renovate-verification" }],
      securityContext: {
        seccompProfile: { type: "RuntimeDefault" },
        fsGroup: 1000,
      },
      volumes: [
        { name: "request" },
        { name: "workspace", emptyDir: { sizeLimit: "16Gi" } },
        { name: "git", emptyDir: { sizeLimit: "2Gi" } },
        { name: "cache", emptyDir: { sizeLimit: "8Gi" } },
        { name: "tmp", emptyDir: { sizeLimit: "128Mi" } },
      ],
      initContainers: [
        {
          name: "fetch",
          securityContext: { runAsUser: 1000, capabilities: { drop: ["ALL"] } },
          volumeMounts: expect.arrayContaining([
            { name: "git", mountPath: "/git" },
            { name: "cache", mountPath: "/cache" },
          ]),
        },
        {
          name: "seal-network",
          securityContext: {
            runAsUser: 0,
            capabilities: { add: ["NET_ADMIN"], drop: ["ALL"] },
          },
        },
      ],
      containers: [
        {
          name: "verify",
          securityContext: {
            runAsUser: 1000,
            allowPrivilegeEscalation: false,
            readOnlyRootFilesystem: true,
            capabilities: { drop: ["ALL"] },
          },
          volumeMounts: expect.arrayContaining([
            {
              name: "git",
              mountPath: "/workspace/monorepo/.git",
              readOnly: true,
            },
            { name: "cache", mountPath: "/acquired-cache", readOnly: true },
            { name: "tmp", mountPath: "/tmp" },
          ]),
        },
      ],
    });
    expect(pod?.initContainers?.[0]?.volumeMounts).not.toContainEqual({
      name: "tmp",
      mountPath: "/tmp",
    });
    expect(
      pod?.containers[0]?.securityContext?.capabilities?.add,
    ).toBeUndefined();
  });
});

describe("Renovate native verification receipt", () => {
  test("adopts the same Job and proves the one owned Pod's receipt", async () => {
    const { clients, runtime } = fixture();
    const onSubmitted = vi.fn(() => Promise.resolve());
    await expect(
      runRenovateVerificationJob(request, { ...runtime, onSubmitted }, clients),
    ).resolves.toEqual(receipt);
    await expect(
      runRenovateVerificationJob(request, runtime, clients),
    ).resolves.toEqual(receipt);
    expect(clients.jobs.createNamespacedJob).toHaveBeenCalledTimes(1);
    expect(clients.core.createNamespacedConfigMap).toHaveBeenCalledTimes(1);
    const name = renovateVerificationJobManifest(request, operationId).metadata
      ?.name;
    expect(onSubmitted).toHaveBeenCalledWith(
      expect.objectContaining({ name, uid: jobUid }),
    );
    const configMap =
      clients.core.createNamespacedConfigMap.mock.calls[0]?.[0].body;
    expect(configMap).toMatchObject({
      immutable: true,
      metadata: {
        name,
        ownerReferences: [{ name, uid: jobUid, kind: "Job", controller: true }],
      },
    });
    expect(Object.keys(configMap?.data ?? {})).toEqual(["request.json"]);
  });

  test.each([
    `containerd://sha256:${"f".repeat(64)}`,
    `docker-pullable://shepherdjerred/temporal-worker@sha256:${"f".repeat(64)}`,
  ])(
    "accepts successful stages sharing runtime image ID %s",
    async (imageId) => {
      const { clients, runtime } = fixture((job) => {
        const pod = successfulPod(job);
        for (const stage of [
          ...(pod.status?.initContainerStatuses ?? []),
          ...(pod.status?.containerStatuses ?? []),
        ]) {
          stage.image = runnerImage;
          stage.imageID = imageId;
        }
        return [pod];
      });
      await expect(
        runRenovateVerificationJob(request, runtime, clients),
      ).resolves.toEqual(receipt);
    },
  );

  test.each([
    [
      "missing seal",
      (pod: V1Pod) => {
        pod.status?.initContainerStatuses?.pop();
      },
    ],
    [
      "a different runtime digest",
      (pod: V1Pod) => {
        const stage = pod.status?.containerStatuses?.[0];
        if (stage !== undefined)
          stage.imageID = `containerd://sha256:${"f".repeat(64)}`;
      },
    ],
    [
      "a conflicting status image repository",
      (pod: V1Pod) => {
        const stage = pod.status?.initContainerStatuses?.[0];
        if (stage !== undefined)
          stage.image = runnerImage.replace("temporal-worker", "other-worker");
      },
    ],
    [
      "a conflicting image ID repository with the same digest",
      (pod: V1Pod) => {
        const stage = pod.status?.initContainerStatuses?.[1];
        if (stage !== undefined)
          stage.imageID = runnerImage.replace(
            "temporal-worker",
            "other-worker",
          );
      },
    ],
    [
      "a malformed bare status image",
      (pod: V1Pod) => {
        const stage = pod.status?.containerStatuses?.[0];
        if (stage !== undefined) stage.image = "sha256:bad";
      },
    ],
    [
      "a malformed runtime image ID",
      (pod: V1Pod) => {
        const stage = pod.status?.containerStatuses?.[0];
        if (stage !== undefined) stage.imageID = `arbitrary://${runnerImage}`;
      },
    ],
    [
      "a restarted stage",
      (pod: V1Pod) => {
        const stage = pod.status?.initContainerStatuses?.[0];
        if (stage !== undefined) stage.restartCount = 1;
      },
    ],
    [
      "a failed stage",
      (pod: V1Pod) => {
        const state = pod.status?.initContainerStatuses?.[1]?.state?.terminated;
        if (state !== undefined) state.exitCode = 1;
      },
    ],
    [
      "wrong patch",
      (pod: V1Pod) => {
        const state = pod.status?.containerStatuses?.[0]?.state?.terminated;
        if (state !== undefined)
          state.message = JSON.stringify({
            ...receipt,
            diffSha256: "f".repeat(64),
          });
      },
    ],
  ] as const)("rejects a successful Job with %s", async (_reason, mutate) => {
    const { clients, runtime } = fixture((job) => {
      const pod = successfulPod(job);
      mutate(pod);
      return [pod];
    });
    await expect(
      runRenovateVerificationJob(request, runtime, clients),
    ).rejects.toMatchObject({ code: "receipt" });
  });

  test("rejects multiple execution Pods for the same Job UID", async () => {
    const { clients, runtime } = fixture((job) => [
      successfulPod(job),
      successfulPod(job),
    ]);
    await expect(
      runRenovateVerificationJob(request, runtime, clients),
    ).rejects.toMatchObject({ code: "receipt" });
  });
});

describe("Renovate native verification after a worker redeploy", () => {
  const redeployed = {
    ...request,
    runnerImage: runnerImage.replace("c".repeat(64), "9".repeat(64)),
  };

  test.each(["with", "without"])(
    "observes the running Job %s its recorded identity",
    async (recorded) => {
      const { clients, runtime } = fixture();
      const existing = savedJob(
        renovateVerificationJobManifest(request, operationId),
      );
      await clients.jobs.createNamespacedJob({ body: existing });
      const heartbeat = vi.fn();
      await expect(
        runRenovateVerificationJob(
          redeployed,
          {
            ...runtime,
            heartbeat,
            ...(recorded === "with"
              ? { priorJob: verificationJobIdentity(existing) }
              : {}),
          },
          clients,
        ),
      ).resolves.toEqual(receipt);
      expect(clients.jobs.createNamespacedJob).toHaveBeenCalledTimes(1);
      expect(heartbeat).toHaveBeenCalledWith(verificationJobIdentity(existing));
      expect(
        clients.core.createNamespacedConfigMap.mock.calls[0]?.[0].body.data,
      ).toEqual({ "request.json": JSON.stringify(request) });
    },
  );

  test.each([
    [
      "an unpinned image",
      { ...request, runnerImage: "docker.io/shepherdjerred/temporal-worker:x" },
    ],
    [
      "another request",
      { ...request, changedFiles: [packageFile, "packages/other.json"] },
    ],
  ])("refuses an existing Job for %s", async (_reason, other) => {
    const { clients, runtime } = fixture();
    await clients.jobs.createNamespacedJob({
      body: renovateVerificationJobManifest(other, operationId),
    });
    await expect(
      runRenovateVerificationJob(redeployed, runtime, clients),
    ).rejects.toMatchObject({ code: "identity" });
    expect(clients.core.createNamespacedConfigMap).not.toHaveBeenCalled();
  });
});

describe("Renovate native verification Job identity", () => {
  test("refuses an existing Job whose security policy differs from the request", async () => {
    const { clients, runtime } = fixture();
    const expected = renovateVerificationJobManifest(request, operationId);
    const verifier = expected.spec?.template.spec?.containers[0];
    if (verifier?.securityContext === undefined)
      throw new Error("Missing verifier configuration");
    verifier.securityContext.privileged = true;
    clients.jobs.readNamespacedJob.mockResolvedValueOnce(savedJob(expected));
    await expect(
      runRenovateVerificationJob(request, runtime, clients),
    ).rejects.toMatchObject({ code: "identity" });
    expect(clients.core.createNamespacedConfigMap).not.toHaveBeenCalled();
  });

  test("observes cancellation before creating any Kubernetes resources", async () => {
    const { clients, runtime } = fixture();
    const controller = new AbortController();
    const reason = new Error("Canceled");
    controller.abort(reason);
    await expect(
      runRenovateVerificationJob(
        request,
        { ...runtime, signal: controller.signal },
        clients,
      ),
    ).rejects.toBe(reason);
    expect(clients.jobs.readNamespacedJob).not.toHaveBeenCalled();
    expect(clients.core.createNamespacedConfigMap).not.toHaveBeenCalled();
  });

  test("does not recreate a missing checkpointed Job", async () => {
    const { clients, runtime } = fixture();
    const expected = renovateVerificationJobManifest(request, operationId);
    const priorJob = verificationJobIdentity(savedJob(expected));
    await expect(
      runRenovateVerificationJob(request, { ...runtime, priorJob }, clients),
    ).rejects.toMatchObject({ code: "identity" });
    expect(clients.jobs.createNamespacedJob).not.toHaveBeenCalled();
  });
});
