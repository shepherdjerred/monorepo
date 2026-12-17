import { expect, test } from "vitest";
import {
  CI_RAM_WORKSPACE_VOLUME_BYTES,
  goldenSnapshotName,
  RAM_GOLDEN,
  type GoldenSnapshot,
} from "#activities/maintenance/ci-workspace-golden.ts";
import {
  ensureGoldenRamClaim,
  inspectGoldenRam,
  planGoldenRamCandidate,
  publishGoldenRamSnapshot,
  type CiRamGoldenClient,
  type GoldenRamClaim,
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
  const client: CiRamGoldenClient = {
    nvmeSnapshot: () => Promise.resolve(options.nvme),
    route: () => Promise.resolve(options.route),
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
