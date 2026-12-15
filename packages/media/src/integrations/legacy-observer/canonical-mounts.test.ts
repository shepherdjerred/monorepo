import { expect, test } from "vitest";
import { legacyObserver } from "./runtime.ts";
import { canonicalFixture } from "./canonical-fixture.ts";
import { LegacyObservationError, type Resource } from "./wire.ts";

test("one interrupted GET shares the original deadline and does not hide a PVC change", async () => {
  const fixture = canonicalFixture();
  let reads = 0;
  let deadline: AbortSignal | undefined;
  const observer = legacyObserver((path, signal) => {
    if (path.endsWith("/persistentvolumeclaims/movies")) {
      reads++;
      if (reads === 2) {
        deadline = signal;
        throw new LegacyObservationError("response_interrupted");
      }
      if (reads === 3) {
        expect(signal).toBe(deadline);
        const [movies] = fixture.claims;
        if (movies === undefined) throw new Error("Missing movie claim");
        movies.metadata.uid = "replaced";
      }
    }
    return fixture.request(path, signal);
  });
  await expect(observer.observeCanonicalMounts()).rejects.toThrow(
    "canonical_mount_inventory_changed",
  );
  expect(reads).toBe(3);
});

test("both canonical passes share one retry", async () => {
  const fixture = canonicalFixture();
  let reads = 0;
  const observer = legacyObserver((path, signal) => {
    if (path.endsWith("/persistentvolumeclaims/movies")) {
      reads++;
      if (reads !== 2) throw new LegacyObservationError("request_failed");
    }
    return fixture.request(path, signal);
  });
  await expect(observer.observeCanonicalMounts()).rejects.toThrow(
    "request_failed",
  );
  expect(reads).toBe(3);
});

test.each([
  "api_forbidden",
  "response_invalid_json",
  "api_unavailable",
  "cancelled",
])("does not retry a canonical read after %s", async (failure) => {
  const controller = new AbortController();
  const code = failure === "cancelled" ? "request_failed" : failure;
  let reads = 0;
  const observer = legacyObserver(() => {
    reads++;
    if (failure === "cancelled") controller.abort();
    throw new LegacyObservationError(code);
  });
  await expect(
    observer.observeCanonicalMounts(controller.signal),
  ).rejects.toThrow(code);
  expect(reads).toBe(1);
});

test("canonical-only observation binds both real Pod mounts without requesting a fictitious legacy mount", async () => {
  const f = canonicalFixture();
  const evidence = await legacyObserver(f.request).observeCanonicalMounts();
  expect(
    evidence.mounts.map((mount) => ({
      root: mount.root,
      pod: mount.podUid,
      pvc: mount.pvcUid,
      pv: mount.volumeName,
      volumePath: mount.volumePath,
    })),
  ).toEqual([
    {
      root: "/data/movies",
      pod: "files-pod",
      pvc: "movies-pvc",
      pv: "movies-pv",
      volumePath: "library",
    },
    {
      root: "/data/tv",
      pod: "files-pod",
      pvc: "tv-pvc",
      pv: "tv-pv",
      volumePath: "library",
    },
  ]);
  expect(f.requested.filter((item) => item.includes("/deployments/"))).toEqual(
    Array.from(
      { length: 4 },
      () => "/apis/apps/v1/namespaces/media/deployments/media-media-files",
    ),
  );
});

function recreateFixture() {
  const f = canonicalFixture();
  f.deployment.spec["strategy"] = { type: "Recreate" };
  const previousWorkerSpec = {
    ...f.pod.spec,
    containers: [{ name: "media-files", image: "media-files:previous" }],
  };
  const previousSet: Resource = {
    ...f.replicaSet,
    metadata: {
      ...f.replicaSet.metadata,
      name: "media-media-files-previous-set",
      uid: "files-previous-set",
      generation: 2,
    },
    spec: { replicas: 0, template: { spec: previousWorkerSpec } },
    status: {
      observedGeneration: 2,
      replicas: 0,
      readyReplicas: 0,
      availableReplicas: 0,
    },
  };
  const terminated = {
    containerID: "containerd://previous-files",
    exitCode: 1,
    finishedAt: "2026-12-04T05:05:25Z",
  };
  const previousPod: Resource = {
    ...f.pod,
    spec: previousWorkerSpec,
    metadata: {
      ...f.pod.metadata,
      name: "media-media-files-previous-pod",
      uid: "files-previous-pod",
      ownerReferences: [
        {
          kind: "ReplicaSet",
          name: previousSet.metadata.name,
          uid: previousSet.metadata.uid,
        },
      ],
    },
    status: {
      phase: "Failed",
      reason: "Terminated",
      conditions: [
        { type: "Ready", status: "False" },
        {
          type: "DisruptionTarget",
          status: "True",
          reason: "TerminationByKubelet",
        },
        {
          type: "PodReadyToStartContainers",
          status: "False",
          reason: "PodSandboxNotReady",
        },
      ],
      containerStatuses: [
        { name: "media-files", ready: false, state: { terminated } },
      ],
    },
  };
  f.resources.push(previousSet, previousPod);
  return { ...f, previousSet, previousPod, terminated };
}

test("canonical observation binds the current Recreate worker alongside its stopped predecessor", async () => {
  const f = recreateFixture();
  const evidence = await legacyObserver(f.request).observeCanonicalMounts();
  expect(evidence.mounts.map((mount) => mount.podUid)).toEqual([
    f.pod.metadata.uid,
    f.pod.metadata.uid,
  ]);
  expect(
    f.requested.some((item) =>
      item.endsWith(`/${f.previousPod.metadata.name}`),
    ),
  ).toBe(false);
});

test.each([
  "node-lost",
  "last-state-only",
  "active-replicas",
  "stale-replica-set",
  "current-template",
  "terminating",
  "unknown-lineage",
])("canonical observation protects a prior Pod with %s", async (mode) => {
  const f = recreateFixture();
  if (mode === "node-lost") f.previousPod.status["reason"] = "NodeLost";
  if (mode === "last-state-only")
    f.previousPod.status["containerStatuses"] = [
      {
        name: "media-files",
        ready: false,
        state: { running: {} },
        lastState: { terminated: f.terminated },
      },
    ];
  if (mode === "active-replicas") f.previousSet.status["replicas"] = 1;
  if (mode === "stale-replica-set")
    f.previousSet.status["observedGeneration"] = 1;
  if (mode === "current-template")
    f.previousSet.spec["template"] = { spec: f.pod.spec };
  if (mode === "terminating")
    f.previousPod.metadata.deletionTimestamp = new Date().toISOString();
  if (mode === "unknown-lineage") f.previousPod.metadata.ownerReferences = [];
  await expect(
    legacyObserver(f.request).observeCanonicalMounts(),
  ).rejects.toThrow("canonical_worker_not_unique");
});

test.each(["terminating", "old-template", "competing-poller", "not-ready"])(
  "canonical-only proof protects %s",
  async (mode) => {
    const f = canonicalFixture();
    if (mode === "terminating")
      f.pod.metadata.deletionTimestamp = new Date().toISOString();
    if (mode === "old-template")
      f.replicaSet.spec["template"] = { spec: { containers: [], volumes: [] } };
    if (mode === "competing-poller")
      f.resources.push({
        ...f.pod,
        metadata: {
          ...f.pod.metadata,
          name: "media-media-files-old",
          uid: "old-poller",
        },
      });
    if (mode === "not-ready")
      f.pod.status["conditions"] = [{ type: "Ready", status: "False" }];
    await expect(
      legacyObserver(f.request).observeCanonicalMounts(),
    ).rejects.toThrow("canonical_worker_");
  },
);
test("PVC replacement between passes protects even when desired Deployment is unchanged", async () => {
  const f = canonicalFixture();
  let claimReads = 0;
  await expect(
    legacyObserver(async (path, signal) => {
      if (path.includes("persistentvolumeclaims/") && ++claimReads > 2) {
        const claim = f.claims.find((item) =>
          path.endsWith(`/${item.metadata.name}`),
        );
        if (claim !== undefined)
          claim.metadata.uid = `replacement-${claim.metadata.name}`;
      }
      return f.request(path, signal);
    }).observeCanonicalMounts(),
  ).rejects.toThrow("canonical_mount_inventory_changed");
});
test("actual Pod subPathExpr is rejected even when the controller template is safe", async () => {
  const f = canonicalFixture();
  f.pod.spec = {
    ...f.pod.spec,
    containers: [
      {
        name: "media-files",
        volumeMounts: [
          {
            name: "movies",
            mountPath: "/data/movies",
            subPathExpr: "$(POD_NAME)",
          },
        ],
      },
    ],
  };
  await expect(
    legacyObserver(f.request).observeCanonicalMounts(),
  ).rejects.toThrow("mount_subpath_expression");
});
