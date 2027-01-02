import * as k8s from "@kubernetes/client-node";
import { expect, test, vi } from "vitest";
import { model } from "#lib/k8s-model.ts";
import {
  CI_RAM_WORKSPACE_VOLUME_BYTES,
  goldenSnapshotName,
  RAM_GOLDEN,
  type GoldenSnapshot,
} from "#activities/maintenance/ci-workspace-golden.ts";
import {
  kubernetesCiRamGoldenClient,
  type CiRamGoldenClient,
  type GoldenRamClaim,
} from "./ci-workspace-golden-ram-kubernetes.ts";
import {
  ensureGoldenRamClaim,
  inspectGoldenRam,
  planGoldenRamCandidate,
  prepareGoldenRamSeed,
  publishGoldenRamSnapshot,
} from "./ci-workspace-golden-ram.ts";
import type { WorkspaceRoute } from "#shared/ci-ram/ci-workspace-route.ts";

const SOURCE = "abcdef0123456789".padEnd(40, "0");
const NVME = "ci-workspace-golden-5950762fef12-aaaaaaaa";
const POOL_A = "1234567890123456789";
const POOL_B = "9876543210987654321";
const request = {
  kind: "workspace-golden-ram" as const,
  source: SOURCE,
  fingerprint: `${NVME}@${POOL_A}`,
  frozen: false,
  requestId: "87654321-aaaa-bbbb-cccc-dddddddddddd",
  pipeline: 9,
};
const noWait = () => Promise.resolve();
const noHeartbeat = () => {
  // Outside an Activity.
};

function snapshot(
  name: string,
  day: number,
  extra: Partial<GoldenSnapshot> = {},
): GoldenSnapshot {
  return {
    name,
    createdAt: new Date(Date.UTC(2026, 10, day)),
    ready: true,
    error: undefined,
    deleting: false,
    restoreBytes: CI_RAM_WORKSPACE_VOLUME_BYTES,
    ...extra,
  };
}

/** A cluster holding the route, the NVMe parameter, and maybe a RAM claim. */
function fakeCluster(options: {
  route: WorkspaceRoute;
  nvme?: string;
  claim?: GoldenRamClaim | null;
  /** Reads of a deleted claim that still find it before it is gone. */
  lingering?: number;
  snapshots?: GoldenSnapshot[];
  /** Snapshots Pending or Bound claims name as their source. */
  referenced?: string[];
}) {
  const calls: string[] = [];
  let claim = options.claim ?? null;
  let lingering = options.lingering ?? 0;
  let deleted = claim?.deleting === true;
  let publishedAt = 100;
  const client: CiRamGoldenClient = {
    nvmeSnapshot: () => Promise.resolve(options.nvme),
    route: () =>
      Promise.resolve({
        ...options.route,
        publishedAt: String(++publishedAt),
        freeBytes: "16000000000",
      }),
    readClaim: () => {
      if (deleted && claim !== null) {
        if (lingering === 0) claim = null;
        else lingering--;
      }
      return Promise.resolve(claim === null ? null : { ...claim });
    },
    deleteClaim: () => {
      calls.push("delete claim");
      deleted = true;
      if (claim !== null) claim = { ...claim, deleting: true };
      return Promise.resolve();
    },
    createClaim: (poolGuid) => {
      calls.push(`create claim ${poolGuid}`);
      claim = { poolGuid, deleting: false };
      deleted = false;
      return Promise.resolve();
    },
    clearSelectedSnapshot: (expected) => {
      calls.push(`clear ${expected}`);
      return Promise.resolve();
    },
    probeFallback: () =>
      Promise.resolve({
        storageClass: "ci-workspace",
        storage: "64Gi",
        source: options.nvme,
        sourceRef: options.nvme,
        route: "nvme-degraded",
        state: "seeding",
      }),
    claimCapacityBytes: () => Promise.resolve(CI_RAM_WORKSPACE_VOLUME_BYTES),
    selectedSnapshot: () => Promise.resolve(undefined),
    createSnapshot: (name, source) => {
      calls.push(`create ${name} ${source}`);
      return Promise.resolve();
    },
    getSnapshot: (name) => Promise.resolve(snapshot(name, 20)),
    listSnapshots: () => Promise.resolve(options.snapshots ?? []),
    referencedSnapshots: () => Promise.resolve(new Set(options.referenced)),
    deleteSnapshot: (name) => {
      calls.push(`delete ${name}`);
      return Promise.resolve();
    },
    selectSnapshot: (name, _source, data) => {
      calls.push(`select ${name} ${JSON.stringify(data)}`);
      return Promise.resolve();
    },
  };
  return { client, calls };
}

function snapshotDeletion(
  client: CiRamGoldenClient,
  calls: string[],
  old: string,
) {
  let deleted = false;
  client.deleteSnapshot = (name) => {
    calls.push(`delete ${name}`);
    deleted = true;
    return Promise.resolve();
  };
  client.listSnapshots = () =>
    Promise.resolve(deleted ? [] : [snapshot(old, 19)]);
  client.getSnapshot = () =>
    Promise.resolve(deleted ? null : snapshot(old, 19));
}

test("a RAM seed is a candidate only with an NVMe golden and an ONLINE pool", () => {
  const ready = { state: "ready", poolGuid: POOL_A };
  expect(planGoldenRamCandidate(SOURCE, NVME, ready)).toEqual({
    kind: "workspace-golden-ram",
    source: SOURCE,
    fingerprint: `${NVME}@${POOL_A}`,
    frozen: false,
  });
  // A full or unseeded pool is still ONLINE and can take the seed.
  for (const state of ["full", "seeding"])
    expect(
      planGoldenRamCandidate(SOURCE, NVME, { state, poolGuid: POOL_A })
        ?.fingerprint,
    ).toBe(`${NVME}@${POOL_A}`);
  // No NVMe golden selected, or a parameter naming something else.
  for (const nvme of [
    undefined,
    "",
    "ci-workspace-golden-ram-5950762fef12-bbbbbbbb",
    "unrelated-snapshot",
  ])
    expect(planGoldenRamCandidate(SOURCE, nvme, ready)).toBeNull();
  // No ONLINE pool: absent, a missing route, or one without a GUID.
  for (const route of [
    { state: "absent", poolGuid: POOL_A },
    { state: undefined, poolGuid: undefined },
    { state: "ready", poolGuid: "" },
    { state: "ready", poolGuid: undefined },
  ])
    expect(planGoldenRamCandidate(SOURCE, NVME, route)).toBeNull();
});

test("offers the RAM seed when seeding is enabled and skips cluster reads when it is off", async () => {
  const reads: string[] = [];
  const cluster = () => ({
    nvmeSnapshot: () => {
      reads.push("nvme");
      return Promise.resolve(NVME);
    },
    route: () => {
      reads.push("route");
      return Promise.resolve({ state: "ready", poolGuid: POOL_A });
    },
  });
  await expect(
    inspectGoldenRam(SOURCE, () => Promise.resolve(false), cluster),
  ).resolves.toBeNull();
  expect(reads).toEqual([]);
  await expect(
    inspectGoldenRam(SOURCE, () => Promise.resolve(true), cluster),
  ).resolves.toEqual({
    kind: "workspace-golden-ram",
    source: SOURCE,
    fingerprint: `${NVME}@${POOL_A}`,
    frozen: false,
  });
  expect(reads.toSorted()).toEqual(["nvme", "route"]);
  // A failing flag read fails the inspection instead of guessing.
  await expect(
    inspectGoldenRam(
      SOURCE,
      () => Promise.reject(new Error("invalid flag value")),
      cluster,
    ),
  ).rejects.toThrow("invalid flag value");
});

const fingerprint = (nvme: string, poolGuid: string) =>
  planGoldenRamCandidate(SOURCE, nvme, { state: "seeding", poolGuid })
    ?.fingerprint;

test("the RAM seed fingerprint changes with the pool generation and the NVMe golden", () => {
  const before = fingerprint(NVME, POOL_A);
  // A reboot recreates the pool with a new GUID.
  expect(fingerprint(NVME, POOL_B)).not.toBe(before);
  // An NVMe golden refresh selects a new snapshot.
  expect(
    fingerprint("ci-workspace-golden-0123456789ab-cccccccc", POOL_A),
  ).not.toBe(before);
  // Neither changed: the same fingerprint, so no second seed.
  expect(fingerprint(NVME, POOL_A)).toBe(before);
});

test("a claim on the live pool is kept, and a missing one is created", async () => {
  const kept = fakeCluster({
    route: { state: "ready", poolGuid: POOL_A },
    claim: { poolGuid: POOL_A, deleting: false },
  });
  await expect(
    ensureGoldenRamClaim(kept.client, noWait, noHeartbeat),
  ).resolves.toEqual({ poolGuid: POOL_A, action: "kept" });
  expect(kept.calls).toEqual([]);
  const missing = fakeCluster({
    route: { state: "seeding", poolGuid: POOL_A },
  });
  await expect(
    ensureGoldenRamClaim(missing.client, noWait, noHeartbeat),
  ).resolves.toEqual({ poolGuid: POOL_A, action: "created" });
  expect(missing.calls).toEqual([`create claim ${POOL_A}`]);
});

test("a claim from an earlier pool is deleted, awaited, and created on the live pool", async () => {
  const stale = fakeCluster({
    route: { state: "seeding", poolGuid: POOL_B },
    claim: { poolGuid: POOL_A, deleting: false },
    lingering: 2,
  });
  const waits: number[] = [];
  const beats: unknown[] = [];
  await expect(
    ensureGoldenRamClaim(
      stale.client,
      (ms) => {
        waits.push(ms);
        return Promise.resolve();
      },
      (progress) => beats.push(progress),
    ),
  ).resolves.toEqual({ poolGuid: POOL_B, action: "replaced" });
  // Created only once the old claim is gone, never while it still exists.
  expect(stale.calls).toEqual(["delete claim", `create claim ${POOL_B}`]);
  expect(waits).toHaveLength(3);
  expect(beats).toContainEqual({
    claim: "woodpecker-workspace-golden-ram",
    deletingPool: POOL_A,
  });
  // An unannotated claim is as stale; one already deleting is not deleted twice.
  for (const claim of [
    { poolGuid: undefined, deleting: false },
    { poolGuid: POOL_B, deleting: true },
  ]) {
    const other = fakeCluster({
      route: { state: "ready", poolGuid: POOL_B },
      claim,
    });
    await ensureGoldenRamClaim(other.client, noWait, noHeartbeat);
    expect(other.calls).toEqual([
      ...(claim.deleting ? [] : ["delete claim"]),
      `create claim ${POOL_B}`,
    ]);
  }
});

test("no RAM claim is touched while the pool is not ONLINE", async () => {
  for (const route of [
    { state: "absent", poolGuid: POOL_A },
    { state: "ready", poolGuid: "" },
  ]) {
    const absent = fakeCluster({
      route,
      claim: { poolGuid: POOL_B, deleting: false },
    });
    await expect(
      ensureGoldenRamClaim(absent.client, noWait, noHeartbeat),
    ).rejects.toThrow("The RAM pool is not ONLINE");
    expect(absent.calls).toEqual([]);
  }
});

const preflight = {
  fingerprint: request.fingerprint,
  allowDeferral: true,
  refreshDue: false,
};

test("keep a serving selection while clones drain or a newer refresh is due, and reject stale seed inputs", async () => {
  const old = "ci-workspace-golden-ram-old";
  const { client, calls } = fakeCluster({
    route: { state: "ready", poolGuid: POOL_A },
    claim: { poolGuid: POOL_A, deleting: false },
    nvme: NVME,
    referenced: [old],
  });
  client.selectedSnapshot = async () => old;
  await expect(
    prepareGoldenRamSeed(client, noWait, noHeartbeat, preflight),
  ).resolves.toEqual({
    status: "deferred",
    reason: "RAM golden clones still active",
    retainedSelection: true,
  });
  await expect(
    prepareGoldenRamSeed(client, noWait, noHeartbeat, {
      ...preflight,
      refreshDue: true,
    }),
  ).resolves.toEqual({
    status: "deferred",
    reason: "NVMe golden refresh is due",
    retainedSelection: true,
  });
  await expect(
    prepareGoldenRamSeed(client, noWait, noHeartbeat, {
      ...preflight,
      fingerprint: `${NVME}@${POOL_B}`,
    }),
  ).resolves.toEqual({
    status: "deferred",
    reason: "NVMe golden snapshot or RAM pool changed before seed",
  });
  expect(calls).toEqual([]);
});

test.each([true, false])(
  "a late clone blocks retirement even when preflight is clear or bypassed (%#)",
  async (allowDeferral) => {
    const old = "ci-workspace-golden-ram-old";
    const route = { state: "ready", poolGuid: POOL_A };
    const { client, calls } = fakeCluster({
      route,
      claim: { poolGuid: POOL_A, deleting: false },
      nvme: NVME,
      snapshots: [snapshot(old, 19)],
    });
    client.selectedSnapshot = async () => old;
    client.clearSelectedSnapshot = async (selection) => {
      calls.push(`clear ${selection}`);
      route.state = "seeding";
    };
    client.referencedSnapshots = async () => {
      calls.push(`references ${route.state}`);
      return new Set([route.state === "ready" ? NVME : old]);
    };
    await expect(
      prepareGoldenRamSeed(client, noWait, noHeartbeat, {
        ...preflight,
        allowDeferral,
        refreshDue: !allowDeferral,
      }),
    ).resolves.toEqual({
      status: "deferred",
      reason: `RAM golden snapshot still used by ${old}`,
    });
    expect(calls).toEqual([
      ...(allowDeferral ? ["references ready"] : []),
      `clear ${old}`,
      "references seeding",
    ]);
  },
);

test("a RAM seed withdraws its snapshot, proves admission fallback, then retires unreferenced snapshots", async () => {
  const old = "ci-workspace-golden-ram-old";
  const { client, calls } = fakeCluster({
    route: { state: "ready", poolGuid: POOL_A },
    nvme: NVME,
    claim: { poolGuid: POOL_A, deleting: false },
  });
  let routeState = "ready";
  let publishedAt = 100;
  let selected: string | undefined = old;
  client.route = () =>
    Promise.resolve({
      state: routeState,
      poolGuid: POOL_A,
      publishedAt: String(++publishedAt),
      freeBytes: "16000000000",
    });
  client.selectedSnapshot = () => Promise.resolve(selected);
  client.clearSelectedSnapshot = (expected) => {
    calls.push(`clear ${expected}`);
    selected = undefined;
    return Promise.resolve();
  };
  client.probeFallback = () => {
    calls.push("dry-run NVMe fallback");
    return Promise.resolve({
      storageClass: "ci-workspace",
      storage: "64Gi",
      source: NVME,
      sourceRef: NVME,
      route: "nvme-degraded",
      state: "seeding",
    });
  };
  client.referencedSnapshots = () => {
    calls.push("read claim references");
    return Promise.resolve(new Set());
  };
  snapshotDeletion(client, calls, old);
  await expect(
    prepareGoldenRamSeed(
      client,
      () => {
        routeState = "seeding";
        return Promise.resolve();
      },
      noHeartbeat,
    ),
  ).resolves.toEqual({ status: "ready", deleted: [old] });
  expect(calls).toEqual([
    `clear ${old}`,
    "dry-run NVMe fallback",
    "read claim references",
    `delete ${old}`,
  ]);
});

test("a RAM seed leaves snapshots intact until both the route and admission have switched", async () => {
  const old = "ci-workspace-golden-ram-old";
  const { client, calls } = fakeCluster({
    route: { state: "ready", poolGuid: POOL_A },
    nvme: NVME,
    claim: { poolGuid: POOL_A, deleting: false },
    snapshots: [snapshot(old, 19)],
  });
  client.selectedSnapshot = () => Promise.resolve(old);
  await expect(
    prepareGoldenRamSeed(client, noWait, noHeartbeat),
  ).resolves.toMatchObject({ status: "deferred" });
  expect(calls).toEqual([`clear ${old}`]);

  let publishedAt = 100;
  client.route = () =>
    Promise.resolve({
      state: "seeding",
      poolGuid: POOL_A,
      publishedAt: String(++publishedAt),
      freeBytes: "16000000000",
    });
  client.probeFallback = () =>
    Promise.resolve({
      storageClass: "ci-workspace-ram",
      storage: "12Gi",
      source: old,
      sourceRef: old,
      route: "ram",
      state: "ready",
    });
  await expect(
    prepareGoldenRamSeed(client, noWait, noHeartbeat),
  ).resolves.toEqual({
    status: "deferred",
    reason: "API admission has not observed the NVMe fallback",
  });
  expect(calls).toEqual([`clear ${old}`, `clear ${old}`]);
});

test("a seeding route from before withdrawal cannot authorize snapshot retirement", async () => {
  const old = "ci-workspace-golden-ram-old";
  const { client, calls } = fakeCluster({
    route: { state: "seeding", poolGuid: POOL_A },
    nvme: NVME,
    claim: { poolGuid: POOL_A, deleting: false },
    snapshots: [snapshot(old, 19)],
  });
  client.selectedSnapshot = () => Promise.resolve(old);
  client.route = () =>
    Promise.resolve({
      state: "seeding",
      poolGuid: POOL_A,
      publishedAt: "100",
      freeBytes: "16000000000",
    });
  await expect(
    prepareGoldenRamSeed(client, noWait, noHeartbeat),
  ).resolves.toEqual({
    status: "deferred",
    reason: "RAM route has not published NVMe fallback for the seed",
  });
  expect(calls).toEqual([`clear ${old}`]);
});

test("a seed waits for ZFS to release old snapshot blocks after deletion", async () => {
  const old = "ci-workspace-golden-ram-old";
  const { client, calls } = fakeCluster({
    route: { state: "seeding", poolGuid: POOL_A },
    nvme: NVME,
    claim: { poolGuid: POOL_A, deleting: false },
    snapshots: [snapshot(old, 19)],
  });
  let publishedAt = 100;
  let freeBytes = "11661115392";
  client.route = () =>
    Promise.resolve({
      state: "seeding",
      poolGuid: POOL_A,
      publishedAt: String(++publishedAt),
      freeBytes,
    });
  snapshotDeletion(client, calls, old);
  await expect(
    prepareGoldenRamSeed(client, noWait, noHeartbeat),
  ).resolves.toEqual({
    status: "deferred",
    reason: "RAM pool has not reclaimed space for the seed",
  });
  expect(calls).toEqual([`delete ${old}`]);
  freeBytes = "16000000000";
  await expect(
    prepareGoldenRamSeed(client, noWait, noHeartbeat),
  ).resolves.toEqual({ status: "ready", deleted: [] });
  expect(calls).toEqual([`delete ${old}`]);
});

test("selection withdrawal uses ConfigMap resourceVersion and rejects a changed selection", async () => {
  const old = "ci-workspace-golden-ram-old";
  const { core, objects } = testKubernetesApis();
  vi.spyOn(core, "readNamespacedConfigMap").mockResolvedValue(
    model(k8s.V1ConfigMap, {
      metadata: model(k8s.V1ObjectMeta, {
        resourceVersion: "44",
        labels: { owner: "temporal" },
      }),
      data: { snapshot: old, restoreSize: "12Gi", poolGuid: POOL_A },
    }),
  );
  const replaceNamespacedConfigMap = vi
    .spyOn(core, "replaceNamespacedConfigMap")
    .mockRejectedValue(new Error("Conflict"));
  const client = kubernetesCiRamGoldenClient(objects, core);
  await expect(client.clearSelectedSnapshot("other-snapshot")).rejects.toThrow(
    `RAM golden selection changed from other-snapshot to ${old}`,
  );
  expect(replaceNamespacedConfigMap).not.toHaveBeenCalled();
  await expect(client.clearSelectedSnapshot(old)).rejects.toThrow("Conflict");
  expect(replaceNamespacedConfigMap).toHaveBeenCalledWith({
    name: "ci-workspace-golden-ram",
    namespace: "woodpecker-ci",
    body: expect.objectContaining({
      metadata: expect.objectContaining({
        resourceVersion: "44",
        labels: { owner: "temporal" },
      }),
      data: { snapshot: "", restoreSize: "12Gi", poolGuid: POOL_A },
    }),
  });
});

test("admission fallback probe uses a named production RAM claim and dry run", async () => {
  const { core, objects } = testKubernetesApis();
  const createNamespacedPersistentVolumeClaim = vi
    .spyOn(core, "createNamespacedPersistentVolumeClaim")
    .mockResolvedValue(
      model(k8s.V1PersistentVolumeClaim, {
        metadata: model(k8s.V1ObjectMeta, {
          labels: {
            "ci.sjer.red/workspace-route": "nvme-degraded",
            "ci.sjer.red/workspace-route-state": "seeding",
          },
        }),
        spec: model(k8s.V1PersistentVolumeClaimSpec, {
          accessModes: ["ReadWriteMany"],
          storageClassName: "ci-workspace",
          resources: model(k8s.V1VolumeResourceRequirements, {
            requests: { storage: "64Gi" },
          }),
          dataSource: model(k8s.V1TypedLocalObjectReference, { name: NVME }),
          dataSourceRef: model(k8s.V1TypedObjectReference, { name: NVME }),
        }),
      }),
    );
  const client = kubernetesCiRamGoldenClient(objects, core);
  await expect(client.probeFallback()).resolves.toMatchObject({
    storageClass: "ci-workspace",
    source: NVME,
    state: "seeding",
  });
  const input = createNamespacedPersistentVolumeClaim.mock.calls[0]?.[0];
  expect(input).toMatchObject({
    namespace: "woodpecker-ci",
    dryRun: "All",
    body: { spec: { storageClassName: "ci-workspace-ram" } },
  });
  const metadata = input?.body.metadata;
  expect(metadata?.name).toMatch(/^ci-ram-golden-probe-[\da-f-]{36}$/);
  expect(metadata?.labels).toBeUndefined();
  expect(metadata?.generateName).toBeUndefined();
});

function testKubernetesApis() {
  const config = new k8s.KubeConfig();
  config.loadFromOptions({
    clusters: [{ name: "test", server: "http://localhost" }],
    contexts: [{ name: "test", cluster: "test", user: "test" }],
    users: [{ name: "test" }],
    currentContext: "test",
  });
  return {
    core: config.makeApiClient(k8s.CoreV1Api),
    objects: config.makeApiClient(k8s.CustomObjectsApi),
  };
}

test("a seed defers for live clone references and resumes after they drain", async () => {
  const old = "ci-workspace-golden-ram-old";
  const { client, calls } = fakeCluster({
    route: { state: "seeding", poolGuid: POOL_A },
    nvme: NVME,
    claim: { poolGuid: POOL_A, deleting: false },
    snapshots: [snapshot(old, 19)],
  });
  let selected: string | undefined = old;
  let referenced = true;
  let deleted = false;
  client.selectedSnapshot = () => Promise.resolve(selected);
  client.clearSelectedSnapshot = (expected) => {
    calls.push(`clear ${expected}`);
    selected = undefined;
    return Promise.resolve();
  };
  client.referencedSnapshots = () =>
    Promise.resolve(new Set(referenced ? [old] : []));
  client.deleteSnapshot = (name) => {
    calls.push(`delete ${name}`);
    deleted = true;
    return Promise.resolve();
  };
  client.getSnapshot = () =>
    Promise.resolve(deleted ? null : snapshot(old, 19));
  await expect(
    prepareGoldenRamSeed(client, noWait, noHeartbeat),
  ).resolves.toMatchObject({ status: "deferred" });
  expect(calls).toEqual([`clear ${old}`]);
  referenced = false;
  await expect(
    prepareGoldenRamSeed(client, noWait, noHeartbeat),
  ).resolves.toEqual({ status: "ready", deleted: [old] });
  expect(calls).toEqual([`clear ${old}`, `delete ${old}`]);
});

test("a seeded RAM claim is snapshotted and selected with its pool GUID, keeping its predecessor", async () => {
  const name = goldenSnapshotName(request, RAM_GOLDEN);
  expect(name).toBe("ci-workspace-golden-ram-abcdef012345-87654321");
  const { client, calls } = fakeCluster({
    route: { state: "seeding", poolGuid: POOL_A },
    claim: { poolGuid: POOL_A, deleting: false },
    snapshots: [
      snapshot("ci-workspace-golden-ram-previous", 19),
      snapshot("ci-workspace-golden-ram-earlier-pool", 18, {
        error: "dataset does not exist",
      }),
      snapshot(name, 20),
    ],
  });
  await expect(
    publishGoldenRamSnapshot(client, request, noWait, noHeartbeat),
  ).resolves.toEqual({
    snapshot: name,
    poolGuid: POOL_A,
    // A claim admitted just before the swap may still be provisioning from
    // the previous snapshot.
    deleted: ["ci-workspace-golden-ram-earlier-pool"],
  });
  expect(calls).toEqual([
    `create ${name} ${SOURCE}`,
    `select ${name} ${JSON.stringify({ snapshot: name, restoreSize: "12Gi", poolGuid: POOL_A })}`,
    "delete ci-workspace-golden-ram-earlier-pool",
  ]);
});

test("a RAM snapshot a Pending or Bound claim still clones is never pruned, however old", async () => {
  const name = goldenSnapshotName(request, RAM_GOLDEN);
  const { client, calls } = fakeCluster({
    route: { state: "ready", poolGuid: POOL_A },
    claim: { poolGuid: POOL_A, deleting: false },
    snapshots: [
      snapshot("ci-workspace-golden-ram-oldest", 16),
      snapshot("ci-workspace-golden-ram-older", 17),
      snapshot("ci-workspace-golden-ram-previous", 19),
      snapshot(name, 20),
    ],
    referenced: ["ci-workspace-golden-ram-oldest"],
  });
  await expect(
    publishGoldenRamSnapshot(client, request, noWait, noHeartbeat),
  ).resolves.toMatchObject({ deleted: ["ci-workspace-golden-ram-older"] });
  expect(calls).not.toContain("delete ci-workspace-golden-ram-oldest");
  expect(calls).not.toContain("delete ci-workspace-golden-ram-previous");
});

test("a seed whose claim belongs to an earlier pool is abandoned, not snapshotted", async () => {
  for (const claim of [
    { poolGuid: POOL_A, deleting: false },
    { poolGuid: POOL_B, deleting: true },
    null,
  ]) {
    const rebooted = fakeCluster({
      route: { state: "seeding", poolGuid: POOL_B },
      claim,
    });
    const result = await publishGoldenRamSnapshot(
      rebooted.client,
      request,
      noWait,
      noHeartbeat,
    );
    expect(result).toMatchObject({
      abandoned: expect.stringContaining(`not the live pool ${POOL_B}`),
    });
    expect(rebooted.calls).toEqual([]);
  }
  // With no ONLINE pool there is no evidence either way: retry next tick.
  const absent = fakeCluster({
    route: { state: "absent", poolGuid: POOL_A },
    claim: { poolGuid: POOL_A, deleting: false },
  });
  await expect(
    publishGoldenRamSnapshot(absent.client, request, noWait, noHeartbeat),
  ).rejects.toThrow("The RAM pool is not ONLINE");
});

test("a RAM snapshot of the wrong size is never selected", async () => {
  const name = goldenSnapshotName(request, RAM_GOLDEN);
  const { client, calls } = fakeCluster({
    route: { state: "seeding", poolGuid: POOL_A },
    claim: { poolGuid: POOL_A, deleting: false },
  });
  client.getSnapshot = (snapshotName) =>
    Promise.resolve(
      snapshot(snapshotName, 20, { restoreBytes: 13 * 1024 ** 3 }),
    );
  await expect(
    publishGoldenRamSnapshot(client, request, noWait, noHeartbeat),
  ).rejects.toThrow(
    `RAM golden workspace snapshot ${name} restores 13958643712 bytes, not the 12884901888`,
  );
  expect(calls).toEqual([`create ${name} ${SOURCE}`, `delete ${name}`]);
});
